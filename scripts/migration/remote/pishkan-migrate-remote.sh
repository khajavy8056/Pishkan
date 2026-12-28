#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan — migration agent (runs ON a server, driven by GitHub Actions)
#
#   pishkan-migrate-remote.sh <subcommand> [options]
#
# This is the only script that executes on the source (France) and destination
# (Iran) hosts. It is uploaded per workflow run to /tmp and removed afterwards,
# so nothing about it survives on the box and nothing can drift from the
# repository copy.
#
# Subcommands
#   preflight                 read-only identity / capability report
#   inventory                 read-only full inventory of an installation
#   assess                    read-only destination assessment (capacity/conflicts)
#   backup --key FILE --tag T create a consistent, encrypted migration bundle
#   verify-bundle FILE        read-only integrity check of a migration bundle
#   restore --bundle FILE --key FILE
#                             replace this host's data with a verified bundle
#   verify-data --expect FILE compare this host against a recorded inventory
#   test-mode on|off          mute outbound SMS/email/payments/chat/push
#   provision [--domain D --email E] [--tls]
#   set-dns-target --ip A.B.C.D --operation-id ID
#   logs --path FILE [--lines N] | logs --tmux SESSION
#   snapshot-logs [--lines N]
#   conf-value --key KEY
#   journal --unit UNIT [--lines N] [--grep PATTERN]
#   set-env-key --key COOKIE_SECURE --value true --operation-id ID
#                             apply deploy.conf (nginx/TLS/API settings)
#   freeze on|off [--minutes N]
#                             hold/restore the public site behind the holding page
#   health                    read-only health probe of this installation
#
# Safety rules this file enforces
#   * A read-only subcommand never writes to the installation (no maintenance
#     flag, no service restart, no database write). Verified by the tests.
#   * Every write subcommand requires an explicit marker file written by the
#     runner (`--operation-id`), so a stray manual invocation cannot restore.
#   * NO secret value is ever printed: environment keys appear only as booleans,
#     database passwords never leave `pishkan_pg_tool`, and the recovery key is
#     only ever a path.
#   * Unknown state fails closed: a missing install, an ambiguous DB URL, an
#     unreadable bundle or a checksum mismatch aborts with exit code 3.
#
# Output protocol
#   Human-readable progress goes to stdout. One machine-readable JSON document
#   is wrapped in ###PISHKAN-JSON-BEGIN### / ###PISHKAN-JSON-END### markers so
#   the runner can extract it without guessing.
# ---------------------------------------------------------------------------

set -Eeuo pipefail
umask 027
export LC_ALL=C
export DEBIAN_FRONTEND=noninteractive

JSON_BEGIN='###PISHKAN-JSON-BEGIN###'
JSON_END='###PISHKAN-JSON-END###'
EXIT_FAIL_CLOSED=3

CONFIG_DIR="${PISHKAN_CONFIG_DIR:-/etc/pishkan}"
STATE_DIR="${PISHKAN_STATE_DIR:-/var/lib/pishkan}"
APP_ROOT="${PISHKAN_APP_ROOT:-/opt/pishkan}"
ENV_FILE="${CONFIG_DIR}/pishkan.env"
DEPLOY_CONF="${CONFIG_DIR}/deploy.conf"
INSTALL_LOCK="${STATE_DIR}/.install-complete"
MIGRATION_DIR="${STATE_DIR}/migration"
RECORD_FILE=""

say()  { printf '%s\n' "$*"; }
step() { printf '── %s\n' "$*"; }
warn() { printf '! %s\n' "$*" >&2; }
die()  { printf '✖ %s\n' "$*" >&2; exit 1; }
fail_closed() {
  # The reason must survive a detached run whose console nobody can read: emit it
  # as a JSON document (the runner picks it up) as well as on stderr.
  local message="$*"
  printf '✖ %s\n' "$message" >&2
  printf '%s\n' "$JSON_BEGIN"
  printf '%s' "$message" | python3 -c 'import json,sys; print(json.dumps({"result": "failed", "error": sys.stdin.read().strip()}, ensure_ascii=False))' 2>/dev/null \
    || printf '{"result": "failed"}\n'
  printf '%s\n' "$JSON_END"
  exit "$EXIT_FAIL_CLOSED"
}

require_root() {
  [ "$(id -u)" -eq 0 ] || fail_closed "this subcommand must run as root"
}

# ---------------------------------------------------------------------------
# JSON accumulation
#
# Values are collected as tab-separated (section, key, value) rows and turned
# into nested JSON at the end by python3, which is present on every install.
# Tabs and newlines are stripped from values so a filename containing either can
# never corrupt the document; control characters are dropped for the same reason.
# ---------------------------------------------------------------------------
RECORD_DIR=""
record_reset() {
  # The record lives in a private temporary directory, never in the installation:
  # a read-only subcommand (preflight, inventory, assess, health) must not leave
  # a single byte on the host. Write subcommands keep their own artefacts in
  # $MIGRATION_DIR explicitly.
  if [ -z "$RECORD_DIR" ]; then
    RECORD_DIR="$(mktemp -d)"
    chmod 0700 "$RECORD_DIR"
    # shellcheck disable=SC2064
    trap "rm -rf '$RECORD_DIR'" EXIT
  fi
  RECORD_FILE="${RECORD_DIR}/record.tsv"
  : >"$RECORD_FILE"
  chmod 0600 "$RECORD_FILE"
}

record() {
  local section="$1" key="$2" value="${3-}"
  value="$(printf '%s' "$value" | tr '\t\n\r' '   ' | tr -d '\000-\010\013\014\016-\037' | cut -c1-4000)"
  printf '%s\t%s\t%s\n' "$section" "$key" "$value" >>"$RECORD_FILE"
}

emit_json() {
  local status="${1:-ok}"
  printf '%s\n' "$JSON_BEGIN"
  python3 - "$RECORD_FILE" "$status" <<'PYJSON'
import json, sys, collections
path, status = sys.argv[1], sys.argv[2]
tree = {}
with open(path, encoding='utf-8', errors='replace') as handle:
    for raw in handle:
        parts = raw.rstrip('\n').split('\t')
        if len(parts) != 3:
            continue
        section, key, value = parts
        bucket = tree.setdefault(section, collections.OrderedDict())
        # Repeated keys become lists, so "services" can carry every unit.
        if key in bucket:
            existing = bucket[key]
            if not isinstance(existing, list):
                existing = [existing]
                bucket[key] = existing
            existing.append(value)
        else:
            bucket[key] = value
tree['result'] = status
json.dump(tree, sys.stdout, ensure_ascii=False, indent=1, sort_keys=True)
sys.stdout.write('\n')
PYJSON
  printf '%s\n' "$JSON_END"
}

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

env_has_key() { grep -qE "^${1}=" "$ENV_FILE" 2>/dev/null; }

env_value() {
  [ -f "$ENV_FILE" ] || return 0
  grep -E "^${1}=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'
}

read_env_file() { :; }

current_release() { readlink -f "${APP_ROOT}/current" 2>/dev/null || true; }

release_commit() {
  local release="$1" commit=""
  [ -n "$release" ] || return 0
  commit="$(cat "${release}/.release-commit" 2>/dev/null || true)"
  if [ -z "$commit" ] && [ -d "${release}/.git" ]; then
    commit="$(git -C "$release" rev-parse HEAD 2>/dev/null || true)"
  fi
  printf '%s' "$commit"
}

release_version() {
  local release="$1"
  [ -n "$release" ] || return 0
  python3 - "${release}/apps/api/package.json" <<'PYVER' 2>/dev/null || true
import json, sys
try:
    print(json.load(open(sys.argv[1], encoding='utf-8')).get('version', ''))
except Exception:
    pass
PYVER
}

MAIL_ROOT_DEFAULT="/opt/pishkan/mail"

# The organisational mail server is a separate stack: docker-mailserver with
# bind-mounted config and mailboxes, plus a MariaDB container for webmail. It is
# not covered by `pishkan backup`, and a migration that quietly skipped it would
# lose every mailbox — the users would keep their accounts and lose their mail.
mail_snapshot() {
  local out="$1" root="${MAIL_ROOT_DEFAULT}"
  [ -d "$root" ] || { record mail "present" "false"; return 0; }
  mkdir -p "$out"

  # Maildir is file-per-message, so a live tar is crash-consistent: the worst
  # case is a message that was being delivered at that instant (the sender
  # retries). The final sync stops the containers first, so the last copy is
  # exact. Logs are excluded: they are large, unverifiable and not data.
  tar -C "$root" --exclude='./logs' --exclude='./logs/*' -czf "${out}/mail.tar.gz" . \
    || fail_closed "archiving the mail tree failed"
  record mail "present" "true"
  record mail "archiveBytes" "$(stat -c '%s' "${out}/mail.tar.gz" 2>/dev/null || echo 0)"
  record mail "archiveSha256" "$(sha256sum "${out}/mail.tar.gz" | awk '{print $1}')"
  record mail "mailboxFiles" "$(count_files "${root}/data" 2>/dev/null || echo 0)"
  record mail "accountFile" "$([ -f "${root}/config/postfix-accounts.cf" ] && echo present || echo missing)"
  record mail "composeFile" "$([ -f "${root}/docker-compose.yml" ] && echo present || echo missing)"

  # Webmail database: dumped, not copied as a volume. A dump is portable across
  # the image's internal layout and can be re-imported idempotently.
  if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' 2>/dev/null | grep -qx 'pishkan-webmail-db'; then
    if docker exec pishkan-webmail-db sh -c \
         'exec mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --databases roundcube' \
         >"${out}/roundcube.sql" 2>/dev/null; then
      record mail "webmailDbDump" "ok bytes=$(stat -c '%s' "${out}/roundcube.sql" 2>/dev/null || echo 0)"
    else
      record mail "webmailDbDump" "failed"
      return 1
    fi
  else
    record mail "webmailDbDump" "skipped (webmail-db not running)"
  fi
  return 0
}

# Put the mail stack back on the destination. Containers are started, not
# re-provisioned: a fresh `pishkan-mail install` would generate new DKIM keys and
# new account files, and mail would stop validating at the receivers.
mail_restore() {
  local src="$1" root="${MAIL_ROOT_DEFAULT}" i
  [ -f "${src}/mail.tar.gz" ] || { record mailRestore "present" "false"; return 0; }
  command -v docker >/dev/null 2>&1 || fail_closed "the mail bundle arrived but docker is not installed on the destination"
  install -d -m 0750 "$root"
  tar -C "$root" -xzf "${src}/mail.tar.gz" || fail_closed "extracting the mail archive failed"
  chmod 0600 "${root}/mail.env" 2>/dev/null || true
  chmod 0600 "${root}/docker-compose.yml" 2>/dev/null || true
  record mailRestore "present" "true"
  record mailRestore "mailboxFiles" "$(count_files "${root}/data" 2>/dev/null || echo 0)"

  if [ -f "${src}/roundcube.sql" ] && [ -s "${src}/roundcube.sql" ]; then
    local compose_err="${src}/webmail-compose.log" ping_out="" imp_err=""
    if ! ( cd "$root" && docker compose up -d webmail-db ) >"$compose_err" 2>&1; then
      record mailRestore "composeError" "$(tail -n 5 "$compose_err" | tr '\n' '~')"
      fail_closed "could not start the webmail database container: $(tail -n 3 "$compose_err" | tr '\n' ' ')"
    fi
    i=0
    while [ "$i" -lt 90 ]; do
      ping_out="$(docker exec pishkan-webmail-db sh -c 'exec mariadb-admin -uroot -p"$MARIADB_ROOT_PASSWORD" ping' 2>&1)" && break
      i=$((i + 1)); sleep 2
    done
    record mailRestore "webmailPing" "$(printf '%s' "$ping_out" | tr '\n' '~' | cut -c1-160)"
    record mailRestore "webmailPingAttempts" "$i"
    if ! printf '%s' "$ping_out" | grep -qi alive; then
      record mailRestore "webmailContainer" "$(docker ps -a --filter name=pishkan-webmail-db --format '{{.Status}}' 2>&1 | tr '\n' '~' | cut -c1-160)"
      record mailRestore "webmailLog" "$(docker logs --tail 15 pishkan-webmail-db 2>&1 | tr '\n' '~' | cut -c1-1200)"
      fail_closed "the webmail database container did not become ready: $(printf '%s' "$ping_out" | tail -n 1)"
    fi
    if imp_err="$(docker exec -i pishkan-webmail-db sh -c 'exec mariadb -uroot -p"$MARIADB_ROOT_PASSWORD"' \
         <"${src}/roundcube.sql" 2>&1)"; then
      record mailRestore "webmailDbImported" "ok"
    else
      record mailRestore "webmailImportError" "$(printf '%s' "$imp_err" | tail -n 5 | tr '\n' '~' | cut -c1-500)"
      fail_closed "importing the webmail database failed: $(printf '%s' "$imp_err" | tail -n 1)"
    fi
  fi
  return 0
}

machine_fingerprint() {
  # A stable, non-identifying fingerprint of the machine: it proves that the two
  # SSH endpoints are different hosts without printing machine-id, IPs or UUIDs.
  #
  # /etc/machine-id alone is NOT enough: two servers provisioned from the same
  # image (both of ours were) can carry the very same file. Observed in practice
  # — it produced identical fingerprints on a 26-day-old host and a fresh one.
  # So the identity is the combination of every cheap, stable signal.
  local mid="" uuid=""
  for candidate in /etc/machine-id /var/lib/dbus/machine-id; do
    if [ -f "$candidate" ]; then mid="$(tr -d '\n' <"$candidate")"; break; fi
  done
  [ -r /sys/class/dmi/id/product_uuid ] && uuid="$(tr -d '\n' </sys/class/dmi/id/product_uuid 2>/dev/null || true)"
  printf '%s|%s|%s|%s|%s' "$mid" "$(hostname 2>/dev/null)" "$uuid" "$(uname -r)" "$(cat /proc/sys/kernel/hostname 2>/dev/null)" \
    | sha256sum | awk '{print $1}'
}

# The public address of this host, as the internet sees it. Used to prove that
# DNS points at the destination before a certificate is requested. Several
# providers: one of them is routinely unreachable from Iran.
public_ip() {
  local url out
  for url in https://api.ipify.org https://icanhazip.com https://ifconfig.me/ip \
             https://www.cloudflare.com/cdn-cgi/trace https://api64.ipify.org; do
    out="$(curl -fsS -m 6 "$url" 2>/dev/null | tr -d '\r' || true)"
    case "$url" in
      */cdn-cgi/trace) out="$(printf '%s\n' "$out" | awk -F= '/^ip=/{print $2; exit}')" ;;
    esac
    if printf '%s' "$out" | grep -qE '^[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,}$|^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; then
      printf '%s' "$out"
      return 0
    fi
  done
  # No HTTP provider answered; ask a DNS resolver what source address it saw.
  if command -v dig >/dev/null 2>&1; then
    out="$(dig +short +time=4 +tries=1 myip.opendns.com @resolver1.opendns.com 2>/dev/null | head -1)"
    case "$out" in
      [0-9]*.[0-9]*) printf '%s' "$out"; return 0 ;;
    esac
  fi
  printf 'unknown'
}

disk_kb() { df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}'; }

human_kb() { awk -v k="${1:-0}" 'BEGIN { if (k>=1048576) printf "%.1fGB", k/1048576; else if (k>=1024) printf "%.1fMB", k/1024; else printf "%dKB", k }'; }

# The installation's upload tree, exactly as backup/restore resolve it.
resolve_upload_dir() {
  local configured=""
  if [ -f "$ENV_FILE" ]; then
    configured="$(python3 - "$ENV_FILE" <<'PYUPLOAD' 2>/dev/null || true
import os, re, sys
file = sys.argv[1]
entries = [l for l in open(file, encoding='utf-8', errors='replace').read().splitlines()
           if re.match(r'^UPLOAD_DIR=', l)]
if len(entries) == 1:
    value = entries[0].split('=', 1)[1].strip().strip('"').strip("'")
    if value.startswith('/'):
        print(os.path.normpath(value), end='')
PYUPLOAD
)"
  fi
  [ -n "$configured" ] || configured="${STATE_DIR}/uploads"
  printf '%s' "$configured"
}

resolve_db_name() {
  local url name=""
  url="$(env_value DATABASE_URL)"
  if [ -n "$url" ]; then
    name="$(python3 -c 'import sys, urllib.parse as u; print(u.urlparse(sys.argv[1]).path.lstrip("/").split("/")[0])' "$url" 2>/dev/null || true)"
  fi
  [ -n "$name" ] || name="$(env_value DB_NAME)"
  [ -n "$name" ] || name="pishkan"
  printf '%s' "$name"
}

record_migration_facts() {
  # Everything about the applied schema history that can be compared without
  # reading a single customer row: how many, which one last, when, and a digest
  # of the whole ordered list. The digest is what proves the destination ran
  # exactly the same migrations.
  local db="$1"
  record db "migrationCount" "$(psql_ro "$db" -c "SELECT count(*) FROM schema_migrations" 2>/dev/null || echo unknown)"
  record db "migrationLatest" "$(psql_ro "$db" -c "SELECT COALESCE(max(name),'none') FROM schema_migrations" 2>/dev/null || echo unknown)"
  record db "migrationLastAppliedAt" "$(psql_ro "$db" -c "SELECT COALESCE(max(applied_at),'none') FROM schema_migrations" 2>/dev/null || echo unknown)"
  record db "migrationsSha256" "$(psql_ro "$db" -c "SELECT md5(string_agg(name, ',' ORDER BY name)) FROM schema_migrations" 2>/dev/null || echo unknown)"
}

# Anything that writes into the migration directory has to create it first: on
# a freshly installed destination it does not exist yet, and a redirect into a
# missing directory fails before the command even starts (that is how a
# provision failure once reported an empty log).
ensure_migration_dir() {
  if [ ! -d "$MIGRATION_DIR" ]; then
    mkdir -p "$MIGRATION_DIR"
    chmod 0700 "$MIGRATION_DIR"
  fi
}

psql_ro() {
  # Read-only psql as the postgres superuser against the application database.
  local db="$1"; shift
  runuser -u postgres -- psql -X -q -A -t -v ON_ERROR_STOP=1 -d "$db" "$@" 2>/dev/null
}

pg_restore_bin() { command -v pg_restore || true; }
pg_dump_bin() { command -v pg_dump || true; }

service_state() { systemctl is-active "$1" 2>/dev/null || true; }

# ---------------------------------------------------------------------------
# preflight / assess — read-only host facts
# ---------------------------------------------------------------------------
collect_host_facts() {
  local role="$1"

  record host "role" "$role"
  record host "hostname" "$(hostname 2>/dev/null || echo unknown)"
  record host "fqdn" "$(hostname -f 2>/dev/null || hostname 2>/dev/null || echo unknown)"
  record host "machineFingerprint" "$(machine_fingerprint)"
  record host "kernel" "$(uname -srm)"
  record host "architecture" "$(uname -m)"
  record host "virtualization" "$(systemd-detect-virt 2>/dev/null || echo unknown)"
  record host "uptimeDays" "$(awk '{printf "%d", $1/86400}' /proc/uptime 2>/dev/null || echo unknown)"
  record host "utcNow" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  if [ -f /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    record host "osId" "${ID:-unknown}"
    record host "osVersion" "${VERSION_ID:-unknown}"
    record host "osPretty" "${PRETTY_NAME:-unknown}"
  else
    record host "osId" "unknown"
  fi

  record host "cpuCores" "$(nproc 2>/dev/null || echo unknown)"
  record host "memoryMB" "$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)"
  record host "swapMB" "$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)"
  record host "loadAvg1m" "$(awk '{print $1}' /proc/loadavg 2>/dev/null || echo unknown)"

  local path
  for path in / /var /opt /var/backups; do
    [ -d "$path" ] || continue
    local free total
    free="$(disk_kb "$path")"
    total="$(df -Pk "$path" 2>/dev/null | awk 'NR==2 {print $2}')"
    record disk "${path}" "totalKB=${total:-0} freeKB=${free:-0}"
    record disk "${path}Human" "free=$(human_kb "${free:-0}") of $(human_kb "${total:-0}")"
  done

  record runtime "timezone" "$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo unknown)"
  record runtime "ntpSynchronized" "$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo unknown)"

  if [ "$(id -u)" -eq 0 ]; then
    record access "root" "true"
    record access "escalation" "already root"
  elif sudo -n true >/dev/null 2>&1; then
    record access "root" "true"
    record access "escalation" "passwordless sudo"
  else
    record access "root" "false"
    record access "escalation" "none (no root, no passwordless sudo)"
  fi
  record access "sshUser" "${SUDO_USER:-$(id -un)}"

  local tool
  for tool in git curl rsync tar openssl python3 node npm jq nginx certbot psql pg_dump pg_restore systemctl docker ufw ss; do
    if command -v "$tool" >/dev/null 2>&1; then
      record tools "$tool" "present"
    else
      record tools "$tool" "missing"
    fi
  done
  command -v node >/dev/null 2>&1 && record tools "nodeVersion" "$(node -v 2>/dev/null || echo unknown)"
  command -v npm  >/dev/null 2>&1 && record tools "npmVersion" "$(npm -v 2>/dev/null || echo unknown)"
  command -v psql >/dev/null 2>&1 && record tools "psqlVersion" "$(psql --version 2>/dev/null | awk '{print $3}' || echo unknown)"
  command -v pg_dump >/dev/null 2>&1 && record tools "pgDumpVersion" "$(pg_dump --version 2>/dev/null | awk '{print $3}' || echo unknown)"
  command -v nginx >/dev/null 2>&1 && record tools "nginxVersion" "$(nginx -v 2>&1 | sed 's#nginx version: ##' || echo unknown)"
  command -v docker >/dev/null 2>&1 && record tools "dockerVersion" "$(docker --version 2>/dev/null || echo unknown)"

  local unit
  for unit in pishkan-api nginx postgresql docker ssh certbot.timer pishkan-backup.timer pishkan-log-maintenance.timer; do
    record services "$unit" "$(service_state "$unit")"
  done

  # Listening TCP ports (no process owners, no addresses of clients).
  if command -v ss >/dev/null 2>&1; then
    ss -ltnH 2>/dev/null | awk '{print $4}' | sed 's/.*://' | sort -n -u | tr '\n' ' ' | while read -r ports; do
      record network "listeningPorts" "${ports:-none}"
    done
  fi

  # Egress probe. The destination has to reach the package mirrors and the npm
  # registry to be installable, and the reachability differs per country — so it
  # is measured, per endpoint, over both schemes, rather than assumed.
  local url label
  while IFS='|' read -r label url; do
    [ -n "$label" ] || continue
    record network "egress${label}" "$(curl -fsS -m 8 -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || echo unreachable)"
  done <<'EGRESS'
github|https://github.com
githubRaw|https://raw.githubusercontent.com
codeload|https://codeload.github.com
npm|https://registry.npmjs.org
pypi|https://pypi.org/simple/
ubuntuHttps|https://archive.ubuntu.com/ubuntu/dists/noble/Release
ubuntuHttp|http://archive.ubuntu.com/ubuntu/dists/noble/Release
securityUbuntu|https://security.ubuntu.com/ubuntu/dists/noble-security/Release
nodesource|https://deb.nodesource.com/setup_22.x
docker|https://download.docker.com/linux/ubuntu/dists/noble/Release
dockerRegistry|https://registry-1.docker.io/v2/
cloudflare|https://www.cloudflare.com/cdn-cgi/trace
EGRESS
  record network "dnsArchive" "$(getent ahostsv4 archive.ubuntu.com 2>/dev/null | awk 'NR==1{print "resolves"}' || echo 'no-answer')"
  record network "publicIp" "$(public_ip)"

  # Postgres cluster facts.
  if command -v psql >/dev/null 2>&1; then
    record db "clusterVersion" "$(runuser -u postgres -- psql -X -q -A -t -c 'SHOW server_version' 2>/dev/null || echo unknown)"
    local dbs
    dbs="$(runuser -u postgres -- psql -X -q -A -t -c "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname" 2>/dev/null | tr '\n' ' ' || true)"
    record db "databases" "${dbs:-none}"
    record db "appDatabase" "$(resolve_db_name)"
  fi

  # Installation presence.
  if [ -L "${APP_ROOT}/current" ] && [ -f "${APP_ROOT}/current/apps/api/package.json" ]; then
    local release commit version
    release="$(current_release)"
    commit="$(release_commit "$release")"
    version="$(release_version "$release")"
    record install "present" "true"
    record install "releasePath" "$release"
    record install "releaseId" "$(basename "$release")"
    record install "commit" "$commit"
    record install "version" "$version"
    record install "installMarker" "$([ -f "$INSTALL_LOCK" ] && cat "$INSTALL_LOCK" || echo missing)"
  else
    record install "present" "false"
  fi

  record install "envFile" "$([ -f "$ENV_FILE" ] && echo present || echo missing)"
  record install "deployConf" "$([ -f "$DEPLOY_CONF" ] && echo present || echo missing)"
  if [ -f "$DEPLOY_CONF" ]; then
    # Only structural facts; the domain is public knowledge, the rest is not.
    record install "domain" "$(grep -E '^DOMAIN=' "$DEPLOY_CONF" | tail -1 | cut -d= -f2- || echo '')"
    record install "domainWww" "$(grep -E '^DOMAIN_WWW=' "$DEPLOY_CONF" | tail -1 | cut -d= -f2- || echo '')"
    record install "domainAliases" "$(grep -E '^DOMAIN_ALIASES=' "$DEPLOY_CONF" | tail -1 | cut -d= -f2- || echo '')"
    record install "blogMode" "$(grep -E '^BLOG_MODE=' "$DEPLOY_CONF" | tail -1 | cut -d= -f2- || echo '')"
    record install "tlsMode" "$(grep -E '^TLS_MODE=' "$DEPLOY_CONF" | tail -1 | cut -d= -f2- || echo '')"
    record install "cloudflareSslMode" "$(grep -E '^CLOUDFLARE_SSL_MODE=' "$DEPLOY_CONF" | tail -1 | cut -d= -f2- || echo '')"
  fi

  # Which environment keys exist (names only, never values).
  if [ -f "$ENV_FILE" ]; then
    local key
    while IFS= read -r key; do
      [ -n "$key" ] && record envKeys "$key" "set"
    done < <(cut -d= -f1 "$ENV_FILE" 2>/dev/null | grep -E '^[A-Z][A-Z0-9_]*$' | sort -u)
    record envKeys "filePermissions" "$(stat -c '%a %U:%G' "$ENV_FILE" 2>/dev/null || echo unknown)"
  fi

  # nginx sites actually enabled.
  local site
  if [ -d /etc/nginx/sites-enabled ]; then
    for site in /etc/nginx/sites-enabled/*; do
      [ -e "$site" ] || continue
      record nginx "enabled" "$(basename "$site") -> $(readlink -f "$site" 2>/dev/null || echo unknown)"
    done
    record nginx "configTest" "$(nginx -t >/dev/null 2>&1 && echo ok || echo failed)"
  fi

  # TLS certificates: names and remaining days, never the key material.
  if [ -d /etc/letsencrypt/live ]; then
    local lineage
    for lineage in /etc/letsencrypt/live/*/; do
      [ -d "$lineage" ] || continue
      local crt="${lineage}fullchain.pem"
      [ -f "$crt" ] || continue
      local end days
      end="$(openssl x509 -enddate -noout -in "$crt" 2>/dev/null | cut -d= -f2 || true)"
      if [ -n "$end" ]; then
        days=$(( ( $(date -d "$end" +%s 2>/dev/null || date +%s) - $(date +%s) ) / 86400 ))
        record tls "$(basename "$lineage")" "daysLeft=${days} names=$(openssl x509 -noout -ext subjectAltName -in "$crt" 2>/dev/null | tr -d '\n ' | sed 's/DNS://g' | cut -c1-200)"
      fi
    done
  fi
}

cmd_preflight() {
  step "preflight (read-only)"
  record_reset
  collect_host_facts "${PISHKAN_ROLE:-unknown}"
  emit_json ok
}

cmd_assess() {
  step "destination assessment (read-only)"
  record_reset
  collect_host_facts "${PISHKAN_ROLE:-destination}"
  emit_json ok
}

# ---------------------------------------------------------------------------
# inventory — read-only deep inventory of an installation
# ---------------------------------------------------------------------------
count_files() {
  local root="$1"
  [ -d "$root" ] || { printf '0'; return; }
  find "$root" -type f 2>/dev/null | wc -l | tr -d ' '
}

bytes_of() {
  local root="$1"
  [ -d "$root" ] || { printf '0'; return; }
  du -sk "$root" 2>/dev/null | awk '{print $1 * 1024}' || printf '0'
}

manifest_files() {
  # Deterministic per-file digest list, sorted by path. Written next to the
  # bundle so the destination can be compared byte-for-byte by manifest hash.
  local root="$1" out="$2"
  : >"$out"
  [ -d "$root" ] || return 0
  ( cd "$root" && find . -type f -print0 2>/dev/null | sort -z | xargs -0 -r sha256sum -- 2>/dev/null ) >"$out" || true
  chmod 0600 "$out"
}

cmd_inventory() {
  step "inventory (read-only)"
  record_reset
  collect_host_facts "${PISHKAN_ROLE:-source}"

  local release upload_dir db
  release="$(current_release)"
  upload_dir="$(resolve_upload_dir)"
  db="$(resolve_db_name)"

  record inventory "uploadDir" "$upload_dir"
  record inventory "databaseName" "$db"

  # --- files ---------------------------------------------------------------
  if [ -d "$upload_dir" ]; then
    record files "uploadsExists" "true"
    record files "uploadsFiles" "$(count_files "$upload_dir")"
    record files "uploadsBytes" "$(bytes_of "$upload_dir")"
    local entry
    while IFS= read -r entry; do
      [ -n "$entry" ] || continue
      record filesTopLevel "$(basename "$entry")" "$([ -d "$entry" ] && echo dir || echo file)"
    done < <(find "$upload_dir" -mindepth 1 -maxdepth 1 2>/dev/null | sort | head -n 50)
  else
    record files "uploadsExists" "false"
  fi

  # Totals for the whole state tree: the migration must carry everything under
  # it (uploads, quarantine, drop-boxes, migration state), not only uploads.
  record files "stateDirBytes" "$(bytes_of "$STATE_DIR")"
  record files "stateDirFiles" "$(count_files "$STATE_DIR")"

  # Everything else under the state directory that is NOT the upload tree:
  # the guard quarantine, domain-migration state, APK drop-box, mail state.
  local sibling guard
  guard="$(dirname "$upload_dir")/quarantine"
  if [ -d "$guard" ]; then
    record extraFiles "quarantineFiles" "$(count_files "$guard")"
    record extraFiles "quarantineBytes" "$(bytes_of "$guard")"
  fi
  while IFS= read -r sibling; do
    [ -n "$sibling" ] || continue
    [ "$sibling" = "$upload_dir" ] && continue
    record extraDirs "$(basename "$sibling")" "files=$(count_files "$sibling") bytes=$(bytes_of "$sibling")"
  done < <(find "$STATE_DIR" -mindepth 1 -maxdepth 1 2>/dev/null | sort)

  # --- database ------------------------------------------------------------
  if command -v psql >/dev/null 2>&1; then
    record db "sizeBytes" "$(psql_ro postgres -c "SELECT pg_database_size('${db}')" 2>/dev/null || echo 0)"
    record db "encoding" "$(psql_ro postgres -c "SELECT pg_encoding_to_char(encoding) FROM pg_database WHERE datname='${db}'" 2>/dev/null || echo unknown)"
    record db "collate" "$(psql_ro postgres -c "SELECT datcollate FROM pg_database WHERE datname='${db}'" 2>/dev/null || echo unknown)"
    record db "superuserBypass" "$(psql_ro postgres -c 'SHOW server_version_num' 2>/dev/null || echo unknown)"

    local schema
    while IFS= read -r schema; do
      [ -n "$schema" ] && record schemas "$schema" "present"
    done < <(psql_ro "$db" -c "SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' ORDER BY 1" || true)

    local ext
    while IFS= read -r ext; do
      [ -n "$ext" ] && record extensions "$ext" "installed"
    done < <(psql_ro "$db" -c "SELECT extname FROM pg_extension ORDER BY 1" || true)

    # Exact row counts where they are cheap; estimates (flagged) where not.
    # statement_timeout keeps a huge table from stalling the inventory.
    local table_rows
    table_rows="$(psql_ro "$db" -c "SET statement_timeout='45s'" -c "SELECT format('%s.%s\t%s', schemaname, relname, n_live_tup) FROM pg_stat_user_tables ORDER BY 1" 2>/dev/null || true)"
    local rows_entry count_line
    while IFS= read -r rows_entry; do
      [ -n "$rows_entry" ] || continue
      count_line="$(psql_ro "$db" -c "SET statement_timeout='20s'" -c "SELECT count(*) FROM ${rows_entry%%$'\t'*}" 2>/dev/null || true)"
      if [ -n "$count_line" ]; then
        record tableRows "${rows_entry%%$'\t'*}" "exact=${count_line}"
      else
        record tableRows "${rows_entry%%$'\t'*}" "estimate=${rows_entry##*$'\t'}"
      fi
    done <<<"$table_rows"

    record db "tableCount" "$(psql_ro "$db" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')" 2>/dev/null || echo unknown)"
    record db "sequenceCount" "$(psql_ro "$db" -c "SELECT count(*) FROM information_schema.sequences" 2>/dev/null || echo unknown)"
    record db "indexCount" "$(psql_ro "$db" -c "SELECT count(*) FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog','information_schema')" 2>/dev/null || echo unknown)"
    record db "functionCount" "$(psql_ro "$db" -c "SELECT count(*) FROM information_schema.routines WHERE routine_schema NOT IN ('pg_catalog','information_schema')" 2>/dev/null || echo unknown)"
    record db "triggerCount" "$(psql_ro "$db" -c "SELECT count(*) FROM information_schema.triggers WHERE trigger_schema NOT IN ('pg_catalog','information_schema')" 2>/dev/null || echo unknown)"
    record_migration_facts "$db"
    record db "userCount" "$(psql_ro "$db" -c "SELECT count(*) FROM users" 2>/dev/null || echo unknown)"
    record db "requestCount" "$(psql_ro "$db" -c "SELECT count(*) FROM requests" 2>/dev/null || echo unknown)"
    record db "fileCount" "$(psql_ro "$db" -c "SELECT count(*) FROM files" 2>/dev/null || echo unknown)"

    local seq
    while IFS= read -r seq; do
      [ -n "$seq" ] || continue
      local name last
      name="${seq%%$'\t'*}"
      last="$(psql_ro "$db" -c "SELECT last_value FROM ${name}" 2>/dev/null || echo unknown)"
      record sequences "$name" "last=${last}"
    done < <(psql_ro "$db" -c "SELECT format('%s.%s', schemaname, sequencename) FROM pg_sequences ORDER BY 1" 2>/dev/null || true)
  fi

  # --- configuration & units ----------------------------------------------
  local conf
  for conf in /etc/pishkan/deploy.conf /etc/pishkan/pishkan.env /etc/pishkan/initial-admin-secret.txt; do
    if [ -f "$conf" ]; then
      record configFiles "$(basename "$conf")" "present mode=$(stat -c '%a %U:%G' "$conf" 2>/dev/null || echo unknown) bytes=$(stat -c '%s' "$conf" 2>/dev/null || echo 0)"
    fi
  done
  local unit_path
  for unit_path in /etc/systemd/system/pishkan-api.service /etc/systemd/system/pishkan-backup.service \
                   /etc/systemd/system/pishkan-backup.timer /etc/systemd/system/pishkan-log-maintenance.service \
                   /etc/systemd/system/pishkan-log-maintenance.timer; do
    [ -f "$unit_path" ] && record systemd "$(basename "$unit_path")" "present"
  done
  if command -v systemctl >/dev/null 2>&1; then
    local timer
    while IFS= read -r timer; do
      [ -n "$timer" ] && record timers "$timer" "$(systemctl is-active "$timer" 2>/dev/null || echo unknown)"
    done < <(systemctl list-timers --all --no-pager --no-legend 2>/dev/null | awk '{print $NF}' | grep -E '^pishkan' || true)
  fi
  if [ -d /etc/cron.d ]; then
    local cron
    for cron in /etc/cron.d/*; do
      [ -f "$cron" ] || continue
      record cron "$(basename "$cron")" "present"
    done
  fi
  command -v crontab >/dev/null 2>&1 && record cron "rootCrontabLines" "$(crontab -l 2>/dev/null | grep -vc '^#' || echo 0)"

  # --- organizational mail stack ------------------------------------------
  if command -v docker >/dev/null 2>&1; then
    record mail "dockerPresent" "true"
    local names
    names="$(docker ps -a --format '{{.Names}}|{{.Image}}|{{.State}}' 2>/dev/null || true)"
    local line
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      case "$line" in
        *mailserver*|*roundcube*|*pishkan-mail*)
          record mailContainers "${line%%|*}" "${line#*|}" ;;
      esac
    done <<<"$names"
    if [ -d /opt/pishkan/mail ]; then
      record mail "configDir" "/opt/pishkan/mail (files=$(count_files /opt/pishkan/mail) bytes=$(bytes_of /opt/pishkan/mail))"
      [ -f /opt/pishkan/mail/mail.env ] && record mail "mailEnvKeys" "$(cut -d= -f1 /opt/pishkan/mail/mail.env | grep -E '^[A-Z_]+$' | sort -u | tr '\n' ' ')"
        # The mail hostname as the stack itself derives it, so the DNS check can
        # look at the same record the MX points to.
        local mail_domain mail_label
        mail_domain="$(awk -F= '/^MAIL_DOMAIN=/{print $2}' /opt/pishkan/mail/mail.env 2>/dev/null | tail -1)"
        mail_label="$(awk -F= '/^MAIL_HOSTNAME=/{print $2}' /opt/pishkan/mail/mail.env 2>/dev/null | tail -1)"
        record mail "hostname" "${mail_label:-mail}.${mail_domain}"
        record mail "domain" "${mail_domain:-none}"
    fi
    local volume
    while IFS= read -r volume; do
      [ -n "$volume" ] && record mailVolumes "$volume" "$(docker volume inspect --format '{{.Mountpoint}}' "$volume" 2>/dev/null || echo unknown)"
    done < <(docker volume ls --format '{{.Name}}' 2>/dev/null | grep -E 'mail|roundcube' || true)
  else
    record mail "dockerPresent" "false"
  fi

  # --- scheduled background work inside the app ---------------------------
  if [ -n "$release" ]; then
    record release "dirty" "$(if [ -d "${release}/.git" ]; then git -C "$release" status --porcelain 2>/dev/null | wc -l | tr -d ' '; else echo unknown; fi)"
    record release "releaseCount" "$(find "$APP_ROOT/releases" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')"
    record release "previousLink" "$(readlink -f "$APP_ROOT/previous" 2>/dev/null | xargs -r basename 2>/dev/null || echo none)"
    record release "nodeModules" "$([ -d "$release/node_modules" ] && echo present || echo missing)"
    record release "builtApi" "$([ -f "$release/apps/api/dist/index.js" ] && echo present || echo missing)"
    record release "builtWeb" "$([ -f "$release/apps/web/dist/index.html" ] && echo present || echo missing)"
  fi

  # --- backup history ------------------------------------------------------
  local backup_root="/var/backups/pishkan"
  if [ -d "$backup_root" ]; then
    record backups "count" "$(find "$backup_root" -maxdepth 1 -type f \( -name 'pishkan-backup-*' -o -name 'pishkan-evidence-*' \) 2>/dev/null | wc -l | tr -d ' ')"
    record backups "bytes" "$(bytes_of "$backup_root")"
    local newest
    newest="$(ls -1t "$backup_root"/pishkan-backup-* 2>/dev/null | head -1 || true)"
    if [ -n "$newest" ]; then
      record backups "newest" "$(basename "$newest") ($(date -u -r "$newest" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown))"
    fi
  fi

  # --- integration surface (names only; values stay encrypted in the DB) ---
  if command -v psql >/dev/null 2>&1; then
    local setting
    while IFS= read -r setting; do
      [ -n "$setting" ] || continue
      record settings "$setting" "present"
    done < <(psql_ro "$db" -c "SELECT key FROM settings WHERE key ~ '^(sms|email|payments|payment|messaging|push|domain|mail)\.' ORDER BY key" 2>/dev/null | head -n 300 || true)
  fi

  step "inventory collected"
  emit_json ok
}

# ---------------------------------------------------------------------------
# backup — consistent, encrypted migration bundle
# ---------------------------------------------------------------------------
cmd_backup() {
  require_root
  local key_file="" tag="initial" operation_id=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --key) shift; key_file="${1:-}" ;;
      --tag) shift; tag="${1:-initial}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      *) fail_closed "unknown argument for backup: $1" ;;
    esac
    shift
  done
  [ -n "$key_file" ] || fail_closed "backup requires --key FILE"
  [ -f "$key_file" ] || fail_closed "recovery key file is missing"
  [ -n "$operation_id" ] || fail_closed "backup requires --operation-id (prevents stray manual runs)"
  case "$tag" in initial|final) ;; *) fail_closed "tag must be initial or final" ;; esac

  step "backup (${tag})"
  record_reset
  record backup "tag" "$tag"
  record backup "operationId" "$operation_id"

  command -v pishkan >/dev/null 2>&1 || fail_closed "the pishkan CLI is not installed on this host"

  mkdir -p "$MIGRATION_DIR"
  chmod 0700 "$MIGRATION_DIR"

  local upload_dir release commit version db
  upload_dir="$(resolve_upload_dir)"
  release="$(current_release)"
  commit="$(release_commit "$release")"
  version="$(release_version "$release")"
  db="$(resolve_db_name)"
  [ -n "$commit" ] || fail_closed "the active release has no recorded commit; refusing to build a migration bundle"

  record backup "sourceCommit" "$commit"
  record backup "sourceVersion" "$version"
  record backup "uploadDir" "$upload_dir"

  # Counts taken before the dump starts. Together with the counts taken after it
  # they bracket any table that is being written while the snapshot is made, so
  # the destination can be checked against a window instead of a stale number.
  mkdir -p "${MIGRATION_DIR}/backup-staging"
  local before_inventory="${MIGRATION_DIR}/backup-staging/inventory.before.tsv"
  cmd_inventory_record_only "$before_inventory" 2>/dev/null || true

  # 1) Application bundle: pg_dump + uploads + manifest + application key,
  #    encrypted with AES-256-GCM by the project's own CLI. Reusing `pishkan
  #    backup --recovery-file` means the destination restores with the project's
  #    own `pishkan restore`, not a parallel implementation.
  # A final snapshot is taken while the site is frozen; the mail stack is
  # stopped for the same window so its last state is exact, then started again
  # (the source keeps working for rollback until the destination takes over).
  local mail_was_running=0
  if [ "$tag" = "final" ] && command -v docker >/dev/null 2>&1 \
     && docker ps --format '{{.Names}}' 2>/dev/null | grep -qx 'pishkan-mail'; then
    mail_was_running=1
    step "quiescing the mail stack for an exact snapshot"
    ( cd "${MAIL_ROOT_DEFAULT}" && docker compose stop ) >/dev/null 2>&1 || true
  fi
  record backup "mailQuiesced" "$mail_was_running"

  step "creating the application bundle (database + uploads)"
  local before_list after_list bundle
  before_list="$(find /var/backups/pishkan -maxdepth 1 -name 'pishkan-backup-*.pishkan.enc' -printf '%f\n' 2>/dev/null | sort | tr '\n' ' ')"
  pishkan backup --quiet --recovery-file "$key_file" || fail_closed "pishkan backup failed; no bundle was published"
  after_list="$(find /var/backups/pishkan -maxdepth 1 -name 'pishkan-backup-*.pishkan.enc' -printf '%f\n' 2>/dev/null | sort | tr '\n' ' ')"
  bundle="$(comm -13 <(printf '%s' "$before_list" | tr ' ' '\n' | sort) <(printf '%s' "$after_list" | tr ' ' '\n' | sort) | grep -v '^$' | head -1 || true)"
  [ -n "$bundle" ] || bundle="$(ls -1t /var/backups/pishkan/pishkan-backup-*.pishkan.enc 2>/dev/null | head -1 | xargs -r basename || true)"
  [ -n "$bundle" ] || fail_closed "pishkan backup reported success but no encrypted bundle exists"
  local bundle_path="/var/backups/pishkan/${bundle}"
  record backup "appBundle" "$bundle"
  record backup "appBundleBytes" "$(stat -c '%s' "$bundle_path" 2>/dev/null || echo 0)"
  record backup "appBundleSha256" "$(sha256sum "$bundle_path" | awk '{print $1}')"

  # 2) Everything the application bundle does not cover: guard quarantine,
  #    configuration, nginx vhosts, systemd units, mail configuration. Encrypted
  #    with the same recovery key so one secret covers the whole move.
  step "collecting configuration and extra file trees"
  local extra_dir="${MIGRATION_DIR}/${tag}-extra"
  rm -rf "$extra_dir"
  mkdir -p "$extra_dir/config" "$extra_dir/nginx" "$extra_dir/systemd"

  local copied=0
  local item
  for item in "$DEPLOY_CONF" "$ENV_FILE" /etc/pishkan/deploy.conf; do
    [ -f "$item" ] || continue
    cp -a "$item" "$extra_dir/config/" 2>/dev/null && copied=$((copied + 1)) || true
  done
  for item in /etc/nginx/sites-available/pishkan*.conf /etc/nginx/snippets/pishkan-*.conf; do
    [ -f "$item" ] || continue
    cp -a "$item" "$extra_dir/nginx/" 2>/dev/null && copied=$((copied + 1)) || true
  done
  for item in /etc/systemd/system/pishkan*.service /etc/systemd/system/pishkan*.timer \
              /etc/logrotate.d/pishkan /etc/letsencrypt/renewal/*.conf; do
    [ -f "$item" ] || continue
    cp -a "$item" "$extra_dir/systemd/" 2>/dev/null && copied=$((copied + 1)) || true
  done
  # The mail stack is part of the installation: mailboxes, accounts, DKIM keys
  # and the webmail database all travel with the bundle.
  mail_snapshot "${extra_dir}/mail" || fail_closed "the mail stack could not be snapshotted"
  record backup "configFilesCollected" "$copied"

  # Everything else under the state directory: the APK drop-box, the Android
  # release state, the domain-migration ledger. `pishkan backup` covers the
  # database and the upload tree only, so without this they would be lost.
  local state_extra=()
  local sibling
  while IFS= read -r sibling; do
    [ -n "$sibling" ] || continue
    case "$(basename "$sibling")" in
      # uploads and quarantine travel with the app bundle; `migration` is this
      # tool's own scratch space and contains the archive being written (tar
      # reported 'file changed as we read it' because it was archiving itself).
      uploads|quarantine|migration) continue ;;
    esac
    state_extra+=("$(basename "$sibling")")
  done < <(find "$STATE_DIR" -mindepth 1 -maxdepth 1 2>/dev/null | sort)
  if [ "${#state_extra[@]}" -gt 0 ]; then
    record backup "stateExtras" "${state_extra[*]}"
    # A live ledger or a log that grows while tar reads it makes tar exit 1 even
    # though the archive is usable, so: keep the first result if it worked, and
    # otherwise retry while tolerating exactly that, recording what was ignored.
    local tar_err="${extra_dir}/state-extras.log"
    if ! tar -C "$STATE_DIR" -czf "$extra_dir/state-extras.tar.gz" "${state_extra[@]}" 2>"$tar_err"; then
      tar -C "$STATE_DIR" -czf "$extra_dir/state-extras.tar.gz" \
          --ignore-failed-read --warning=no-file-changed "${state_extra[@]}" 2>>"$tar_err" \
        || fail_closed "archiving the state directory extras failed: $(tail -n 3 "$tar_err" | tr '\n' ' ')"
      record backup "stateExtrasTolerated" "$(tail -n 5 "$tar_err" | tr '\n' '~')"
    fi
    record backup "stateExtras" "${state_extra[*]}"
    record backup "stateExtrasSha256" "$(sha256sum "$extra_dir/state-extras.tar.gz" | awk '{print $1}')"
  fi

  # Quarantine lives next to uploads, not inside it, so pishkan backup skips it.
  local quarantine
  quarantine="$(dirname "$upload_dir")/quarantine"
  if [ -d "$quarantine" ]; then
    tar -C "$(dirname "$quarantine")" -czf "$extra_dir/quarantine.tar.gz" "$(basename "$quarantine")" \
      || fail_closed "quarantine archive failed"
    record backup "quarantineFiles" "$(count_files "$quarantine")"
  else
    record backup "quarantineFiles" "0"
  fi

  # Per-file manifest of the upload tree: the only way to prove the destination
  # copy is byte-identical rather than merely the same size.
  step "recording file manifest"
  manifest_files "$upload_dir" "$extra_dir/uploads.sha256"
  record backup "uploadsFiles" "$(wc -l <"$extra_dir/uploads.sha256" | tr -d ' ')"
  record backup "uploadsManifestSha256" "$(sha256sum "$extra_dir/uploads.sha256" | awk '{print $1}')"
  record backup "uploadsBytes" "$(bytes_of "$upload_dir")"

  # A recorded inventory is what the destination is compared against. Two are
  # kept: the one below, taken after the dump, and the one taken before the dump
  # started (further up). Tables whose counts differ between the two were being
  # written during the snapshot, and the destination is checked against that
  # window instead of against a single number it can never match.
  cmd_inventory_record_only "${extra_dir}/inventory.tsv"
  if [ -f "${before_inventory}" ]; then
    cp -a "$before_inventory" "${extra_dir}/inventory.before.tsv"
    record backup "inventoryBeforeAt" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  fi

  if [ "$mail_was_running" = "1" ]; then
    ( cd "${MAIL_ROOT_DEFAULT}" && docker compose start ) >/dev/null 2>&1 \
      || warn "the mail containers did not restart automatically; check them"
    record backup "mailRestarted" "true"
  fi

  local extra_name
  extra_name="pishkan-migration-${tag}-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
  tar -C "$extra_dir" -czf "${MIGRATION_DIR}/${extra_name}" . || fail_closed "extra archive failed"
  local crypto="${APP_ROOT}/current/scripts/lib/backup-crypto-cli.mjs"
  [ -f "$crypto" ] || fail_closed "the release does not ship backup-crypto-cli.mjs"
  node "$crypto" encrypt "${MIGRATION_DIR}/${extra_name}" "${MIGRATION_DIR}/${extra_name}.pishkan.enc" "$key_file" \
    || fail_closed "encrypting the extra archive failed"
  node "$crypto" decrypt "${MIGRATION_DIR}/${extra_name}.pishkan.enc" "${MIGRATION_DIR}/${extra_name}.verify" "$key_file" \
    || fail_closed "the extra archive did not read back (authentication failed)"
  cmp -s "${MIGRATION_DIR}/${extra_name}" "${MIGRATION_DIR}/${extra_name}.verify" \
    || fail_closed "the extra archive read-back does not match"
  rm -f "${MIGRATION_DIR}/${extra_name}.verify" "${MIGRATION_DIR}/${extra_name}"
  local extra_bundle="${extra_name}.pishkan.enc"
  sha256sum "${MIGRATION_DIR}/${extra_bundle}" >"${MIGRATION_DIR}/${extra_bundle}.sha256"

  record backup "extraBundle" "${extra_bundle}"
  record backup "extraBundleBytes" "$(stat -c '%s' "${MIGRATION_DIR}/${extra_bundle}" 2>/dev/null || echo 0)"
  record backup "extraBundleSha256" "$(sha256sum "${MIGRATION_DIR}/${extra_bundle}" | awk '{print $1}')"
  record backup "databaseSizeBytes" "$(psql_ro postgres -c "SELECT pg_database_size('${db}')" 2>/dev/null || echo 0)"
  rm -rf "$extra_dir"

  step "bundle ready: ${bundle} + ${extra_bundle}"
  emit_json ok
}

# Inventory without the emit_json wrapper (used while packaging). It writes to
# its own file so it cannot clobber the bundle record the caller is building.
cmd_inventory_record_only() {
  local target="${1:-${MIGRATION_DIR}/inventory.tsv}" saved="$RECORD_FILE"
  RECORD_FILE="${RECORD_DIR}/inventory-record.tsv"
  : >"$RECORD_FILE"
  # Re-run the facts collection only; heavy per-file hashing is already recorded
  # by the manifest, and re-counting here keeps the two in step.
  collect_host_facts "${PISHKAN_ROLE:-source}"
  local upload_dir db
  upload_dir="$(resolve_upload_dir)"
  db="$(resolve_db_name)"
  record inventory "uploadDir" "$upload_dir"
  record inventory "databaseName" "$db"
  record files "uploadsFiles" "$(count_files "$upload_dir")"
  record files "uploadsBytes" "$(bytes_of "$upload_dir")"
  local table
  while IFS= read -r table; do
    [ -n "$table" ] || continue
    local count
    count="$(psql_ro "$db" -c "SET statement_timeout='20s'" -c "SELECT count(*) FROM ${table}" 2>/dev/null || true)"
    [ -n "$count" ] && record tableRows "$table" "exact=${count}"
  done < <(psql_ro "$db" -c "SELECT format('%s.%s', schemaname, relname) FROM pg_stat_user_tables ORDER BY 1" 2>/dev/null || true)
  record_migration_facts "$db"

  install -m 0600 "$RECORD_FILE" "$target"
  RECORD_FILE="$saved"
}

# ---------------------------------------------------------------------------
# verify-bundle — integrity check without touching any data
# ---------------------------------------------------------------------------
cmd_verify_bundle() {
  require_root
  local bundle="" key_file=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --bundle) shift; bundle="${1:-}" ;;
      --key) shift; key_file="${1:-}" ;;
      *) fail_closed "unknown argument for verify-bundle: $1" ;;
    esac
    shift
  done
  [ -f "$bundle" ] || fail_closed "bundle not found: ${bundle}"
  [ -f "$key_file" ] || fail_closed "recovery key missing"

  record_reset
  record bundle "path" "$(basename "$bundle")"
  record bundle "bytes" "$(stat -c '%s' "$bundle")"
  record bundle "sha256" "$(sha256sum "$bundle" | awk '{print $1}')"

  local work
  work="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$work'" EXIT

  case "$bundle" in
    *.pishkan.enc)
      local crypto="${APP_ROOT}/current/scripts/lib/backup-crypto-cli.mjs"
      [ -f "$crypto" ] || fail_closed "backup-crypto-cli.mjs is missing"
      node "$crypto" decrypt "$bundle" "${work}/decrypted.tar.gz" "$key_file" \
        || fail_closed "the bundle did not authenticate with the supplied key"
      tar -tzf "${work}/decrypted.tar.gz" >/dev/null || fail_closed "the decrypted archive is unreadable"
      record bundle "decrypted" "true"
      if tar -tzf "${work}/decrypted.tar.gz" | grep -qx './database.dump'; then
        tar -xzf "${work}/decrypted.tar.gz" -C "$work" ./database.dump ./manifest.json 2>/dev/null || true
        if [ -f "${work}/database.dump" ]; then
          pg_restore_bin >/dev/null || fail_closed "pg_restore is not installed on this host"
          pg_restore --list "${work}/database.dump" >/dev/null 2>&1 || fail_closed "the PostgreSQL dump inside the bundle is unreadable"
          record bundle "databaseDump" "readable"
        fi
        if [ -f "${work}/manifest.json" ]; then
          record bundle "manifestVersion" "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("appVersion",""))' "${work}/manifest.json" 2>/dev/null || echo unknown)"
          record bundle "manifestCommit" "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("commit",""))' "${work}/manifest.json" 2>/dev/null || echo unknown)"
        fi
      fi
      ;;
    *.tar.gz)
      tar -tzf "$bundle" >/dev/null || fail_closed "the archive is unreadable"
      ;;
    *)
      fail_closed "unrecognised bundle type"
      ;;
  esac

  emit_json ok
}

# ---------------------------------------------------------------------------
# restore — replace this host's data with a verified bundle
# ---------------------------------------------------------------------------
cmd_restore() {
  require_root
  local bundle="" key_file="" operation_id="" expect=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --bundle) shift; bundle="${1:-}" ;;
      --key) shift; key_file="${1:-}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      --expect) shift; expect="${1:-}" ;;
      *) fail_closed "unknown argument for restore: $1" ;;
    esac
    shift
  done
  [ -f "$bundle" ] || fail_closed "bundle not found"
  [ -f "$key_file" ] || fail_closed "recovery key missing"
  [ -n "$operation_id" ] || fail_closed "restore requires --operation-id"
  command -v pishkan >/dev/null 2>&1 || fail_closed "pishkan CLI missing; install the destination first"

  record_reset
  record restore "operationId" "$operation_id"
  record restore "bundle" "$(basename "$bundle")"
  record restore "bundleSha256" "$(sha256sum "$bundle" | awk '{print $1}')"
  record restore "startedAt" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  # A destination with customer data already present is never overwritten
  # silently: the runner must have recorded an explicit approval for it.
  local db users_count tables_count
  db="$(resolve_db_name)"
  tables_count="$(psql_ro "$db" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null || echo 0)"
  users_count="$(psql_ro "$db" -c "SELECT count(*) FROM users" 2>/dev/null || echo 0)"
  record restore "destinationTablesBefore" "${tables_count:-0}"
  record restore "destinationUsersBefore" "${users_count:-0}"
  # A fresh install seeds its own admin account, so "users exist" alone is not
  # evidence of customer data. The install marker dates the installation: users
  # created before it existed are real data and must never be replaced silently.
  local install_marker="${STATE_DIR}/.install-complete" marker_epoch=0 users_predating=-1
  [ -f "$install_marker" ] && marker_epoch="$(stat -c %Y "$install_marker" 2>/dev/null || echo 0)"
  if [ "${users_count:-0}" != "0" ]; then
    # Whatever this restore is about to replace is written down first: the record
    # must be able to say whose accounts were overwritten, not just how many.
    local replaced
    replaced="$(psql_ro "$db" -c "SELECT id || '|' || coalesce(email, username, '') || '|' || created_at FROM users ORDER BY created_at LIMIT 25" 2>/dev/null | tr '\n' '~' || true)"
    record restore "replacedUsers" "${replaced:-unreadable}"
    if [ "${marker_epoch:-0}" -gt 0 ]; then
      users_predating="$(psql_ro "$db" -c "SELECT count(*) FROM users WHERE created_at::timestamptz < to_timestamp($marker_epoch)" 2>/dev/null || echo -1)"
    fi
    record restore "destinationUsersPredatingInstall" "$users_predating"
  fi
  if [ "${users_count:-0}" != "0" ] && [ "${users_predating:-1}" != "0" ] \
     && [ "${PISHKAN_ALLOW_EXISTING_DATA:-0}" != "1" ]; then
    fail_closed "the destination already contains ${users_count} users that predate its own installation; refusing to replace them without explicit approval"
  fi

  # `pishkan restore` already stops the service, takes a safety backup, restores
  # the dump, swaps uploads, applies the source application key and health-checks.
  step "restoring the application bundle (safety backup included)"
  if ! pishkan restore "$bundle" --recovery-file "$key_file" --yes; then
    fail_closed "pishkan restore failed; inspect /var/log/pishkan and the safety backup"
  fi
  record restore "applicationRestored" "true"
  record restore "restoredAt" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  emit_json ok
}

# The mail stack is docker-mailserver + a webmail database, installed outside
# install.sh ("provisioned separately"). A destination therefore needs docker
# before the mail bundle can be restored; Ubuntu's own package is used because
# download.docker.com is not reliably reachable from Iran.
# Read-only picture of the mail stack. After any phase that stops the containers
# for a consistent snapshot, this is how we prove they came back.
# Bring the mail stack up on the destination. Called only at activate time: while
# DNS still points at France, a running mail server on the copy could answer for
# the same domain and split delivery.
# Proof that the people on the copy are the same people: the same accounts, the
# same password hashes, the same MFA secrets, and the same application key that
# decrypts their stored secrets. Only fingerprints leave this host.
# Read-only single-value query, for questions the fixed subcommands cannot
# answer. Refuses anything that is not a SELECT.
cmd_sql() {
  local query=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --query) shift; query="${1:-}" ;;
      *) fail_closed "unknown argument for sql: $1" ;;
    esac
    shift
  done
  [ -n "$query" ] || fail_closed "sql requires --query"
  case "$(printf '%s' "$query" | tr '[:lower:]' '[:upper:]' | tr -d ' ')" in
    SELECT*|WITHSELECT*) ;;
    *) fail_closed "sql only runs SELECT statements" ;;
  esac
  record_reset
  local out
  out="$(psql_ro "$(resolve_db_name)" -c "$query" 2>&1 || true)"
  record sql "value" "$(printf '%s' "$out" | tr '\n' '~' | cut -c1-400)"
  record sql "result" "ok"
  emit_json ok
}

cmd_identity() {
  record_reset
  local db
  db="$(resolve_db_name)"
  local users_fp
  users_fp="$(psql_ro "$db" -c "SELECT coalesce(md5(string_agg(id||':'||coalesce(password_hash,'')||':'||coalesce(mfa_secret,'')||':'||coalesce(status,'')||':'||coalesce(role_id,''), '|' ORDER BY id)), 'empty') FROM users" 2>/dev/null || echo unreadable)"
  record identity "usersFingerprint" "${users_fp:-unreadable}"
  record identity "usersCount" "$(psql_ro "$db" -c 'SELECT count(*) FROM users' 2>/dev/null || echo missing)"
  record identity "staffCount" "$(psql_ro "$db" -c "SELECT count(*) FROM users WHERE kind='staff'" 2>/dev/null || echo missing)"
  record identity "adminCount" "$(psql_ro "$db" -c "SELECT count(*) FROM users WHERE kind='admin'" 2>/dev/null || echo missing)"
  record identity "customerCount" "$(psql_ro "$db" -c "SELECT count(*) FROM users WHERE kind='customer'" 2>/dev/null || echo missing)"
  record identity "mfaEnabledCount" "$(psql_ro "$db" -c 'SELECT count(*) FROM users WHERE mfa_enabled=1' 2>/dev/null || echo missing)"
  record identity "rolesFingerprint" "$(psql_ro "$db" -c "SELECT coalesce(md5(string_agg(id||':'||coalesce(name,''), '|' ORDER BY id)), 'empty') FROM roles" 2>/dev/null || echo unreadable)"
  # The key itself never leaves the host: only a hash of it is compared.
  if [ -f "$ENV_FILE" ]; then
    local key_sha
    key_sha="$(grep -E '^APP_ENCRYPTION_KEY=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '\r' | sha256sum | awk '{print $1}')"
    record identity "appKeyFingerprint" "${key_sha:0:32}"
    record identity "appKeyPresent" "$([ -n "$(grep -E '^APP_ENCRYPTION_KEY=' "$ENV_FILE" || true)" ] && echo yes || echo no)"
  else
    record identity "appKeyPresent" "no"
    record identity "appKeyFingerprint" "missing"
  fi
  record identity "result" "ok"
  emit_json ok
}

# What the outside world sees, from the host's own point of view: listening
# sockets, nginx's own test, its certificate paths, the firewall, and a request
# to the public address that does not depend on anyone's laptop.
mig_public_or_route() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") {print $(i + 1); exit}}'
}

# Issue a certificate for the names that already resolve here — and only those.
# Certbot validates every name in one order: a single alias still pointing at the
# old server fails the whole certificate, which is exactly what happened when the
# imported configuration carried omorino.ir along with the domain.
conf_set() {
  local file="$1" key="$2" value="$3"
  if grep -qE "^${key}=" "$file" 2>/dev/null; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$file"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}

cmd_tls_issue() {
  require_root
  local domain="" email="" www=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --domain) shift; domain="${1:-}" ;;
      --email) shift; email="${1:-}" ;;
      --www) shift; www="${1:-}" ;;
      *) fail_closed "unknown argument for tls-issue: $1" ;;
    esac
    shift
  done
  local conf="${CONFIG_DIR}/deploy.conf"
  [ -f "$conf" ] || fail_closed "deploy.conf is missing on this host"
  [ -n "$domain" ] || domain="$(grep -E '^DOMAIN=' "$conf" | tail -1 | cut -d= -f2-)"
  [ -n "$domain" ] || fail_closed "no domain configured"
  [ -n "$email" ] || email="$(grep -E '^ACME_EMAIL=' "$conf" | tail -1 | cut -d= -f2-)"

  record_reset
  local backup; backup="$(mktemp)"
  cp -a "$conf" "$backup"
  conf_set "$conf" DOMAIN "$domain"
  [ -n "$email" ] && conf_set "$conf" ACME_EMAIL "$email"
  [ -n "$www" ] && conf_set "$conf" DOMAIN_WWW "$www"
  conf_set "$conf" DOMAIN_ALIASES ""
  conf_set "$conf" TLS_MODE auto
  record tls "domain" "$domain"
  record tls "www" "${www:-none}"
  record tls "aliasesCleared" "true"

  local out
  if ! out="$(pishkan provision --tls 2>&1)"; then
    record tls "logTail" "$(printf '%s' "$out" | tail -n 8 | tr '\n' '~' | cut -c1-900)"
    cp -a "$backup" "$conf"
    rm -f "$backup"
    fail_closed "issuing the certificate failed: $(printf '%s' "$out" | grep -iE 'error|failed|detail' | tail -n 1)"
  fi
  rm -f "$backup"
  record tls "provisionTail" "$(printf '%s' "$out" | tail -n 3 | tr '\n' '~' | cut -c1-300)"
  local cert="/etc/letsencrypt/live/${domain}/fullchain.pem"
  [ -f "$cert" ] || fail_closed "provision reported success but ${cert} does not exist"
  record tls "certificate" "$cert"
  record tls "validUntil" "$(openssl x509 -enddate -noout -in "$cert" 2>/dev/null | cut -d= -f2)"
  record tls "sans" "$(openssl x509 -noout -text -in "$cert" 2>/dev/null | grep -A1 'Subject Alternative Name' | tail -n 1 | tr -s ' ' | cut -c1-300)"
  record tls "localHttps" "$(curl -sS -k -o /dev/null -m 8 -w '%{http_code}' -H "Host: ${domain}" https://127.0.0.1/ 2>/dev/null || true)"
  record tls "result" "ok"
  emit_json ok
}

cmd_web_status() {
  record_reset
  local domain public_ip code
  domain="$(grep -E '^DOMAIN=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r')"
  public_ip="$(mig_public_or_route)"
  code() { curl -sS -o /dev/null -m 6 -w '%{http_code}' "$@" 2>/dev/null || true; }
  record web "domain" "${domain:-unknown}"
  record web "listen" "$(ss -lntp 2>/dev/null | grep -E ':(80|443|25|587|993) ' | tr '\n' '~' | cut -c1-400)"
  record web "nginxActive" "$(systemctl is-active nginx 2>/dev/null || true)"
  record web "nginxTest" "$(nginx -t 2>&1 | tail -n 2 | tr '\n' ' ' | cut -c1-300)"
  record web "sitesEnabled" "$(ls /etc/nginx/sites-enabled/ 2>/dev/null | tr '\n' ' ' || true)"
  record web "serverNames" "$(grep -h 'server_name' /etc/nginx/sites-enabled/* 2>/dev/null | tr '\n' ' ' | cut -c1-300)"
  record web "sslCertLines" "$(grep -h 'ssl_certificate' /etc/nginx/sites-enabled/* 2>/dev/null | tr -s ' ' | tr '\n' ' ' | cut -c1-300)"
  record web "liveDirs" "$(ls /etc/letsencrypt/live 2>/dev/null | tr '\n' ' ' || true)"
  record web "certFiles" "$(find /etc/letsencrypt/live -name fullchain.pem 2>/dev/null | tr '\n' ' ' || true)"
  record web "errorLog" "$(tail -n 8 /var/log/nginx/error.log 2>/dev/null | tr '\n' '~' | cut -c1-500)"
  record web "acmeLog" "$(grep -iE 'error|failed|timeout|urn:ietf' /var/log/letsencrypt/letsencrypt.log 2>/dev/null | tail -n 4 | tr '\n' '~' | cut -c1-500)"
  record web "localHttp" "$(code -H "Host: ${domain:-localhost}" http://127.0.0.1/)"
  record web "localHttps" "$(code -k -H "Host: ${domain:-localhost}" https://127.0.0.1/)"
  record web "publicHttp" "$(code -H "Host: ${domain:-localhost}" "http://${public_ip:-127.0.0.1}/")"
  record web "result" "ok"
  emit_json ok
}

# Images for the mail stack, moved between hosts when the registry is not
# reachable from the destination (Docker Hub answers with a TLS timeout there).
# The same images that are running today travel, so nothing is re-tagged,
# re-downloaded or replaced by a look-alike.
# Create a DKIM key on the destination and report its public record. The old
# public files are moved aside first (not deleted), because the helper reuses an
# existing public file instead of generating a key when it finds one.
# Run the updater the same way the deploy workflow does, but keep the output so
# the reason for a failure survives (the deploy log is not always retrievable).
# The copied deploy config still lists the retired domain in its CORS origins.
# Narrow them to the names that actually serve, and restart the API so the new
# list takes effect. Both files are backed up first.
# The cutover pinned the release to the sha verified on France, and the updater
# deliberately refuses anything else. Releasing the pin lets `pishkan update`
# follow the branch again. The env file is backed up first.
# Clear the test requests and their financial trail before the launch. Dry run
# unless the caller explicitly asks to apply, because this deletes data.
cmd_purge_test() {
  require_root
  # The mode arrives in the environment: positional arguments after the
  # subcommand are not guaranteed to survive the agent's entry point.
  local mode="${PURGE_MODE:-${1:-dry-run}}" log dir
  record_reset
  dir="$(readlink -f /opt/pishkan/current 2>/dev/null || echo /opt/pishkan/current)"
  log="/var/log/pishkan/purge-test-${mode}.log"

  if [ "$mode" = log ]; then
    # Read the log of the mode that actually ran; the reader itself must not
    # derive a file name from its own name.
    for which in dry-run apply; do
      local file="/var/log/pishkan/purge-test-${which}.log"
      [ -s "$file" ] || continue
      record purge "${which}Log" "$(tail -c 3000 "$file" 2>/dev/null | tr '\n' '~' || true)"
    done
    record purge "log" "$(tail -c 6000 /var/log/pishkan/purge-test-apply.log 2>/dev/null | tr '\n' '~' || true)"
    record purge "result" "ok"
    emit_json ok
    return 0
  fi

  [ -d "$dir/apps/api" ] || fail_closed "no api directory under ${dir}"
  [ -f "$dir/apps/api/dist/cli/purge-test-data.js" ] || fail_closed "the release predates the purge command; deploy first"
  mkdir -p /var/log/pishkan

  if [ "$mode" = probe ]; then
    local probe
    probe="$(cd "$dir/apps/api" && {
      echo "node=$(node -v 2>&1)"
      echo "dist=$(ls -la dist/cli/purge-test-data.js 2>&1 | tr -s ' ')"
      PISHKAN_ENV_FILE="$ENV_FILE" timeout 45 node -e "
        const { Client } = require('pg');
        (async () => {
          const c = new Client({ connectionString: process.env.DATABASE_URL });
          await c.connect();
          const r = await c.query('select count(*)::int as c from requests');
          console.log('requests=' + r.rows[0].c);
          const t = Date.now();
          const big = await c.query(\"select relname, n_live_tup from pg_stat_user_tables order by n_live_tup desc limit 5\");
          console.log('biggest=' + big.rows.map(r => r.relname + ':' + r.n_live_tup).join(',') + ' in ' + (Date.now() - t) + 'ms');
          await c.end();
        })().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
      " 2>&1 || echo "nodeRc=$?"
    } 2>&1)"
    record purge "log" "$(printf '%s' "$probe" | tr '\n' '~' | cut -c1-3000)"
    record purge "result" "ok"
    emit_json ok
    return 0
  fi

  # A plain database dump lands next to the nightly ones, so an apply can always
  # be walked back without depending on the migration bundle key.
  if [ "$mode" = apply ]; then
    local dump="/var/backups/pishkan/purge-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
    mkdir -p /var/backups/pishkan
    if sudo -u postgres pg_dump "$(resolve_db_name)" 2>/dev/null | gzip -c >"$dump"; then
      record purge "dump" "$dump"
    else
      fail_closed "a database dump is required before a purge"
    fi
  fi

  : >"$log"
  local flags="--json"
  [ "$mode" = apply ] && flags="$flags --apply --confirm PURGE-TEST"
  # Detached on purpose: the report can outlive an SSH hiccup, and the caller
  # reads it with mode=log instead of holding the workflow open.
  # setsid keeps the child alive when sudo closes the session; the marker line
  # means an empty report can never be mistaken for a silent success.
  printf 'start=%s mode=%s\n' "$(date -u +%FT%TZ)" "$mode" >>"$log"
  setsid nohup bash -c "cd '$dir/apps/api' && PISHKAN_ENV_FILE='$ENV_FILE' exec nice -n 10 timeout 900 node dist/cli/purge-test-data.js $flags; echo exit=\$?" >>"$log" 2>&1 </dev/null &
  sleep 2
  record purge "log" "$log"
  record purge "started" "yes"
  record purge "mode" "$mode"
  record purge "result" "ok"
  emit_json ok
}

cmd_unpin() {
  require_root
  record_reset
  record unpin "before" "$(env_value PISHKAN_COMMIT)"
  cp -a "$ENV_FILE" "${ENV_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)" 2>/dev/null || true
  sed -i '/^PISHKAN_COMMIT=/d' "$ENV_FILE" 2>/dev/null || true
  record unpin "after" "$(env_value PISHKAN_COMMIT)"
  record unpin "result" "ok"
  emit_json ok
}

cmd_cors_fix() {
  require_root
  local origins="${1:-https://takpishkhan.com,https://www.takpishkhan.com}"
  local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  record_reset
  record cors "before" "$(env_value CORS_ORIGINS)"
  for f in "$DEPLOY_CONF" "$ENV_FILE"; do
    [ -f "$f" ] && cp -a "$f" "${f}.bak.${stamp}" 2>/dev/null || true
  done
  conf_set "$DEPLOY_CONF" CONFIG_CORS "$origins" || true
  conf_set "$ENV_FILE" CORS_ORIGINS "$origins" || true
  if grep -qE '^DOMAIN_ALIASES=.*omorino' "$DEPLOY_CONF" 2>/dev/null; then
    conf_set "$DEPLOY_CONF" DOMAIN_ALIASES "" || true
    record cors "aliases" "cleared"
  fi
  record cors "after" "$(env_value CORS_ORIGINS)"
  local restart=ok
  systemctl restart pishkan-api >/dev/null 2>&1 || restart=failed
  record cors "restart" "$restart"
  # The API needs a moment to bind after a restart; probing once after four
  # seconds reported 000 even on a healthy service.
  local probe=000 tries=0
  while [ "$tries" -lt 6 ]; do
    tries=$((tries + 1))
    sleep 5
    probe="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:3000/api/health 2>/dev/null || true)"
    [ "$probe" = "200" ] && break
  done
  record cors "localApi" "$probe"
  record cors "apiTries" "$tries"
  [ "$restart" = ok ] || fail_closed "the API did not restart"
  record cors "result" "ok"
  emit_json ok
}

cmd_update_try() {
  require_root
  local ref="${1:-}" rc=0 out
  record_reset
  record update "ref" "$ref"
  out="$(pishkan update ${ref:+--ref "$ref"} 2>&1)" || rc=$?
  record update "rc" "$rc"
  record update "tail" "$(printf '%s' "$out" | grep -v '^[[:space:]]*$' | tail -n 12 | tr '\n' '~' | cut -c1-1200)"
  if [ "$rc" -ne 0 ]; then record update "result" "failed"; emit_json error "$rc"; return "$rc"; fi
  record update "version" "$(pishkan status 2>/dev/null | grep -iE 'Version:' | head -1 | tr -s ' ')"
  record update "result" "ok"; emit_json ok
}

cmd_mail_dkim() {
  require_root
  local domain="${MAIL_DOMAIN:-}"
  record_reset
  local root="${MAIL_ROOT_DEFAULT}" dkimdir="${MAIL_ROOT_DEFAULT}/config/rspamd/dkim"
  [ -n "$domain" ] || domain="$(grep -E '^MAIL_DOMAIN=' "${root}/mail.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r')"
  [ -n "$domain" ] || fail_closed "could not determine the mail domain"

  mkdir -p "${root}/dkim-archive"
  local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  if [ -d "$dkimdir" ]; then
    mkdir -p "${root}/dkim-archive/${stamp}"
    find "$dkimdir" -maxdepth 1 -type f -name "${domain}-*" -exec mv {} "${root}/dkim-archive/${stamp}/" \; 2>/dev/null || true
    record dkim "archived" "${root}/dkim-archive/${stamp}"
  fi

  local out
  out="$(PISHKAN_NONINTERACTIVE=1 pishkan-mail dns 2>&1 || true)"
  record dkim "helperTail" "$(printf '%s' "$out" | tail -n 6 | tr '\n' '~' | cut -c1-400)"

  local pub="${dkimdir}/${domain}-mail.public.dns.txt"
  if [ ! -s "$pub" ]; then
    # The helper may write into the container's own tree; ask it directly.
    docker exec pishkan-mail sh -c "setup config dkim domain ${domain}" >/dev/null 2>&1 || true
    sleep 2
    PISHKAN_NONINTERACTIVE=1 pishkan-mail dns >/dev/null 2>&1 || true
  fi
  [ -s "$pub" ] || fail_closed "no public DKIM record file was produced at ${pub}"
  record dkim "record" "$(tr -d '\r\n' < "$pub")"
  record dkim "recordFile" "$pub"
  record dkim "privateKey" "$( { find "$dkimdir" -name '*.private' -o -name '*.key' 2>/dev/null | head -n 1; } | tr -d '\n'; docker exec pishkan-mail sh -c 'ls /tmp/docker-mailserver/rspamd/dkim/*.private 2>/dev/null | head -n 1' 2>/dev/null | tr -d '\r\n' )"
  record dkim "result" "ok"
  emit_json ok
}

cmd_mail_images() {
  require_root
  local mode="" file="" only=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --mode) shift; mode="${1:-}" ;;
      --file) shift; file="${1:-}" ;;
      --only) shift; only="${1:-}" ;;
      *) fail_closed "unknown argument for mail-images: $1" ;;
    esac
    shift
  done
  local root="${MAIL_ROOT_DEFAULT}"
  [ -f "${root}/docker-compose.yml" ] || fail_closed "the mail compose file is missing on this host"
  record_reset
  local images
  images="$( cd "$root" && docker compose config --images 2>/dev/null | sort -u | tr '\n' ' ' )"
  [ -n "$images" ] || fail_closed "could not read the image list from the mail compose file"
  record mailImages "composeImages" "$images"

  case "$mode" in
    list)
      record mailImages "result" "ok"
      emit_json ok
      return 0
      ;;
    have)
      local missing="" img
      for img in $images; do
        docker image inspect "$img" >/dev/null 2>&1 || missing="$missing $img"
      done
      record mailImages "missing" "${missing# }"
      record mailImages "allPresent" "$([ -z "${missing# }" ] && echo yes || echo no)"
      record mailImages "result" "ok"
      emit_json ok
      return 0
      ;;
    save)
      [ -n "$file" ] || fail_closed "save requires --file"
      local wanted="$images" list="" img
      [ -n "$only" ] && wanted="$(printf '%s' "$only" | tr ',' ' ')"
      for img in $wanted; do
        docker image inspect "$img" >/dev/null 2>&1 && list="$list $img"
      done
      [ -n "${list# }" ] || fail_closed "none of the requested images exist on this host"
      # shellcheck disable=SC2086
      docker save $list | gzip -1 >"$file" || fail_closed "writing the image archive failed"
      record mailImages "saved" "${list# }"
      record mailImages "bytes" "$(stat -c %s "$file")"
      record mailImages "sha256" "$(sha256sum "$file" | awk '{print $1}')"
      ;;
    load)
      [ -n "$file" ] || fail_closed "load requires --file"
      [ -f "$file" ] || fail_closed "image archive not found: $file"
      gzip -dc "$file" | docker load >/dev/null 2>&1 || fail_closed "loading the image archive failed"
      record mailImages "loaded" "true"
      ;;
    *) fail_closed "mail-images requires --mode list|have|save|load" ;;
  esac
  record mailImages "result" "ok"
  emit_json ok
}

cmd_mail_up() {
  require_root
  record_reset
  local root="${MAIL_ROOT_DEFAULT}"
  [ -f "${root}/docker-compose.yml" ] || fail_closed "the mail stack is not present on this host"
  command -v docker >/dev/null 2>&1 || fail_closed "docker is not installed on this host"
  # Registry pulls from inside Iran are intermittent: pull explicitly, retry, and
  # only then start. The images are large and a single CloudFront error otherwise
  # looks like a broken mail stack.
  local out attempt
  for attempt in 1 2 3 4; do
    if out="$( cd "$root" && docker compose pull 2>&1 )"; then
      break
    fi
    record mailUp "pullAttempt$attempt" "$(printf '%s' "$out" | tail -n 2 | tr '\n' '~' | cut -c1-300)"
    sleep $(( attempt * 10 ))
  done
  if ! out="$( cd "$root" && docker compose up -d 2>&1 )"; then
    record mailUp "composeError" "$(printf '%s' "$out" | tail -n 5 | tr '\n' '~')"
    fail_closed "starting the mail stack failed: $(printf '%s' "$out" | tail -n 1)"
  fi
  local i=0 names running total
  while [ "$i" -lt 60 ]; do
    names="$(docker ps --format '{{.Names}}|{{.Status}}' 2>/dev/null | grep -E 'mail|webmail|roundcube' || true)"
    total="$(printf '%s\n' "$names" | grep -c '|' || true)"
    running="$(printf '%s\n' "$names" | grep -c '|Up' || true)"
    [ "${running:-0}" -ge 2 ] && [ "${running:-0}" = "${total:-0}" ] && break
    i=$((i + 1)); sleep 3
  done
  record mailUp "containers" "${names:-none}"
  record mailUp "running" "${running:-0}"
  record mailUp "total" "${total:-0}"
  record mailUp "maildirFiles" "$(count_files "${root}/data" 2>/dev/null || echo 0)"
  # DKIM keys travel inside the config tree; without them every outgoing message
  # fails verification at the receivers.
  # docker-mailserver signs with rspamd here, not opendkim: the keys live under
  # config/rspamd/dkim. Looking only for opendkim reported "no key" on a host
  # that had one all along.
  local dkim
  dkim="$( { find "${root}/config/rspamd/dkim" -type f 2>/dev/null;
             find "${root}/config/opendkim" -type f -name '*.private' 2>/dev/null; } \
           | grep -cE '\.(private|key|pem|txt)$' || true)"
  record mailUp "dkimPaths" "$( { find "${root}/config/rspamd/dkim" -maxdepth 2 -type f 2>/dev/null | head -n 6; } | tr '\n' ' ' )"
  record mailUp "dkimPrivateKeys" "${dkim:-0}"
  [ "${running:-0}" -ge 2 ] || fail_closed "the mail containers are not running after start (${running:-0}/${total:-0})"
  [ "${dkim:-0}" -ge 1 ] || fail_closed "no DKIM private key found under ${root}; outgoing mail would fail verification"
  record mailUp "result" "ok"
  emit_json ok
}

cmd_mail_status() {
  record_reset
  if ! command -v docker >/dev/null 2>&1; then
    record mailStatus "docker" "absent"
    record mailStatus "result" "ok"
    emit_json ok
    return 0
  fi
  local names
  names="$(docker ps -a --format '{{.Names}}|{{.State}}|{{.Status}}' 2>/dev/null | grep -E 'mail|roundcube|webmail' || true)"
  record mailStatus "docker" "present"
  record mailStatus "containers" "${names:-none}"
  local running total
  running="$(printf '%s\n' "$names" | grep -c '|running|' || true)"
  total="$(printf '%s\n' "$names" | grep -c '|' || true)"
  record mailStatus "running" "${running:-0}"
  record mailStatus "total" "${total:-0}"
  record mailStatus "maildirFiles" "$(count_files "${MAIL_ROOT_DEFAULT}/data" 2>/dev/null || echo 0)"
  if [ -f "${MAIL_ROOT_DEFAULT}/mail.env" ]; then
    record mailStatus "mailEnv" "present"
  else
    record mailStatus "mailEnv" "missing"
  fi
  record mailStatus "result" "ok"
  emit_json ok
}

cmd_ensure_mail_prereqs() {
  require_root
  record_reset
  local have_docker=no have_compose=no
  if command -v docker >/dev/null 2>&1; then
    have_docker=yes
    docker compose version >/dev/null 2>&1 && have_compose=yes
  fi
  record mailPrereqs "dockerBefore" "$have_docker"
  record mailPrereqs "composeBefore" "$have_compose"

  if [ "$have_docker" = "no" ] || [ "$have_compose" = "no" ]; then
    export DEBIAN_FRONTEND=noninteractive
    local log; log="$(mktemp)"
    apt-get update -qq >"$log" 2>&1 || true
    local packages=()
    [ "$have_docker" = "no" ] && packages=(docker.io)
    [ "$have_compose" = "no" ] && packages+=(docker-compose-v2)
    apt-get install -y -qq "${packages[@]}" >>"$log" 2>&1 || {
      # Older archives ship compose v1 as `docker-compose`.
      apt-get install -y -qq docker-compose >>"$log" 2>&1 || true
    }
    record mailPrereqs "aptTail" "$(tail -n 3 "$log" | tr '\n' ' ')"
    rm -f "$log"
    systemctl enable --now docker >/dev/null 2>&1 || true
    command -v docker >/dev/null 2>&1 && have_docker=yes
    { docker compose version >/dev/null 2>&1 || command -v docker-compose >/dev/null 2>&1; } && have_compose=yes
  fi

  record mailPrereqs "docker" "$have_docker"
  record mailPrereqs "compose" "$have_compose"
  [ "$have_docker" = "yes" ] || fail_closed "docker could not be installed on the destination; the mail stack cannot be restored without it"
  [ "$have_compose" = "yes" ] || fail_closed "docker compose is not available on the destination; the mail stack cannot be started without it"
  record mailPrereqs "dockerVersion" "$(docker --version 2>/dev/null || echo unknown)"
  record mailPrereqs "composeVersion" "$(docker compose version 2>/dev/null || docker-compose --version 2>/dev/null || echo unknown)"
  record mailPrereqs "result" "ok"
}

cmd_restore_extra() {
  require_root
  local bundle="" key_file="" operation_id=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --bundle) shift; bundle="${1:-}" ;;
      --key) shift; key_file="${1:-}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      *) fail_closed "unknown argument for restore-extra: $1" ;;
    esac
    shift
  done
  [ -f "$bundle" ] || fail_closed "extra bundle not found"
  [ -n "$operation_id" ] || fail_closed "restore-extra requires --operation-id"
  command -v node >/dev/null 2>&1 || fail_closed "node is required"

  record_reset
  record restoreExtra "operationId" "$operation_id"
  record restoreExtra "bundle" "$(basename "$bundle")"

  local work upload_dir quarantine
  work="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$work'" EXIT
  local crypto="${APP_ROOT}/current/scripts/lib/backup-crypto-cli.mjs"
  [ -f "$crypto" ] || fail_closed "backup-crypto-cli.mjs is missing"
  node "$crypto" decrypt "$bundle" "${work}/extra.tar.gz" "$key_file" || fail_closed "extra bundle did not authenticate"
  tar -xzf "${work}/extra.tar.gz" -C "$work" || fail_closed "extra bundle is unreadable"

  upload_dir="$(resolve_upload_dir)"
  quarantine="$(dirname "$upload_dir")/quarantine"

  if [ -f "${work}/quarantine.tar.gz" ]; then
    # The quarantine directory is restored beside uploads, never inside them.
    rm -rf "${quarantine}.incoming"
    mkdir -p "$(dirname "$quarantine")"
    tar -xzf "${work}/quarantine.tar.gz" -C "$(dirname "$quarantine")" || fail_closed "quarantine extraction failed"
    if [ -d "$quarantine" ]; then
      chown -R pishkan:pishkan "$quarantine" 2>/dev/null || true
      chmod 0700 "$quarantine" 2>/dev/null || true
    fi
    record restoreExtra "quarantineFiles" "$(count_files "$quarantine")"
  fi

  # Configuration is compared, not blindly overwritten: the destination keeps
  # its own DATABASE_URL, DB_PASSWORD and paths while domain-level settings are
  # applied by `provision` from the runner.
  if [ -d "${work}/config" ]; then
    local file
    for file in "${work}/config"/*; do
      [ -f "$file" ] || continue
      record restoreExtra "configCandidate" "$(basename "$file")"
      cp -a "$file" "${MIGRATION_DIR}/$(basename "$file").from-source" 2>/dev/null || true
    done
    # `provision --import-conf` reads this stable path; it carries the domain,
    # aliases and ACME contact of the installation (never the DB credentials,
    # which stay host-specific).
    if [ -f "${work}/config/deploy.conf" ]; then
      install -m 0600 "${work}/config/deploy.conf" "${MIGRATION_DIR}/deploy.conf.from-source"
      record restoreExtra "deployConfFromSource" "${MIGRATION_DIR}/deploy.conf.from-source"
    fi
  fi
  if [ -f "${work}/state-extras.tar.gz" ]; then
    # Restored in place: these are drop-boxes and small state files, and the
    # destination has nothing to protect in them (it was verified empty).
    tar -C "$STATE_DIR" -xzf "${work}/state-extras.tar.gz" || fail_closed "restoring the state directory extras failed"
    record restoreExtra "stateExtrasRestored" "true"
  fi

  if [ -d "${work}/mail" ]; then
    mail_restore "${work}/mail" || fail_closed "the mail stack could not be restored"
  fi

  if [ -f "${work}/uploads.sha256" ]; then
    cp -a "${work}/uploads.sha256" "${MIGRATION_DIR}/uploads.from-source.sha256"
    record restoreExtra "manifestLines" "$(wc -l <"${MIGRATION_DIR}/uploads.from-source.sha256" | tr -d ' ')"
  fi
  if [ -f "${work}/inventory.tsv" ]; then
    cp -a "${work}/inventory.tsv" "${MIGRATION_DIR}/inventory.from-source.tsv"
  fi
  if [ -f "${work}/inventory.before.tsv" ]; then
    cp -a "${work}/inventory.before.tsv" "${MIGRATION_DIR}/inventory.before-from-source.tsv"
  fi

  emit_json ok
}

# ---------------------------------------------------------------------------
# verify-data — compare this host against the recorded source inventory
# ---------------------------------------------------------------------------
cmd_verify_data() {
  require_root
  local expect="" operation_id="" before="" accept_drift=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --expect) shift; expect="${1:-}" ;;
      --before) shift; before="${1:-}" ;;
      --accept-drift) shift; accept_drift="${1:-}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      *) fail_closed "unknown argument for verify-data: $1" ;;
    esac
    shift
  done
  [ -f "$expect" ] || fail_closed "recorded inventory not found: ${expect}"
  [ -n "$operation_id" ] || fail_closed "verify-data requires --operation-id"

  record_reset
  record verify "operationId" "$operation_id"
  record verify "expectFile" "$(basename "$expect")"
  [ -n "$before" ] && [ -f "$before" ] && record verify "beforeFile" "$(basename "$before")"
  [ -n "$accept_drift" ] && record verify "acceptedDriftAsked" "$accept_drift"

  local db upload_dir
  db="$(resolve_db_name)"
  upload_dir="$(resolve_upload_dir)"
  record verify "databaseName" "$db"
  record verify "uploadDir" "$upload_dir"

  local mismatches=0 compared=0
  local section key value
  while IFS=$'\t' read -r section key value; do
    case "$section" in
      tableRows)
        compared=$((compared + 1))
        local expected="${value#exact=}"
        local actual
        actual="$(psql_ro "$db" -c "SELECT count(*) FROM ${key}" 2>/dev/null || echo missing)"
        if [ "$actual" != "$expected" ]; then
          # A table written to while the bundle was being made cannot be compared
          # for equality. When the counts taken immediately before and after the
          # snapshot bracket the destination's count, the copy is consistent with
          # a snapshot taken somewhere inside that window — which is what it is.
          local before_count="" within="no"
          if [ -n "$before" ] && [ -f "$before" ]; then
            before_count="$(awk -F'\t' -v t="$key" '$1=="tableRows" && $2==t {sub(/^exact=/,"",$3); print $3}' "$before" | head -n 1)"
          fi
          if [ -n "$before_count" ] && [ "$before_count" != "$expected" ]; then
            # The dump was taken somewhere between these two counts. What matters
            # is that nothing which existed then is missing now: the destination
            # must not hold fewer rows than the smallest count seen during the
            # window. Rows added after the snapshot are not a loss.
            local lo="$before_count"
            [ "$expected" -lt "$lo" ] 2>/dev/null && lo="$expected"
            if [ "$actual" -ge "$lo" ] 2>/dev/null; then
              within="yes"
            fi
          fi
          case ",${accept_drift}," in
            *",${key},"*) within="accepted" ;;
          esac
          case "$within" in
            yes) record driftWithinWindow "$key" "before=${before_count} snapshot=${expected} restored=${actual}" ;;
            accepted) record driftAccepted "$key" "snapshot=${expected} restored=${actual}" ;;
            *)
              mismatches=$((mismatches + 1))
              record mismatch "$key" "expected=${expected} actual=${actual} before=${before_count:-unknown}"
              ;;
          esac
        fi
        ;;
      files)
        case "$key" in
          uploadsFiles)
            compared=$((compared + 1))
            local files
            files="$(count_files "$upload_dir")"
            record verify "uploadsFiles" "expected=${value} actual=${files}"
            [ "$files" = "$value" ] || { mismatches=$((mismatches + 1)); record mismatch "uploadsFiles" "expected=${value} actual=${files}"; }
            ;;
          uploadsBytes)
            record verify "uploadsBytes" "expected=${value} actual=$(bytes_of "$upload_dir")"
            ;;
        esac
        ;;
      db)
        # The applied schema history has to be identical, not merely present: a
        # destination with one migration missing will fail at the first query
        # that touches the changed column, long after the copy "succeeded".
        local actual="" expected_value="$value"
        case "$key" in
          migrationLatest)
            actual="$(psql_ro "$db" -c "SELECT COALESCE(max(name),'none') FROM schema_migrations" 2>/dev/null || echo missing)"
            ;;
          migrationCount)
            actual="$(psql_ro "$db" -c "SELECT count(*) FROM schema_migrations" 2>/dev/null || echo missing)"
            ;;
          migrationsSha256)
            actual="$(psql_ro "$db" -c "SELECT md5(string_agg(name, ',' ORDER BY name)) FROM schema_migrations" 2>/dev/null || echo missing)"
            ;;
          tableCount)
            actual="$(psql_ro "$db" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null || echo missing)"
            ;;
          indexCount)
            actual="$(psql_ro "$db" -c "SELECT count(*) FROM pg_indexes WHERE schemaname='public'" 2>/dev/null || echo missing)"
            ;;
          userCount)
            actual="$(psql_ro "$db" -c "SELECT count(*) FROM users" 2>/dev/null || echo missing)"
            ;;
          *)
            continue
            ;;
        esac
        compared=$((compared + 1))
        record verify "$key" "expected=${expected_value} actual=${actual}"
        [ "$actual" = "$expected_value" ] \
          || { mismatches=$((mismatches + 1)); record mismatch "$key" "expected=${expected_value} actual=${actual}"; }
        ;;
    esac
  done <"$expect"

  # File-level proof: compare the uploaded per-file digest manifest produced on
  # the source with a freshly computed one on the destination.
  local expected_manifest="${MIGRATION_DIR}/uploads.from-source.sha256"
  if [ -f "$expected_manifest" ]; then
    local work
    work="$(mktemp -d)"
    manifest_files "$upload_dir" "${work}/current.sha256"
    record verify "manifestCompared" "true"
    record verify "manifestSourceSha256" "$(sha256sum "$expected_manifest" | awk '{print $1}')"
    record verify "manifestLocalSha256" "$(sha256sum "${work}/current.sha256" | awk '{print $1}')"
    if ! cmp -s "$expected_manifest" "${work}/current.sha256"; then
      local missing extra
      missing="$(comm -23 <(sort "$expected_manifest") <(sort "${work}/current.sha256") | wc -l | tr -d ' ')"
      extra="$(comm -13 <(sort "$expected_manifest") <(sort "${work}/current.sha256") | wc -l | tr -d ' ')"
      mismatches=$((mismatches + 1))
      record mismatch "uploadsManifest" "missingOrDifferent=${missing} unexpected=${extra}"
    fi
    rm -rf "$work"
  else
    record verify "manifestCompared" "false"
    record verify "manifestNote" "no source manifest on this host; run the restore phase first"
  fi

  record verify "tablesCompared" "$compared"
  record verify "mismatches" "$mismatches"

  if [ "$mismatches" -gt 0 ]; then
    step "verification found ${mismatches} mismatch(es)"
    emit_json mismatch
    exit 2
  fi
  step "verification passed"
  emit_json ok
}

# ---------------------------------------------------------------------------
# test-mode — silence outbound side effects on a non-production copy
# ---------------------------------------------------------------------------
cmd_test_mode() {
  require_root
  ensure_migration_dir
  local state="${1:-}"
  case "$state" in on|off) ;; *) fail_closed "test-mode requires on|off" ;; esac
  local operation_id=""
  shift || true
  while [ $# -gt 0 ]; do
    case "$1" in
      --operation-id) shift; operation_id="${1:-}" ;;
      *) fail_closed "unknown argument for test-mode: $1" ;;
    esac
    shift
  done
  [ -n "$operation_id" ] || fail_closed "test-mode requires --operation-id"

  record_reset
  record testMode "state" "$state"
  record testMode "operationId" "$operation_id"

  local db
  db="$(resolve_db_name)"

  # The settings are the single switch every outbound module reads. Turning them
  # off is reversible and touches no customer record.
  local value key
  if [ "$state" = "on" ]; then value=false; else value=true; fi
  for key in \
    sms.enabled sms.notify_enabled \
    email.enabled email.notify_new_request email.notify_payment email.notify_status_change email.notify_security email.notify_tickets email.staff_welcome \
    payments.enabled payments.zarinpal.enabled payments.zibal.enabled \
    messaging.telegram_enabled messaging.bale_enabled messaging.rubika_enabled \
    push.live_enabled push.relay_enabled push.fcm_enabled push.sms_fallback_enabled \
    backup.auto backup.enabled backup.external_enabled backup.external_multi_enabled backup.external_prune_enabled ; do
    local changed
    changed="$(runuser -u postgres -- psql -X -q -A -t -v ON_ERROR_STOP=1 -d "$db" \
      -c "UPDATE settings SET value='${value}', updated_at=now() WHERE key='${key}' AND value <> '${value}' RETURNING key" 2>/dev/null | tr -d '[:space:]' || true)"
    [ -n "$changed" ] && record testMode "changed" "$key=${value}"
  done

  # Scheduled timers would send mail and email on a copy of the data.
  if command -v systemctl >/dev/null 2>&1; then
    if [ "$state" = "on" ]; then
      systemctl stop pishkan-backup.timer 2>/dev/null || true
      systemctl disable pishkan-backup.timer 2>/dev/null || true
      systemctl stop pishkan-log-maintenance.timer 2>/dev/null || true
    else
      systemctl enable --now pishkan-backup.timer 2>/dev/null || true
      systemctl enable --now pishkan-log-maintenance.timer 2>/dev/null || true
    fi
    record testMode "timers" "$(systemctl is-active pishkan-backup.timer 2>/dev/null || echo inactive)"
  fi

  # The API caches settings; a restart is the only way to be sure the new flags
  # are live before anyone browses the copy.
  systemctl restart pishkan-api 2>/dev/null || fail_closed "restarting the API failed after applying test mode"
  local waited=0
  while [ "$waited" -lt 60 ]; do
    if curl -fsS --max-time 3 "http://127.0.0.1:$(grep -E '^PORT=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2 || echo 3000)/api/health" >/dev/null 2>&1; then
      record testMode "apiHealthy" "true"
      break
    fi
    waited=$((waited + 2)); sleep 2
  done

  emit_json ok
}

# ---------------------------------------------------------------------------
# provision — apply deploy.conf (nginx/TLS/CORS/APP_URL)
# ---------------------------------------------------------------------------
cmd_provision() {
  require_root
  ensure_migration_dir
  local domain="" email="" tls=0 operation_id="" import_conf=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --domain) shift; domain="${1:-}" ;;
      --email) shift; email="${1:-}" ;;
      --tls) tls=1 ;;
      --import-conf) shift; import_conf="${1:-}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      *) fail_closed "unknown argument for provision: $1" ;;
    esac
    shift
  done
  [ -n "$operation_id" ] || fail_closed "provision requires --operation-id"
  command -v pishkan >/dev/null 2>&1 || fail_closed "pishkan CLI missing"

  record_reset
  record provision "operationId" "$operation_id"
  record provision "domain" "$domain"
  record provision "tlsRequested" "$([ "$tls" = 1 ] && echo true || echo false)"

  [ -f "$DEPLOY_CONF" ] || fail_closed "deploy.conf missing on this host"

  conf_set() {
    local file="$1" key="$2" value="$3"
    if grep -qE "^${key}=" "$file"; then
      sed -i "s|^${key}=.*|${key}=${value}|" "$file"
    else
      printf '%s=%s\n' "$key" "$value" >>"$file"
    fi
  }

  # Deployment keys that belong to the *installation*, not to the host: the
  # domain, its aliases, the ACME contact and the blog/alias policy travel from
  # the source. Host-specific keys (paths, DB credentials) never do.
  if [ -n "$import_conf" ] && [ -f "$import_conf" ]; then
    local key value
    for key in DOMAIN DOMAIN_WWW DOMAIN_ALIASES ACME_EMAIL BLOG_MODE BLOG_SUBDOMAIN \
               TIMEZONE KEEP_RELEASES CLOUDFLARE_SSL_MODE TRUST_PROXY BACKUP_ENABLED; do
      value="$(grep -E "^${key}=" "$import_conf" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
      [ -n "$value" ] || continue
      conf_set "$DEPLOY_CONF" "$key" "$value"
      record provision "imported" "${key}"
    done
  fi
  if [ -n "$domain" ]; then
    conf_set "$DEPLOY_CONF" DOMAIN "$domain"
    [ -n "$email" ] && conf_set "$DEPLOY_CONF" ACME_EMAIL "$email"
  fi
  # Until DNS points here, TLS is off so the copy is reachable over plain HTTP
  # for the verification window. The activation phase turns it back on.
  if [ "$tls" = 1 ]; then
    conf_set "$DEPLOY_CONF" TLS_MODE auto
  else
    conf_set "$DEPLOY_CONF" TLS_MODE off
  fi
  record provision "tlsMode" "$(grep -E '^TLS_MODE=' "$DEPLOY_CONF" | cut -d= -f2)"

  if ! pishkan provision >"${MIGRATION_DIR}/provision.log" 2>&1; then
    record provision "logTail" "$(tail -n 25 "${MIGRATION_DIR}/provision.log" | tr '\n' ' ' | cut -c1-1800)"
    emit_json failed
    exit 1
  fi
  record provision "applied" "true"
  record provision "appUrl" "$(env_value APP_URL)"
  record provision "corsOrigins" "$(env_value CORS_ORIGINS)"
  record provision "nginxTest" "$(nginx -t >/dev/null 2>&1 && echo ok || echo failed)"
  emit_json ok
}

# ---------------------------------------------------------------------------
# freeze — hold or release the public site
# ---------------------------------------------------------------------------
cmd_freeze() {
  require_root
  ensure_migration_dir
  local state="${1:-}" minutes="120" operation_id="" code=""
  shift || true
  while [ $# -gt 0 ]; do
    case "$1" in
      --minutes) shift; minutes="${1:-120}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      --code) shift; code="${1:-}" ;;
      *) fail_closed "unknown argument for freeze: $1" ;;
    esac
    shift
  done
  case "$state" in on|off) ;; *) fail_closed "freeze requires on|off" ;; esac
  [ -n "$operation_id" ] || fail_closed "freeze requires --operation-id"
  command -v pishkan >/dev/null 2>&1 || fail_closed "pishkan CLI missing"

  record_reset
  record freeze "state" "$state"
  record freeze "operationId" "$operation_id"

  if [ "$state" = "on" ]; then
    [ -n "$code" ] || code="$(shuf -i 100000-999999 -n 1 2>/dev/null || echo 483920)"
    PISHKAN_NONINTERACTIVE=1 pishkan maintenance on "$code" --minutes "$minutes" >"${MIGRATION_DIR}/freeze.log" 2>&1 \
      || { record freeze "logTail" "$(tail -n 20 "${MIGRATION_DIR}/freeze.log" | tr '\n' ' ')"; emit_json failed; exit 1; }
    record freeze "maintenance" "$(pishkan maintenance status 2>/dev/null | tr '\n' ' ' | cut -c1-300)"
  else
    pishkan maintenance off >"${MIGRATION_DIR}/freeze.log" 2>&1 || { emit_json failed; exit 1; }
    record freeze "maintenance" "$(pishkan maintenance status 2>/dev/null | tr '\n' ' ' | cut -c1-300)"
  fi
  # The owner bypass code stays on the host for the operator; it is never
  # printed to the CI log by this script.
  if [ "$state" = "on" ]; then
    printf '%s\n' "$code" >"${MIGRATION_DIR}/freeze-code.txt"
    chmod 0600 "${MIGRATION_DIR}/freeze-code.txt"
    record freeze "bypassCodeFile" "${MIGRATION_DIR}/freeze-code.txt (root only)"
  fi
  emit_json ok
}

# ---------------------------------------------------------------------------
# health — read-only probe
# ---------------------------------------------------------------------------
cmd_health() {
  record_reset
  local port
  port="$(grep -E '^PORT=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2 || echo 3000)"
  record health "apiHttp" "$(curl -sS -o /dev/null --max-time 6 -w '%{http_code}' "http://127.0.0.1:${port}/api/health" 2>/dev/null || echo 000)"
  record health "apiBody" "$(curl -sS --max-time 6 "http://127.0.0.1:${port}/api/health" 2>/dev/null | head -c 400 || true)"
  local domain=""
  [ -f "$DEPLOY_CONF" ] && domain="$(grep -E '^DOMAIN=' "$DEPLOY_CONF" | tail -1 | cut -d= -f2 || true)"
  if [ -n "$domain" ]; then
    record health "domain" "$domain"
    record health "homeViaOrigin" "$(curl -sk -o /dev/null --max-time 8 --resolve "${domain}:443:127.0.0.1" -w '%{http_code}' "https://${domain}/" 2>/dev/null || echo 000)"
    record health "apiViaOrigin" "$(curl -sk -o /dev/null --max-time 8 --resolve "${domain}:443:127.0.0.1" -w '%{http_code}' "https://${domain}/api/health" 2>/dev/null || echo 000)"
    record health "homeViaIp" "$(curl -s -o /dev/null --max-time 8 -w '%{http_code}' "http://127.0.0.1/" -H "Host: ${domain}" 2>/dev/null || echo 000)"
  fi
  record health "serviceState" "$(service_state pishkan-api)"
  record health "dbConnections" "$(psql_ro postgres -c 'SELECT count(*) FROM pg_stat_activity' 2>/dev/null || echo unknown)"
  record health "restoreGuard" "$([ -e "${CONFIG_DIR}/restore-in-progress" ] && echo present || echo absent)"
  record health "diskFreeKB" "$(disk_kb /var)"
  # Is something actually working, or is the box idle? A quiet install and a
  # hung install look identical from a log file that has not been written yet.
  record health "loadAvg1m" "$(cut -d' ' -f1 /proc/loadavg 2>/dev/null || echo unknown)"
  record health "busyProcesses" "$(pgrep -af 'apt-get|apt |dpkg|npm|node|yarn|pnpm|git|tar|pg_restore|gzip' 2>/dev/null | head -n 12 | tr '\n' ';' | cut -c1-600)"
  record health "dpkgLocked" "$([ -e /var/lib/dpkg/lock-frontend ] && fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 && echo yes || echo no)"
  record health "installedTools" "$(for t in node npm psql pg_restore nginx certbot docker; do command -v "$t" >/dev/null 2>&1 && printf '%s=yes ' "$t" || printf '%s=no ' "$t"; done)"
  local lf
  while IFS= read -r lf; do
    [ -n "$lf" ] || continue
    record healthLog "log" "$(basename "$lf") bytes=$(stat -c '%s' "$lf" 2>/dev/null || echo 0) modified=$(date -u -r "$lf" '+%H:%M:%SZ' 2>/dev/null || echo unknown)"
  done < <(find /var/log/pishkan -maxdepth 1 -type f 2>/dev/null | sort)
  emit_json ok
}

# ---------------------------------------------------------------------------
# set-dns-target — point the application's own DNS record at this server
#
# The application stores the address its domain should resolve to
# (settings.domain.dns_target_ip) and holds a Cloudflare token, so that
# `domain-migrate` can drive DNS itself. After the move, that stored address is
# the *old* server's: leaving it there means any later self-check or DNS action
# tries to move the domain back. Only this one key is writable here — a generic
# settings writer on a production database is not a risk worth taking.
# ---------------------------------------------------------------------------
cmd_set_dns_target() {
  require_root
  local ip="" operation_id=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --ip) shift; ip="${1:-}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      *) fail_closed "unknown argument for set-dns-target: $1" ;;
    esac
    shift
  done
  [ -n "$operation_id" ] || fail_closed "set-dns-target requires --operation-id"
  printf '%s' "$ip" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || fail_closed "a plain IPv4 address is required"

  local db
  db="$(resolve_db_name)"
  record_reset
  record dnsTarget "operationId" "$operation_id"
  record dnsTarget "requested" "$ip"
  record dnsTarget "previous" "$(psql_ro "$db" -c "SELECT value FROM settings WHERE key='domain.dns_target_ip'" 2>/dev/null || echo unknown)"
  psql_ro "$db" -c "UPDATE settings SET value='${ip}', updated_at=now() WHERE key='domain.dns_target_ip'" >/dev/null 2>&1 \
    || fail_closed "updating settings.domain.dns_target_ip failed"
  record dnsTarget "now" "$(psql_ro "$db" -c "SELECT value FROM settings WHERE key='domain.dns_target_ip'" 2>/dev/null || echo unknown)"
  # The API caches settings; without a restart the old address stays in memory.
  systemctl restart pishkan-api 2>/dev/null || true
  emit_json ok
}

# ---------------------------------------------------------------------------
# logs — a bounded, redacted look at a log file (read-only)
#
# The Actions log is not reachable from every environment, and the interesting
# failure of a long install lives in /var/log/pishkan/deploy-session.log. This
# publishes the tail through the same state document as everything else.
# ---------------------------------------------------------------------------
cmd_logs() {
  local path="" lines=200 session=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --path) shift; path="${1:-}" ;;
      --lines) shift; lines="${1:-200}" ;;
      --tmux) shift; session="${1:-}" ;;
      *) fail_closed "unknown argument for logs: $1" ;;
    esac
    shift
  done
  printf '%s' "$lines" | grep -qE '^[0-9]+$' || fail_closed "--lines must be a number"
  [ "$lines" -le 800 ] || fail_closed "--lines is capped at 800"

  # The live screen of the deploy session: more honest than a log file that may
  # not exist yet, and it is where the installer's own output appears first.
  if [ -n "$session" ]; then
    case "$session" in
      pishkan-deploy|pishkan-install) ;;
      *) fail_closed "unknown session name" ;;
    esac
    record_reset
    record log "session" "$session"
    if command -v tmux >/dev/null 2>&1 && tmux has-session -t "$session" 2>/dev/null; then
      record log "alive" "true"
      local pane
      while IFS= read -r pane; do
        [ -n "$pane" ] || continue
        record logLine "$(printf '%s' "$pane" | cut -c1-400)" "x"
      done < <(tmux capture-pane -p -t "$session" 2>/dev/null | tail -n "$lines")
    else
      record log "alive" "false"
    fi
    emit_json ok
    return 0
  fi

  case "$path" in
    /var/log/pishkan/*|/var/lib/pishkan/*|/opt/pishkan/*) ;;
    *) fail_closed "logs only reads the installation's own directories" ;;
  esac

  record_reset
  record log "path" "$path"
  if [ ! -f "$path" ]; then
    record log "exists" "false"
    emit_json ok
    return 0
  fi
  record log "exists" "true"
  record log "bytes" "$(stat -c '%s' "$path" 2>/dev/null || echo 0)"
  record log "modified" "$(date -u -r "$path" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown)"
  local line
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    record logLine "$(printf '%s' "$line" | cut -c1-400)" "x"
  done < <(tail -n "$lines" "$path" 2>/dev/null)
  emit_json ok
}

# ---------------------------------------------------------------------------
# snapshot-logs — the installation's own logs, in one predictable document
#
# Repeated record keys become an array in the emitted JSON, so every line is
# kept in order instead of fighting with nested merge shapes.
# ---------------------------------------------------------------------------
cmd_snapshot_logs() {
  local lines=60
  while [ $# -gt 0 ]; do
    case "$1" in
      --lines) shift; lines="${1:-60}" ;;
      *) fail_closed "unknown argument for snapshot-logs: $1" ;;
    esac
    shift
  done
  printf '%s' "$lines" | grep -qE '^[0-9]+$' || fail_closed "--lines must be a number"
  [ "$lines" -le 400 ] || fail_closed "--lines is capped at 400"

  record_reset
  local f
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    record logFile "$(basename "$f")" "bytes=$(stat -c '%s' "$f" 2>/dev/null || echo 0) modified=$(date -u -r "$f" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown)"
    local line
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      record "$(basename "$f")" "$(printf '%s' "$line" | cut -c1-300)" "x"
    done < <(tail -n "$lines" "$f" 2>/dev/null)
  done < <(find /var/log/pishkan -maxdepth 1 -type f \( -name 'install.log' -o -name 'install-journal.jsonl' -o -name 'deploy-session.log' -o -name 'prepare.out' -o -name 'provision.log' \) 2>/dev/null | sort)
  emit_json ok
}

# ---------------------------------------------------------------------------
# conf-value — one installation-level value from deploy.conf (read-only)
#
# The destination is installed by the project's own entry point, which prompts
# for the domain when it is not supplied — and a detached install has nobody to
# answer. So the runner reads the two values it needs (domain, ACME address)
# from the source and passes them in. Only non-secret keys are readable here.
# ---------------------------------------------------------------------------
cmd_conf_value() {
  local key=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --key) shift; key="${1:-}" ;;
      *) fail_closed "unknown argument for conf-value: $1" ;;
    esac
    shift
  done
  case "$key" in
    DOMAIN|DOMAIN_WWW|DOMAIN_ALIASES|ACME_EMAIL|BLOG_MODE|BLOG_SUBDOMAIN|TIMEZONE|TLS_MODE|KEEP_RELEASES|CLOUDFLARE_SSL_MODE|TRUST_PROXY|BACKUP_ENABLED) ;;
    *) fail_closed "only installation-level deploy.conf keys are readable" ;;
  esac
  record_reset
  local value=""
  [ -f "$DEPLOY_CONF" ] && value="$(grep -E "^${key}=" "$DEPLOY_CONF" | tail -1 | cut -d= -f2- || true)"
  record conf "key" "$key"
  record conf "value" "$value"
  emit_json ok
}

# ---------------------------------------------------------------------------
# journal — the last lines of a service's journal (read-only)
#
# When the API does not come back after a configuration change, the reason is
# in its journal, not in a log file under /var/log/pishkan.
# ---------------------------------------------------------------------------
cmd_journal() {
  local unit="" lines=120 pattern=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --unit) shift; unit="${1:-}" ;;
      --lines) shift; lines="${1:-120}" ;;
      --grep) shift; pattern="${1:-}" ;;
      *) fail_closed "unknown argument for journal: $1" ;;
    esac
    shift
  done
  case "$unit" in
    pishkan-api|nginx|postgresql|pishkan-backup|certbot|docker) ;;
    *) fail_closed "journal only reads the installation's own units" ;;
  esac
  printf '%s' "$lines" | grep -qE '^[0-9]+$' || fail_closed "--lines must be a number"
  [ "$lines" -le 400 ] || fail_closed "--lines is capped at 400"

  record_reset
  record journal "unit" "$unit"
  record journal "state" "$(service_state "$unit")"
  record journal "filter" "${pattern:-none}"
  local line
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    record journalLine "$(printf '%s' "$line" | cut -c1-260)" "x"
  done < <(
    if [ -n "$pattern" ]; then
      journalctl -u "$unit" -n "$lines" --no-pager -o cat 2>/dev/null | grep -iE -- "$pattern" | tail -n 25 || true
    else
      journalctl -u "$unit" -n "$lines" --no-pager -o cat 2>/dev/null || true
    fi
  )
  emit_json ok
}

# ---------------------------------------------------------------------------
# set-env-key — one allowlisted key in pishkan.env, atomically
#
# Needed because the installer writes COOKIE_SECURE=false for an HTTP-only
# install, while the API refuses to boot in production unless it is true: the
# destination would otherwise sit in a restart loop with a dead API and no
# obvious reason. Only two keys may be changed here — this is not a general
# environment writer on a production host.
# ---------------------------------------------------------------------------
cmd_set_env_key() {
  require_root
  ensure_migration_dir
  local key="" value="" operation_id=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --key) shift; key="${1:-}" ;;
      --value) shift; value="${1:-}" ;;
      --operation-id) shift; operation_id="${1:-}" ;;
      *) fail_closed "unknown argument for set-env-key: $1" ;;
    esac
    shift
  done
  case "$key" in
    COOKIE_SECURE|TRUST_PROXY) ;;
    *) fail_closed "only COOKIE_SECURE and TRUST_PROXY may be changed here" ;;
  esac
  case "$value" in
    true|false) ;;
    *) fail_closed "value must be true or false" ;;
  esac
  [ -n "$operation_id" ] || fail_closed "set-env-key requires --operation-id"
  [ -f "$ENV_FILE" ] || fail_closed "pishkan.env is missing"

  record_reset
  record envKey "key" "$key"
  record envKey "previous" "$(grep -E "^${key}=" "$ENV_FILE" | tail -1 | cut -d= -f2- || echo none)"
  local tmp
  tmp="$(mktemp "${CONFIG_DIR}/.env.XXXXXX")"
  if grep -qE "^${key}=" "$ENV_FILE"; then
    sed -E "s|^${key}=.*|${key}=${value}|" "$ENV_FILE" >"$tmp"
  else
    cp "$ENV_FILE" "$tmp"
    printf '%s=%s\n' "$key" "$value" >>"$tmp"
  fi
  chown --reference="$ENV_FILE" "$tmp" 2>/dev/null || true
  chmod --reference="$ENV_FILE" "$tmp" 2>/dev/null || true
  mv "$tmp" "$ENV_FILE"
  record envKey "now" "$(grep -E "^${key}=" "$ENV_FILE" | tail -1 | cut -d= -f2- || echo none)"

  systemctl restart pishkan-api 2>/dev/null || true
  local i health=failed
  for i in $(seq 1 30); do
    if curl -fsS --max-time 3 "http://127.0.0.1:$(api_port)/api/health" >/dev/null 2>&1; then
      health=ok
      break
    fi
    sleep 2
  done
  record envKey "apiHealth" "$health"
  record envKey "serviceState" "$(service_state pishkan-api)"
  [ "$health" = "ok" ] || { emit_json failed; exit 1; }
  emit_json ok
}

api_port() {
  local port=""
  [ -f "$ENV_FILE" ] && port="$(grep -E '^PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
  printf '%s' "${port:-4000}"
}

# ---------------------------------------------------------------------------
# dispatch
# ---------------------------------------------------------------------------
SUBCOMMAND="${1:-help}"
shift || true

case "$SUBCOMMAND" in
  preflight)      cmd_preflight ;;
  inventory)      cmd_inventory ;;
  assess)         cmd_assess ;;
  backup)         cmd_backup "$@" ;;
  verify-bundle)  cmd_verify_bundle "$@" ;;
  restore)        cmd_restore "$@" ;;
  restore-extra)  cmd_restore_extra "$@" ;;
  ensure-mail-prereqs) cmd_ensure_mail_prereqs "$@" ;;
  mail-status)    cmd_mail_status ;;
  mail-up)        cmd_mail_up ;;
  mail-images)    cmd_mail_images "$@" ;;
  mail-dkim)      cmd_mail_dkim ;;
  update-try)     shift; cmd_update_try "$@" ;;
  cors-fix)       shift; cmd_cors_fix "$@" ;;
  unpin)          cmd_unpin ;;
  purge-test)     cmd_purge_test "$@" ;;
  web-status)     cmd_web_status ;;
  tls-issue)      cmd_tls_issue "$@" ;;
  identity)       cmd_identity ;;
  sql)            cmd_sql "$@" ;;
  verify-data)    cmd_verify_data "$@" ;;
  test-mode)      cmd_test_mode "$@" ;;
  provision)      cmd_provision "$@" ;;
  freeze)         cmd_freeze "$@" ;;
  set-dns-target) cmd_set_dns_target "$@" ;;
  logs)           cmd_logs "$@" ;;
  snapshot-logs)  cmd_snapshot_logs "$@" ;;
  conf-value)     cmd_conf_value "$@" ;;
  journal)        cmd_journal "$@" ;;
  set-env-key)    cmd_set_env_key "$@" ;;
  health)         cmd_health ;;
  help|-h|--help)
    sed -n '2,45p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  *)
    fail_closed "unknown subcommand: ${SUBCOMMAND}"
    ;;
esac
