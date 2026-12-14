#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Shared helpers for the Pishkan installer and lifecycle CLI.
# Sourced by scripts/install.sh and scripts/pishkan — it is not executed
# directly.
# ---------------------------------------------------------------------------

set -o pipefail

REPO_OWNER="${REPO_OWNER:-khajavy8056}"
REPO_NAME="${REPO_NAME:-Pishkan}"
REPO_URL="${REPO_URL:-https://github.com/${REPO_OWNER}/${REPO_NAME}.git}"
REPO_BRANCH="${REPO_BRANCH:-main}"
PISHKAN_COMMIT="${PISHKAN_COMMIT:-}"

APP_USER="${APP_USER:-pishkan}"
APP_GROUP="${APP_GROUP:-pishkan}"
APP_ROOT="${APP_ROOT:-/opt/pishkan}"
RELEASES_DIR="${APP_ROOT}/releases"
CURRENT_LINK="${APP_ROOT}/current"

CONFIG_DIR="${CONFIG_DIR:-/etc/pishkan}"
ENV_FILE="${ENV_FILE:-${CONFIG_DIR}/pishkan.env}"
STATE_DIR="${STATE_DIR:-/var/lib/pishkan}"
# Remember an explicit CLI override before applying the installation default.
# Backup/restore must not silently target a different tree than the API.
PISHKAN_EXPLICIT_UPLOAD_DIR="${UPLOAD_DIR:-}"
UPLOAD_DIR="${UPLOAD_DIR:-${STATE_DIR}/uploads}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/pishkan}"
LOG_DIR="${LOG_DIR:-/var/log/pishkan}"

# APP_NAME names the nginx vhost files (pishkan.conf / pishkan-tls.conf) and the
# shared-directives file (pishkan-shared.conf). It was
# referenced by install.sh and `pishkan provision` but never defined, so under
# `set -u` the installer crashed at the nginx step on a real server. Define it
# here, next to the other identity constants, with the conventional value.
APP_NAME="${APP_NAME:-pishkan}"
SERVICE_NAME="${SERVICE_NAME:-pishkan-api}"
DB_NAME="${DB_NAME:-pishkan}"
DB_USER="${DB_USER:-pishkan}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"

C_RESET='\033[0m'
C_BOLD='\033[1m'
C_RED='\033[0;31m'
C_GREEN='\033[0;32m'
C_YELLOW='\033[0;33m'
C_BLUE='\033[0;34m'

log()   { printf '%b\n' "${C_BLUE}•${C_RESET} $*"; }
ok()    { printf '%b\n' "${C_GREEN}✔${C_RESET} $*"; }
warn()  { printf '%b\n' "${C_YELLOW}!${C_RESET} $*" >&2; }
err()   { printf '%b\n' "${C_RED}✖${C_RESET} $*" >&2; }

die() {
  err "$*"
  exit 1
}

heading() {
  printf '\n%b\n' "${C_BOLD}$*${C_RESET}"
}

require_root() {
  [ "$(id -u)" -eq 0 ] || die "This command must run as root: sudo bash $0"
}

require_commands() {
  local missing=()
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || missing+=("$cmd")
  done
  if [ ${#missing[@]} -gt 0 ]; then
    die "Missing required tools: ${missing[*]}"
  fi
}

# The CLI backup directory stays root-owned; the unprivileged API gets its own
# private child. Never follow a symlink or recursively alter existing backups.
ensure_api_backup_dir() {
  local parent="$1" owner="$2" group="$3" child="${1%/}/app"
  [ -d "$parent" ] && [ ! -L "$parent" ] || { err 'Backup root is missing or is a symlink.'; return 1; }
  [ ! -L "$child" ] || { err 'API backup directory must not be a symlink.'; return 1; }
  if [ -e "$child" ] && [ ! -d "$child" ]; then err 'API backup path is not a directory.'; return 1; fi
  # An existing directory may belong to another application. Do not hand its
  # contents to the API by silently changing its owner.
  if [ -d "$child" ] && [ "$(stat -c %u "$child")" != "$(id -u "$owner")" ]; then
    err 'Existing API backup directory has a different owner; inspect it manually.'; return 1
  fi
  install -d -o "$owner" -g "$group" -m 0700 "$child"
}

is_full_commit() { [[ "${1:-}" =~ ^[0-9a-fA-F]{40}$ ]]; }

clone_verified_commit() {
  local commit="$1" destination="$2" actual
  is_full_commit "$commit" || die 'PISHKAN_COMMIT must be a full 40-character Git SHA to install a pinned version.'
  mkdir -p "$destination"
  git -C "$destination" init -q
  git -C "$destination" remote add origin "$REPO_URL"
  git -C "$destination" fetch --quiet --depth 1 origin "$commit" \
    || { rm -rf "$destination"; die "Failed to fetch commit ${commit}; check the SHA and repository access."; }
  git -C "$destination" checkout --quiet --detach FETCH_HEAD \
    || { rm -rf "$destination"; die 'Could not check out the pinned commit.'; }
  actual="$(git -C "$destination" rev-parse HEAD)"
  [ "${actual,,}" = "${commit,,}" ] || { rm -rf "$destination"; die 'The fetched SHA does not match the pinned version.'; }
  printf '%s\n' "$actual"
}

is_installed() {
  [ -L "$CURRENT_LINK" ] && [ -f "$CURRENT_LINK/apps/api/package.json" ]
}

service_active() {
  systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null
}

api_port() {
  # PORT from the environment file, default 3000.
  local port
  port="$(grep -E '^PORT=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"' | tr -d "'")"
  echo "${port:-3000}"
}

health_url() {
  local host port
  host="${HEALTH_HOST:-127.0.0.1}"
  port="$(api_port)"
  echo "http://${host}:${port}/api/health"
}

wait_for_health() {
  local timeout="${1:-60}"
  local url
  url="$(health_url)"
  local i=0
  while [ "$i" -lt "$timeout" ]; do
    if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  return 1
}

random_hex() {
  local bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    head -c "$bytes" /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

# Generate a password that is safe inside .env values and SQL literals.
random_password() {
  local raw
  raw="$(random_hex 18)"
  printf '%s' "${raw:0:24}"
}

read_env_value() {
  local key="$1"
  [ -f "$ENV_FILE" ] || return 0
  grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true
}

# A persisted pin is the source of truth for an installed server. Also honor a
# process-level pin for explicit CLI invocations and installs that have not yet
# persisted their environment, but never let it override a configured pin.
pishkan_commit_pin() {
  local persisted
  persisted="$(read_env_value PISHKAN_COMMIT)"
  if [ -n "$persisted" ]; then
    printf '%s' "$persisted"
  else
    printf '%s' "${PISHKAN_COMMIT:-}"
  fi
}

# Resolve the API's configured file tree for both backup and restore. Refuse
# ambiguous environment syntax or a conflicting CLI override rather than back
# up an unrelated empty default directory or restore over the wrong tree.
select_backup_upload_dir() {
  local configured
  configured="$(python3 - "$ENV_FILE" <<'PYUPLOAD'
import os, re, sys
file = sys.argv[1]
if not os.path.exists(file):
    sys.exit(0)
try:
    lines = open(file, encoding='utf-8').read().splitlines()
except (OSError, UnicodeError):
    sys.exit(1)
entries = [line for line in lines if re.match(r'^\s*(?:export\s+)?UPLOAD_DIR\s*=', line)]
if not entries:
    sys.exit(0)
if len(entries) != 1 or not entries[0].startswith('UPLOAD_DIR='):
    sys.exit(1)
value = entries[0][len('UPLOAD_DIR='):].strip()
if len(value) >= 2 and value[0] in "\"'" and value[-1] == value[0]:
    value = value[1:-1]
if not value or not os.path.isabs(value) or any(c in value for c in "\\\"'\n\r\0") or '#' in value:
    sys.exit(1)
print(os.path.normpath(value), end='')
PYUPLOAD
  )" || { err 'UPLOAD_DIR configuration is invalid or ambiguous; backup/restore cancelled.'; return 1; }
  if [ -n "$configured" ]; then
    if [ -n "$PISHKAN_EXPLICIT_UPLOAD_DIR" ] && [ "$PISHKAN_EXPLICIT_UPLOAD_DIR" != "$configured" ]; then
      err 'UPLOAD_DIR override differs from the API configuration; backup/restore cancelled.'
      return 1
    fi
    UPLOAD_DIR="$configured"
  fi
  case "$UPLOAD_DIR" in /*) ;; *) err 'UPLOAD_DIR must be absolute; backup/restore cancelled.'; return 1 ;; esac
  UPLOAD_DIR="$(python3 -c 'import os,sys; print(os.path.normpath(sys.argv[1]), end="")' "$UPLOAD_DIR")" || return 1
  [ "$UPLOAD_DIR" != / ] || { err 'UPLOAD_DIR must not be the filesystem root; backup/restore cancelled.'; return 1; }
}

# Run pg_dump/pg_restore against the database configured for this installation.
# Secrets are handed to libpq via environment, never in its command arguments.
# A URI we cannot safely interpret is an error, not a reason to target defaults.
pishkan_pg_tool() { pishkan_pg_tool_internal '' "$@"; }
# Internal staging target must be a freshly generated identifier, not a URI.
pishkan_pg_staging_tool() { pishkan_pg_tool_internal "$@"; }
pishkan_pg_tool_internal() (
  local override="$1" tool="$2" uri helper
  shift 2
  if [ -n "$override" ] && [[ ! "$override" =~ ^pishkan_restore_[a-f0-9]{24}$ ]]; then
    die 'Invalid PostgreSQL staging database identifier.'
  fi
  uri="$(read_env_value DATABASE_URL)"
  unset PGPASSWORD PGSSLPASSWORD
  if [ -n "$uri" ]; then
    helper="${SCRIPT_DIR}/lib/pg-connection.py"
    [ -f "$helper" ] || helper="${CURRENT_LINK}/scripts/lib/pg-connection.py"
    [ -f "$helper" ] || die 'PostgreSQL connection helper is missing.'
    local -a fields=()
    if [ -n "$override" ]; then
      mapfile -d '' -t fields < <(printf '%s' "$uri" | python3 "$helper" "$override")
    else
      mapfile -d '' -t fields < <(printf '%s' "$uri" | python3 "$helper")
    fi
    [ "${#fields[@]}" -eq 5 ] || die 'PostgreSQL connection configuration is invalid or unsupported; no default database was selected.'
    if [ "${fields[2]}" = 1 ]; then export PGPASSWORD="${fields[1]}"; fi
    if [ "${fields[4]}" = 1 ]; then export PGSSLPASSWORD="${fields[3]}"; fi
    "$tool" --no-password --dbname "${fields[0]}" "$@"
  else
    # Compatibility for installations predating DATABASE_URL. Avoid libpq's
    # special connection-string expansion for a purported database name.
    [[ "$DB_NAME" =~ ^[A-Za-z0-9_-]+$ ]] || die 'Legacy database name is invalid; configure DATABASE_URL instead.'
    if [ -n "$override" ] && [ "$override" = "$DB_NAME" ]; then die 'Staging database must differ from the live database.'; fi
    export PGPASSWORD="$(read_env_value DB_PASSWORD)"
    "$tool" --no-password --host "$DB_HOST" --port "$DB_PORT" --username "$DB_USER" --dbname "${override:-$DB_NAME}" "$@"
  fi
)

set_env_value() {
  local key="$1" value="$2"
  [ -f "$ENV_FILE" ] || return 0
  if grep -qE "^${key}=" "$ENV_FILE"; then
    # Use a temporary file so a failed write never truncates the real config.
    sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
  fi
}

current_release() {
  readlink -f "$CURRENT_LINK" 2>/dev/null || true
}

previous_release() {
  # Most recent release directory that is not the current one.
  local current
  current="$(basename "$(current_release)")"
  # Release names are generated identifiers, never user filenames.
  # shellcheck disable=SC2011
  ls -1dt "${RELEASES_DIR}"/*/ 2>/dev/null | xargs -r -n1 basename | grep -v "^${current}$" | head -1
}

db_url() {
  local password
  password="$(read_env_value DB_PASSWORD)"
  if [ -n "$password" ]; then
    printf 'postgres://%s:%s@%s:%s/%s' "$DB_USER" "$password" "$DB_HOST" "$DB_PORT" "$DB_NAME"
  else
    read_env_value DATABASE_URL
  fi
}

psql_admin() {
  runuser -u postgres -- psql -v ON_ERROR_STOP=1 -tAc "$1"
}

run_as_app() {
  ( cd "$1" && shift && runuser -u "$APP_USER" -- env HOME="$APP_ROOT" "$@" )
}

# Run a Node/tsx script inside a release with the production environment
# loaded. The environment file is sourced as root (it is 0640 root:app) and the
# resulting variables are passed to the unprivileged app user.
run_node_script() {
  local release="$1" workdir="$2"
  shift 2
  (
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
    cd "${release}/${workdir}" || exit 1
    runuser -u "$APP_USER" -- env HOME="$APP_ROOT" "$@"
  )
}

# Run one of apps/api/src/cli/*.ts scripts.
#
# Prefers the compiled entry point (dist/cli/<name>.js) because production
# installs may skip devDependencies; falls back to tsx when the build is absent
# (developer checkouts). Node's built-in SQLite needs its experimental flag on
# Node 22, so it is added only when the environment selects the sqlite driver.
run_cli_script() {
  local release="$1" name="$2"
  shift 2
  local compiled="${release}/apps/api/dist/cli/${name}.js"
  local -a node_flags=()
  if grep -qE '^[[:space:]]*DB_DRIVER=["'"'"']?sqlite' "$ENV_FILE" 2>/dev/null; then
    node_flags+=(--experimental-sqlite)
  fi
  if [ -f "$compiled" ]; then
    run_node_script "$release" apps/api node "${node_flags[@]}" "$compiled" "$@"
  else
    warn "Compiled build for ${name} not found; running with tsx."
    run_node_script "$release" apps/api npx --no-install tsx "${node_flags[@]}" "src/cli/${name}.ts" "$@"
  fi
}

confirm_phrase() {
  local phrase="$1" prompt="$2" answer
  printf '%s' "$prompt"
  read -r answer || true
  [ "$answer" = "$phrase" ]
}

# ---------------------------------------------------------------------------
# Install journal + sanitized report (installer v2)
#
# Every step appends one JSON line to install-journal.jsonl: name, status,
# timestamp, optional detail. The journal NEVER receives secrets — callers
# pass only non-sensitive detail strings. A human-readable Markdown report is
# rendered from the journal at the end (success or failure) so the operator
# gets one downloadable file describing exactly what happened.
# ---------------------------------------------------------------------------
JOURNAL_FILE="${LOG_DIR}/install-journal.jsonl"

journal_step() {
  local name="$1" status="$2" detail="${3:-}"
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  # Escape backslashes and double quotes for a valid JSON string.
  local esc_detail
  esc_detail="$(printf '%s' "$detail" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
  printf '{"step":"%s","status":"%s","at":"%s","detail":"%s"}\n' \
    "$name" "$status" "$ts" "$esc_detail" >>"$JOURNAL_FILE" 2>/dev/null || true
}

# Print a secret ONLY to the controlling terminal, never to the tee'd log.
# Falls back to a root-only file when there is no tty (piped/CI installs).
print_secret_once() {
  local label="$1" value="$2" fallback_file="$3"
  if [ -t 1 ] || [ -e /dev/tty ]; then
    {
      printf '\n  ⚠ %s (shown only once; never stored in the install log):\n' "$label"
      printf '      %s\n\n' "$value"
    } >/dev/tty 2>/dev/null && return 0
  fi
  printf '%s\n' "$value" >"$fallback_file"
  chmod 0600 "$fallback_file"
  warn "Initial password saved to root-only secret file ${fallback_file}. Change it after first login and delete the file."
}

# Render the Markdown install report from the journal. No secrets are ever
# read from the environment here — only journal lines and public facts.
render_install_report() {
  local out="$1" final_status="$2" public_url="$3" version="$4"
  {
    printf '# Pishkan install report\n\n'
    printf -- '- Date (UTC): %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf -- '- Result: %s\n' "$final_status"
    printf -- '- Version: %s\n' "${version:-unknown}"
    printf -- '- System URL: %s\n' "${public_url:-unknown}"
    printf -- '- Operating system: %s\n' "$(grep PRETTY_NAME /etc/os-release 2>/dev/null | cut -d= -f2 | tr -d '"')"
    printf '\n> This report contains no passwords, keys or credentials and is safe to download/share.\n\n'
    printf '## Steps\n\n| Step | Status | Time (UTC) | Detail |\n| --- | --- | --- | --- |\n'
    if [ -f "$JOURNAL_FILE" ]; then
      # Parse the flat JSON lines with sed/grep — no jq dependency on a fresh box.
      while IFS= read -r line; do
        local step status at detail
        step="$(printf '%s' "$line" | sed -n 's/.*"step":"\([^"]*\)".*/\1/p')"
        status="$(printf '%s' "$line" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"
        at="$(printf '%s' "$line" | sed -n 's/.*"at":"\([^"]*\)".*/\1/p')"
        detail="$(printf '%s' "$line" | sed -n 's/.*"detail":"\([^"]*\)".*/\1/p')"
        printf '| %s | %s | %s | %s |\n' "$step" "$status" "$at" "$detail"
      done <"$JOURNAL_FILE"
    fi
    printf '\n## Post-install guide\n\n'
    printf -- '- Status: `pishkan status` — Health: `pishkan health` — Full check: `pishkan doctor`\n'
    printf -- '- Safe update: `pishkan update` — Rollback: `pishkan rollback`\n'
    printf -- '- Backup: `pishkan backup` — Restore: `pishkan restore FILE`\n'
    printf -- '- HTTPS certificate after DNS fix: `sudo pishkan provision --tls`\n'
  } >"$out"
  chmod 0644 "$out"
}
