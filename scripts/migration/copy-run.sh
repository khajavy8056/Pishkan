#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan — France → Iran migration, phase runner
#
#   bash scripts/migration/copy-run.sh
#
# Driven by .github/workflows/copy-to-iran.yml. Every phase is an idempotent
# function: re-running it after a failure continues the operation instead of
# starting over, and each one records its outcome in the durable state file
# before the next phase is allowed to run.
#
# Phases
#   preflight    read-only  identity, access and capabilities of BOTH servers
#   inventory    read-only  what the live source installation actually consists of
#   assess       read-only  whether the destination can hold it
#   prepare      writes     install the exact source commit on the destination
#   backup       writes     consistent, encrypted migration bundle on the source
#   transfer     writes     stream both bundles source → destination
#   restore      writes     restore the bundle on the destination (safety backup kept)
#   validate     read-only  compare destination against the recorded source state
#   test-mode    writes     silence outbound SMS/email/payments on the copy
#   sync         writes     short freeze, final bundle, final restore, re-verify
#   dns-check    read-only  is the domain really answering from the destination?
#   activate     writes     HTTPS on the destination, integrations back on
#   verify       read-only  end-to-end verification of the live destination
#   rollback     writes     controlled return to the source (two modes)
#   status       read-only  print the recorded operation state
#   auto         read-only  preflight + inventory + assess, then stop
#
# Environment (set by the workflow; secrets never reach this script's argv)
#   PHASE, OPERATION_ID, CONFIRM, DOMAIN, ACME_EMAIL, NOTES, MIG_STATE_FILE
#   VPS_HOST/VPS_USER/VPS_PORT/VPS_SSH_KEY/VPS_HOST_KEY          — source (France)
#   VPS_HOST2/VPS_USER2/VPS_PORT2/VPS_SSH_KEY2/VPS_HOST_KEY2     — destination (Iran)
# ---------------------------------------------------------------------------

set -Eeuo pipefail

SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=lib/runner.sh
. "${SCRIPT_ROOT}/scripts/migration/lib/runner.sh"

PHASE="${PHASE:-auto}"
OPERATION_ID="${OPERATION_ID:-}"
CONFIRM="${CONFIRM:-}"
DOMAIN="${DOMAIN:-}"
ACME_EMAIL="${ACME_EMAIL:-}"
NOTES="${NOTES:-}"
MIG_STATE_FILE="${MIG_STATE_FILE:-}"

MIG_WORKDIR="$(mktemp -d)"
chmod 0700 "$MIG_WORKDIR"
MIG_STATE_FILE="${MIG_STATE_FILE:-${MIG_WORKDIR}/state.json}"
# Read by mig_fail in the library, so it is part of the runner's exported state.
export CURRENT_PHASE=""

# Any command that aborts the phase without going through mig_fail leaves no
# trace: the Actions log is unreadable from some environments, so the failure is
# also emitted as an annotation (readable) and recorded in the operation state.
on_error() {
  local rc=$? line="$1" cmd="$2"
  trap - ERR
  # mig_fail already explained the failure and recorded it; this trap exists for
  # the failures nobody predicted.
  [ -n "${MIG_FAILED:-}" ] && exit "$rc"
  printf '::error::migration aborted at %s line %s (exit %s): %s\n' \
    "${BASH_SOURCE[0]##*/}" "$line" "$rc" "$(printf '%s' "$cmd" | cut -c1-200 | mig_redact)"
  mig_phase "${CURRENT_PHASE:-unknown}" failed "aborted at line ${line} (exit ${rc})" 2>/dev/null || true
  exit "$rc"
}
trap 'on_error "$LINENO" "$BASH_COMMAND"' ERR
export MIG_WORKDIR MIG_STATE_FILE

cleanup() {
  local rc=$?
  [ -n "${SOURCE_AGENT:-}" ] && mig_agent_cleanup source "$SOURCE_AGENT"
  [ -n "${DEST_AGENT:-}" ] && mig_agent_cleanup dest "$DEST_AGENT"
  # The workstation copy of the state is written by the workflow step that
  # publishes it; keep the workdir files, drop the credentials.
  find "$MIG_WORKDIR" -maxdepth 1 -name '*_key' -delete 2>/dev/null || true
  find "$MIG_WORKDIR" -maxdepth 1 -name '*_known_hosts' -delete 2>/dev/null || true
  return "$rc"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Bootstrap: identity of the operation, SSH, and the agent
# ---------------------------------------------------------------------------
bootstrap_operation() {
  MIG_STATE_BRANCH="${MIG_STATE_BRANCH:-pishkan-migration-state}"

  if [ -z "$OPERATION_ID" ]; then
    if [ -s "$MIG_STATE_FILE" ]; then
      OPERATION_ID="$(mig_state_get operationId)"
    fi
  fi
  if [ -z "$OPERATION_ID" ]; then
    OPERATION_ID="mig-$(date -u +%Y%m%dT%H%M%SZ)-$(openssl rand -hex 3)"
  fi
  [[ "$OPERATION_ID" =~ ^[A-Za-z0-9._-]{6,64}$ ]] || mig_fail "OPERATION_ID must be 6–64 characters of [A-Za-z0-9._-]"
  mig_state init "$MIG_STATE_FILE" "$OPERATION_ID" >/dev/null
  mig_state_set phase "$PHASE"
  mig_state_set notes "${NOTES:-}"
  MIG_STATE_SET_PHASE="$PHASE"
  export MIG_STATE_SET_PHASE

  CURRENT_PHASE="bootstrap"
  mig_log "operation ${OPERATION_ID}, phase ${PHASE}"

  # The workflow exports secrets as environment variables; turn them into files
  # with mode 600 before anything touches the network.
  mig_setup_host source "${VPS_HOST:-}" "${VPS_USER:-}" "${VPS_PORT:-22}" "${VPS_SSH_KEY:-}" "${VPS_HOST_KEY:-}"
  mig_setup_host dest "${VPS_HOST2:-}" "${VPS_USER2:-}" "${VPS_PORT2:-22}" "${VPS_SSH_KEY2:-}" "${VPS_HOST_KEY2:-}"

  mig_require_root source >/dev/null
  mig_require_root dest >/dev/null

  mig_agent_prepare source
  mig_agent_prepare dest
}

# Read the recorded facts for a host out of the state file.
fact() { mig_state_get "$1"; }

require_phase_ok() {
  local name="$1" hint="$2"
  if [ "$(mig_phase_status "$name")" != "ok" ] && [ "$(mig_phase_status "$name")" != "completed" ]; then
    mig_fail "phase '${name}' has not completed successfully yet (${hint})" 5
  fi
}

source_domain() { fact source.domain; }
# A recorded fact as a shell boolean, whatever case or type it was stored with.
fact_bool() { fact "$1" | tr '[:upper:]' '[:lower:]'; }

source_commit() { fact source.installCommit; }

# ---------------------------------------------------------------------------
# preflight
# ---------------------------------------------------------------------------
phase_preflight() {
  CURRENT_PHASE="preflight"
  mig_log "── preflight: proving both endpoints and their capabilities"

  PISHKAN_ROLE=source mig_run_agent source preflight || mig_fail "source preflight failed"
  cp "$MIG_LAST_JSON" "${MIG_WORKDIR}/state-source.json"
  mig_state_merge_agent_json source "$MIG_LAST_JSON"
  mig_state_set source.hostname "$(mig_json_value "$MIG_LAST_JSON" host.hostname unknown)"
  mig_state_set source.machineFingerprint "$(mig_json_value "$MIG_LAST_JSON" host.machineFingerprint unknown)"
  mig_state_set source.osPretty "$(mig_json_value "$MIG_LAST_JSON" host.osPretty unknown)"
  mig_state_set source.arch "$(mig_json_value "$MIG_LAST_JSON" host.architecture unknown)"
  mig_state_set source.installVersion "$(mig_json_value "$MIG_LAST_JSON" install.version none)"
  mig_state_set source.installCommit "$(mig_json_value "$MIG_LAST_JSON" install.commit none)"
  mig_state_set source.installed "$(mig_json_value "$MIG_LAST_JSON" install.present false)"
  mig_state_set source.domain "$(mig_json_value "$MIG_LAST_JSON" install.domain '')"
  mig_state_set source.publicIp "$(mig_json_value "$MIG_LAST_JSON" network.publicIp unknown | mig_mask_ip)"
  mig_state_set source.adminAccess "$(mig_json_value "$MIG_LAST_JSON" access.root false)"

  PISHKAN_ROLE=destination mig_run_agent dest preflight || mig_fail "destination preflight failed"
  cp "$MIG_LAST_JSON" "${MIG_WORKDIR}/state-destination.json"
  mig_state_merge_agent_json destination "$MIG_LAST_JSON"
  mig_state_set destination.hostname "$(mig_json_value "$MIG_LAST_JSON" host.hostname unknown)"
  mig_state_set destination.machineFingerprint "$(mig_json_value "$MIG_LAST_JSON" host.machineFingerprint unknown)"
  mig_state_set destination.osPretty "$(mig_json_value "$MIG_LAST_JSON" host.osPretty unknown)"
  mig_state_set destination.arch "$(mig_json_value "$MIG_LAST_JSON" host.architecture unknown)"
  mig_state_set destination.installed "$(mig_json_value "$MIG_LAST_JSON" install.present false)"
  mig_state_set destination.installVersion "$(mig_json_value "$MIG_LAST_JSON" install.version none)"
  mig_state_set destination.installCommit "$(mig_json_value "$MIG_LAST_JSON" install.commit none)"
  mig_state_set destination.domain "$(mig_json_value "$MIG_LAST_JSON" install.domain '')"
  mig_state_set destination.publicIp "$(mig_json_value "$MIG_LAST_JSON" network.publicIp unknown | mig_mask_ip)"
  mig_state_set destination.adminAccess "$(mig_json_value "$MIG_LAST_JSON" access.root false)"
  mig_state_set destination.memoryMB "$(mig_json_value "$MIG_LAST_JSON" host.memoryMB 0)"
  mig_state_set destination.cpuCores "$(mig_json_value "$MIG_LAST_JSON" host.cpuCores 0)"

  local src_fp dst_fp src_host dst_host src_ip dst_ip
  src_fp="$(fact source.machineFingerprint)"
  dst_fp="$(fact destination.machineFingerprint)"
  src_host="$(fact source.hostname)"
  dst_host="$(fact destination.hostname)"
  src_ip="$(fact source.publicIp)"
  dst_ip="$(fact destination.publicIp)"

  [ -n "$src_fp" ] && [ "$src_fp" != "unknown" ] || mig_fail "the source host fingerprint could not be read"
  [ -n "$dst_fp" ] && [ "$dst_fp" != "unknown" ] || mig_fail "the destination host fingerprint could not be read"
  # Two different machines must differ in identity. A single shared signal is not
  # proof of anything (two servers built from one image can share /etc/machine-id,
  # which happened here), so the requirement is: the composite fingerprint differs
  # AND not every other signal agrees.
  if [ "$src_fp" = "$dst_fp" ] && [ "$src_host" = "$dst_host" ] \
     && [ "$src_ip" != "unknown" ] && [ "$src_ip" = "$dst_ip" ]; then
    mig_fail "both SSH endpoints report one and the same machine — the two secret sets point at a single host"
  fi
  [ "$src_fp" != "$dst_fp" ] \
    || mig_warn "the two hosts share a machine fingerprint (identical base image); hostname and address still differ"
  [ "$src_host" != "$dst_host" ] || mig_fail "both SSH endpoints report the same hostname; refusing to treat them as two servers"

  [ "$(fact_bool source.installed)" = "true" ] || mig_fail "no Pishkan installation was found on the source server"
  [ -n "$(fact source.installCommit)" ] && [ "$(fact source.installCommit)" != "none" ] \
    || mig_fail "the source installation does not record the active commit"

  # The destination is installed from the source's commit, never from main. A
  # commit that exists only on the server cannot be built on the destination, so
  # find that out now instead of after twenty minutes of package installation.
  local commit_reachable="unknown"
  if command -v gh >/dev/null 2>&1 && [ -n "${GITHUB_REPOSITORY:-}" ]; then
    if gh api "repos/${GITHUB_REPOSITORY}/commits/$(source_commit)" --jq .sha >/dev/null 2>&1; then
      commit_reachable="true"
    else
      commit_reachable="false"
    fi
  fi
  mig_state_set source.commitReachable "$commit_reachable"
  [ "$commit_reachable" != "false" ] \
    || mig_fail "the source's active commit $(source_commit) is not reachable on GitHub, so the destination cannot be installed from it"

  local src_os dst_os
  src_os="$(mig_json_value "${MIG_WORKDIR}/state-source.json" host.osId unknown)"
  dst_os="$(mig_json_value "${MIG_WORKDIR}/state-destination.json" host.osId unknown)"
  [ "$src_os" = "ubuntu" ] || mig_warn "source runs '${src_os}', not Ubuntu — the installer expects Ubuntu"
  [ "$dst_os" = "ubuntu" ] || mig_fail "destination runs '${dst_os}'; the installer supports Ubuntu 22.04/24.04 only"

  if [ "$(mig_json_value "${MIG_WORKDIR}/state-destination.json" network.egressNpm unreachable)" != "200" ]; then
    mig_warn "destination cannot reach registry.npmjs.org — the destination build will fail. Fix egress (or an npm mirror) before the prepare phase."
  fi
  if [ "$(mig_json_value "${MIG_WORKDIR}/state-destination.json" network.egressGithub unreachable)" != "200" ]; then
    mig_warn "destination cannot reach github.com — the installer clones the pinned commit and will fail."
  fi

  mig_phase preflight ok "src=${src_host} dst=${dst_host} commit=$(fact source.installCommit)"
  mig_notice "preflight OK — source ${src_host} ($(fact source.installVersion)) → destination ${dst_host} ($(fact destination.osPretty))"
}

# ---------------------------------------------------------------------------
# inventory
# ---------------------------------------------------------------------------
phase_inventory() {
  CURRENT_PHASE="inventory"
  require_phase_ok preflight "run preflight first"
  mig_log "── inventory: reading the live source installation (read-only)"

  PISHKAN_ROLE=source mig_run_agent source inventory || mig_fail "source inventory failed"
  cp "$MIG_LAST_JSON" "${MIG_WORKDIR}/state-inventory.json"
  mig_state_merge_agent_json sourceInventory "$MIG_LAST_JSON"
  mig_state_set inventory.uploadDir "$(mig_json_value "$MIG_LAST_JSON" inventory.uploadDir unknown)"
  mig_state_set inventory.database "$(mig_json_value "$MIG_LAST_JSON" inventory.databaseName unknown)"
  mig_state_set inventory.databaseBytes "$(mig_json_value "$MIG_LAST_JSON" db.sizeBytes 0)"
  mig_state_set inventory.stateDirBytes "$(mig_json_value "$MIG_LAST_JSON" files.stateDirBytes 0)"
  mig_state_set inventory.stateDirFiles "$(mig_json_value "$MIG_LAST_JSON" files.stateDirFiles 0)"
  mig_state_set inventory.migrationCount "$(mig_json_value "$MIG_LAST_JSON" db.migrationCount unknown)"
  mig_state_set inventory.migrationsSha256 "$(mig_json_value "$MIG_LAST_JSON" db.migrationsSha256 unknown)"
  mig_state_set inventory.uploadsFiles "$(mig_json_value "$MIG_LAST_JSON" files.uploadsFiles 0)"
  mig_state_set inventory.uploadsBytes "$(mig_json_value "$MIG_LAST_JSON" files.uploadsBytes 0)"
  mig_state_set inventory.quarantineFiles "$(mig_json_value "$MIG_LAST_JSON" extraFiles.quarantineFiles 0)"
  mig_state_set inventory.migrationLatest "$(mig_json_value "$MIG_LAST_JSON" db.migrationLatest unknown)"
  mig_state_set inventory.commit "$(mig_json_value "$MIG_LAST_JSON" install.commit none)"

  local db_bytes upload_bytes state_bytes total_bytes
  db_bytes="$(fact inventory.databaseBytes)"
  upload_bytes="$(fact inventory.uploadsBytes)"
  state_bytes="$(fact inventory.stateDirBytes)"
  # Everything under /var/lib/pishkan travels, not only the upload tree.
  [[ "${state_bytes:-0}" =~ ^[0-9]+$ ]] || state_bytes=0
  [ "$state_bytes" -ge "${upload_bytes:-0}" ] || state_bytes="${upload_bytes:-0}"
  total_bytes=$(( ${db_bytes:-0} + state_bytes ))
  mig_state_set inventory.totalBytes "$total_bytes"

  mig_phase inventory ok "db=$(fact inventory.databaseBytes)B state=$(fact inventory.stateDirFiles) files/$(fact inventory.stateDirBytes)B migrations=$(fact inventory.migrationCount)"
  mig_notice "inventory OK — database $(awk -v b="${db_bytes:-0}" 'BEGIN{printf "%.1f MB", b/1048576}'), uploads $(fact inventory.uploadsFiles) files / $(awk -v b="${upload_bytes:-0}" 'BEGIN{printf "%.1f MB", b/1048576}'), migrations at $(fact inventory.migrationLatest)"
}

# ---------------------------------------------------------------------------
# assess
# ---------------------------------------------------------------------------
phase_assess() {
  CURRENT_PHASE="assess"
  require_phase_ok inventory "run inventory first"
  mig_log "── assess: can the destination hold this installation?"

  PISHKAN_ROLE=destination mig_run_agent dest assess || mig_fail "destination assessment failed"
  cp "$MIG_LAST_JSON" "${MIG_WORKDIR}/state-assessment.json"

  # Disk free on /var is what the restore actually consumes; ask the host
  # directly instead of parsing the human-readable form out of the report.
  local free_kb
  free_kb="$(mig_ssh dest "df -Pk /var | awk 'NR==2 {print \$4}'" 2>/dev/null | tr -d '\r')" || true
  [[ "${free_kb:-}" =~ ^[0-9]+$ ]] || mig_fail "could not read free disk space on the destination"
  local total_bytes
  total_bytes="$(fact inventory.totalBytes)"
  # Three copies of the data (bundle, unpacked restore, safety backup) plus the
  # built application and its node_modules.
  need_kb=$(( (${total_bytes:-0} / 1024) * 3 + 6 * 1024 * 1024 ))
  mig_state_set destination.varFreeKB "${free_kb:-0}"
  mig_state_set destination.requiredKB "$need_kb"
  if [ -n "$free_kb" ] && [ "$free_kb" -lt "$need_kb" ]; then
    mig_fail "destination has $((free_kb / 1024))MB free on /var but this operation needs about $((need_kb / 1024))MB"
  fi

  # The installer needs the Ubuntu archive and the NodeSource script. If either
  # is unreachable, say so here — with the endpoint named — instead of failing
  # twenty minutes into `apt-get install`.
  local blocked="" label code
  # Cleared first: a previous run's findings must not outlive the condition they
  # described, or the report keeps naming an endpoint that now answers.
  mig_state_set destination.blocked "{}"
  for label in ubuntuHttps ubuntuHttp securityUbuntu nodesource; do
    code="$(mig_json_value "${MIG_WORKDIR}/state-destination.json" "network.egress${label}" unknown)"
    case "$code" in
      2*|3*) ;;
      *) blocked="${blocked} ${label}"; mig_state_set "destination.blocked.${label}" "$code" ;;
    esac
  done
  if [ -n "$blocked" ]; then
    mig_fail "the destination cannot reach the package endpoints the installer needs:${blocked}. Fix the destination's egress (mirror or proxy) and re-run assess." 6
  fi
  # Docker and the npm registry are needed by the mail stack and the builds; they
  # are reported but not fatal here.
  for label in npm dockerRegistry; do
    code="$(mig_json_value "${MIG_WORKDIR}/state-destination.json" "network.egress${label}" unknown)"
    case "$code" in
      2*|3*|401) ;;
      *) mig_warn "the destination cannot reach ${label} (${code}); check it before relying on that feature" ;;
    esac
  done

  local mem
  mem="$(fact destination.memoryMB)"
  [ "${mem:-0}" -ge 1800 ] || mig_warn "destination has only ${mem}MB RAM; 2GB or more is recommended for npm ci and the builds"

  local conflicts=""
  local ports
  ports="$(mig_json_value "$MIG_LAST_JSON" network.listeningPorts '')"
  case "$ports" in
    *" 80 "*|*"80  "*|"80 "*|*" 80") conflicts="${conflicts} port80" ;;
  esac
  case "$ports" in
    *" 443 "*|*" 443") conflicts="${conflicts} port443" ;;
  esac
  if [ -n "$conflicts" ]; then
    mig_warn "destination already listens on:${conflicts} — confirm the installer may take over nginx"
    mig_state_set destination.portConflicts "$conflicts"
  fi
  if [ "$(fact_bool destination.installed)" = "true" ] && [ "$(fact destination.installCommit)" != "$(source_commit)" ]; then
    mig_warn "destination already has a Pishkan installation at a different commit ($(fact destination.installCommit)); the prepare phase will align it"
  fi
  local dbs
  dbs="$(mig_json_value "$MIG_LAST_JSON" db.databases '')"
  mig_state_set destination.databases "$dbs"

  mig_phase assess ok "freeKB=${free_kb:-0} requiredKB=${need_kb}"
  mig_notice "assess OK — destination free $(( ${free_kb:-0} / 1024 ))MB, required ≈$((need_kb / 1024))MB"
}

# ---------------------------------------------------------------------------
# prepare — install the exact source commit on the destination
# ---------------------------------------------------------------------------
phase_prepare() {
  CURRENT_PHASE="prepare"
  require_phase_ok assess "run assess first"
  require_confirm COPY "installs the application on the destination server"

  local commit
  commit="$(source_commit)"
  mig_log "── prepare: installing commit ${commit} on the destination (project installer, IP first, TLS later)"

  # Use the project's own installer, over the project's own SSH path: the same
  # script, the same validation, the same pinned-commit guarantee as the France
  # deployment. No parallel installer is introduced.
  local remote_deploy="${SCRIPT_ROOT}/scripts/ci/remote-deploy.sh"
  [ -f "$remote_deploy" ] || mig_fail "scripts/ci/remote-deploy.sh is missing from the repository"

  local path="/tmp/pishkan-deploy-${OPERATION_ID}.sh"
  mig_ssh_stdin dest "$remote_deploy" "sudo -n install -m 0700 /dev/stdin '$path'" >/dev/null 2>&1 \
    || mig_fail "could not upload the deployment entry point to the destination"

  # The project's own entry point follows its tmux session for at most one hour
  # and then gives up — which is correct for an interactive deploy and wrong for
  # a first build on a slow link. So we start it detached and poll the session's
  # own exit marker ourselves, with a budget the operator can see. Re-running
  # this phase after an interrupted run resumes the wait instead of restarting it.
  # The installer asks on its terminal for the domain and the ACME address when
  # they are not supplied, and a detached install has nobody to answer — that is
  # exactly how the first attempt stalled for an hour. Read both from the source
  # and pass them in.
  mig_run_agent source conf-value --key DOMAIN >/dev/null 2>&1 \
    || mig_fail "could not read the source's domain from deploy.conf"
  local domain email
  domain="${DOMAIN:-$(mig_json_value "$MIG_LAST_JSON" conf.value '')}"
  mig_run_agent source conf-value --key ACME_EMAIL >/dev/null 2>&1 || true
  email="$(mig_json_value "$MIG_LAST_JSON" conf.value '')"
  [ -n "$domain" ] || mig_fail "the source has no domain configured; refusing an interactive install on the destination"

  local session_exit="/var/log/pishkan/deploy-session.exit"
  local budget_min="${PREPARE_TIMEOUT_MIN:-290}"
  local deadline=$(( $(date +%s) + budget_min * 60 ))
  local running rc_file waited=0

  running="$(mig_ssh dest "tmux has-session -t pishkan-deploy 2>/dev/null && echo yes || echo no; [ -f '${session_exit}' ] && echo marker" 2>/dev/null | tr -d '\r')" || true
  if printf '%s' "$running" | grep -q marker; then
    mig_log "the destination already holds a finished deploy session; reading its result"
  elif printf '%s' "$running" | grep -q yes; then
    # "Alive" proves nothing. The first attempt stalled for an hour on an
    # interactive prompt with a live process and a live session, and a later
    # run happily followed that zombie for another 150 minutes. What matters is
    # whether the installer is *making progress*: a process AND a recently
    # written log.
    local busy log_age last_line
    busy="$(mig_ssh_retry dest "pgrep -af 'install.sh|deploy-session-runner|apt-get|dpkg|npm|node .*build|git clone' | head -n 3" | tr -d '\r')" || true
    log_age="$(mig_ssh_retry dest "f=/var/log/pishkan/install.log; [ -f \$f ] && echo \$(( \$(date +%s) - \$(stat -c %Y \$f) )) || echo 999999" | tr -d '\r')" || true
    last_line="$(mig_ssh_retry dest "tail -n 1 /var/log/pishkan/install.log 2>/dev/null | tr -d '\033'" | tr -d '\r')" || true
    [[ "${log_age:-999999}" =~ ^[0-9]+$ ]] || log_age=999999
    if [ -z "$busy" ] || [ "$log_age" -gt 900 ]; then
      mig_warn "the deploy session on the destination is not making progress (no log write for $((log_age / 60)) min); discarding it and starting again"
      if printf '%s' "$last_line" | grep -qiE 'enter the|password|\?$|: *$'; then
        mig_warn "its last line was a prompt: ${last_line:0:120}"
      fi
      mig_ssh dest "sudo -n tmux kill-session -t pishkan-deploy 2>/dev/null || true; sudo -n pkill -f 'scripts/install.sh' 2>/dev/null || true" >/dev/null 2>&1 || true
      sleep 2
      running=""
    else
      mig_notice "an install session is already running on the destination and writing to its log; following it"
    fi
  fi
  if ! printf '%s' "$running" | grep -qE 'marker|yes'; then
    mig_log "starting the installer on the destination (detached; this builds the app)"
    mig_ssh dest "sudo -n rm -f '${session_exit}'" >/dev/null 2>&1 || true
    # The previous attempt's log is kept for the record, and a fresh one starts
    # empty so progress (or its absence) is unambiguous.
    mig_ssh dest "sudo -n sh -c 'for f in install.log install-journal.jsonl; do [ -f /var/log/pishkan/\$f ] && mv /var/log/pishkan/\$f /var/log/pishkan/\$f.prev; done; true'" >/dev/null 2>&1 || true
    mig_ssh dest "sudo -n env PISHKAN_CONFIG_DIR=/etc/pishkan PISHKAN_STATE_DIR=/var/lib/pishkan PISHKAN_LOG_DIR=/var/log/pishkan setsid bash '$path' install '$domain' '$email' 0 '$commit' main >/var/log/pishkan/prepare.out 2>&1 < /dev/null & sleep 1; echo started" >/dev/null 2>&1 \
      || mig_fail "could not start the installer on the destination"
    mig_ssh dest "sudo -n rm -f '$path'" >/dev/null 2>&1 || true
  fi

  # Poll the marker. Each iteration is a cheap read-only SSH round trip; nothing
  # is guessed from silence.
  while [ "$(date +%s)" -lt "$deadline" ]; do
    # Tolerant on purpose: a dropped SSH connection on a busy server is not a
    # statement about the install.
    rc_file="$(mig_ssh_retry dest "[ -f '${session_exit}' ] && cat '${session_exit}' || echo pending" | tr -d '\r')" || true
    if [ -n "$rc_file" ] && [ "$rc_file" != "pending" ]; then
      break
    fi
    waited=$((waited + 1))
    if [ $((waited % 4)) -eq 0 ]; then
      # A prompt nobody can answer is not a slow build: say so and stop.
      local tail_line log_age2
      tail_line="$(mig_ssh_retry dest "tail -n 1 /var/log/pishkan/install.log 2>/dev/null | tr -d '\033'" | tr -d '\r')" || true
      # Both conditions: a prompt at the end AND a log that has stopped moving.
      # The previous attempt's log sits on disk, and its last line is a prompt
      # forever; on its own that says nothing about the run in progress.
      log_age2="$(mig_ssh_retry dest "f=/var/log/pishkan/install.log; [ -f \$f ] && echo \$(( \$(date +%s) - \$(stat -c %Y \$f) )) || echo 999999" | tr -d '\r')" || true
      [[ "${log_age2:-999999}" =~ ^[0-9]+$ ]] || log_age2=999999
      if [ "$log_age2" -gt 180 ] && printf '%s' "${tail_line:-}" | grep -qiE '^enter the |^\(e\.g\.|^email for the https'; then
        mig_state_set destination.installStalledOnPrompt "$(printf '%s' "${tail_line:-}" | cut -c1-160)"
        mig_fail "the installer is waiting for input on its terminal ('${tail_line:0:80}'), which no detached run can give it. Nothing was changed; re-run prepare (it now passes the domain explicitly)." 9
      fi
    fi
    if [ $((waited % 10)) -eq 0 ]; then
      local step tools load
      step="$(mig_ssh_retry dest "tail -n 1 /var/log/pishkan/install-journal.jsonl 2>/dev/null | cut -c1-200 || echo '(no journal yet)'" | tr -d '\r')" || true
      tools="$(mig_ssh_retry dest "for t in node npm psql nginx; do command -v \$t >/dev/null 2>&1 && printf '%s=yes ' \$t || printf '%s=no ' \$t; done; ls -d /opt/pishkan/releases/* 2>/dev/null | tail -1" | tr -d '\r')" || true
      load="$(mig_ssh_retry dest "cut -d' ' -f1 /proc/loadavg" | tr -d '\r')" || true
      # Recorded, not just printed: the operation record is readable while the
      # run is still going, which is the only way to see progress from outside.
      mig_state_set prepareProgress.at "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
      mig_state_set prepareProgress.elapsedMin "$((waited * 30 / 60))"
      mig_state_set prepareProgress.journalStep "$(printf '%s' "${step:-unknown}" | mig_redact | cut -c1-300)"
      mig_state_set prepareProgress.tools "$(printf '%s' "${tools:-unknown}" | cut -c1-200)"
      mig_state_set prepareProgress.load1m "${load:-unknown}"
      mig_log "installer running ($((waited * 30 / 60)) min): tools=${tools:-unknown} load=${load:-?}"
    fi
    sleep 30
  done

  if [ -z "${rc_file:-}" ] || [ "$rc_file" = "pending" ]; then
    # Not a silent failure: the work may still be running on the server.
    mig_state_set destination.installRunning "true"
    mig_fail "the installer did not finish within ${budget_min} minutes; it may still be running on the destination (tmux: pishkan-deploy). Re-run prepare to continue waiting." 9
  fi
  mig_state_set destination.installExitCode "$rc_file"
  mig_state_set destination.installRunning "false"
  [ "$rc_file" = "0" ] \
    || mig_fail "the installer failed on the destination (exit ${rc_file}); run the diagnose phase to read its log" 9

  mig_notice "the installer's own certificate request cannot succeed before DNS moves; activate issues it"
  # Prove the destination now runs the same commit as the source.
  mig_run_agent dest preflight >/dev/null || mig_fail "destination preflight after install failed"
  local installed_commit installed_version
  installed_commit="$(mig_json_value "$MIG_LAST_JSON" install.commit none)"
  installed_version="$(mig_json_value "$MIG_LAST_JSON" install.version none)"
  mig_state_set destination.installCommit "$installed_commit"
  mig_state_set destination.installVersion "$installed_version"
  mig_state_set destination.installed "$(mig_json_value "$MIG_LAST_JSON" install.present false)"
  [ "$installed_commit" = "$commit" ] \
    || mig_fail "the destination reports commit ${installed_commit} but the source runs ${commit}"

  # Point the destination at the same domain, but keep TLS off until DNS moves.
  local domain
  domain="${DOMAIN:-$(source_domain)}"
  [ -n "$domain" ] || mig_warn "no domain recorded on the source; the destination stays IP-only until provision is run with a domain"
  mig_state_set destination.domain "$domain"
  if ! PISHKAN_ROLE=destination mig_run_agent dest provision --domain "$domain" \
       --import-conf "/var/lib/pishkan/migration/deploy.conf.from-source" \
       --operation-id "$OPERATION_ID"; then
    # The agent records the tail of `pishkan provision` for exactly this case.
    mig_state_merge_agent_json destinationProvision "$MIG_LAST_JSON" || true
    mig_fail "provisioning the destination nginx/domain configuration failed: $(mig_json_value "$MIG_LAST_JSON" provision.logTail 'no detail recorded')" 9
  fi
  mig_state_merge_agent_json destinationProvision "$MIG_LAST_JSON"

  # The installer writes COOKIE_SECURE=false for an HTTP-only install, and the
  # API refuses to boot in production unless it is true — so the destination
  # would restart-loop with a dead API until activation. Keep the API running,
  # and say plainly that the public vhost is HTTP-only until then.
  mig_run_agent dest set-env-key --key COOKIE_SECURE --value true --operation-id "$OPERATION_ID" \
    || mig_fail "the destination API did not become healthy (cookie security versus the production guard); inspect the diagnose phase" 9
  mig_state_merge_agent_json destinationEnv "$MIG_LAST_JSON"
  mig_notice "destination API is healthy; its public vhost stays HTTP-only until activate issues the certificate"

  mig_phase prepare ok "commit=${installed_commit} version=${installed_version} domain=${domain} tls=off api=healthy"
  mig_notice "prepare OK — destination installed at ${installed_commit:0:12} (${installed_version}), HTTP only until DNS moves"
}

# ---------------------------------------------------------------------------
# backup — the encrypted migration bundle on the source
# ---------------------------------------------------------------------------
RECOVERY_KEY_PATH="/etc/pishkan/migration-recovery.key"

phase_backup() {
  CURRENT_PHASE="backup"
  require_phase_ok prepare "prepare the destination first, so the bundle has somewhere to go"
  require_confirm_any "creates a backup bundle on the production server" COPY SYNC

  local tag="${BACKUP_TAG:-initial}"
  mig_log "── backup (${tag}): consistent database snapshot + files + configuration, encrypted"

  # One recovery key, generated once, stored on both hosts at 0600 root-only.
  # It is never printed and never leaves the servers.
  # Helpers kept local to this phase: the key is compared on both hosts, and a
  # busy host can answer a hash question late, so every read is retried.
  key_sha() {
    local role="$1" attempt out
    MIG_KEY_SHA_ERR=""
    for attempt in 1 2 3 4; do
      out="$(mig_ssh "$role" "sudo -n sha256sum '$RECOVERY_KEY_PATH' 2>&1" </dev/null 2>&1 | tr -d '\r')"
      case "$out" in
        [0-9a-f]*) printf '%s' "${out%% *}"; return 0 ;;
      esac
      MIG_KEY_SHA_ERR="$out"
      sleep 3
    done
    return 1
  }
  key_exists_on() {
    local role="$1" out
    out="$(mig_ssh "$role" "sudo -n test -f '$RECOVERY_KEY_PATH' && sudo -n stat -c %s '$RECOVERY_KEY_PATH' || echo no" </dev/null 2>/dev/null | tr -d '\r')"
    printf '%s' "${out:-unknown}"
  }

  local src_size src_key_sha dst_key_sha copy_err=""
  src_size="$(key_exists_on source)"
  if [ "$src_size" = "no" ]; then
    mig_log "generating the migration recovery key on the source (root-only, never logged)"
    # The script travels on stdin to `sudo -n sh -s`, so nothing has to survive
    # two layers of quoting. Temporary file plus rename: no partial key.
    copy_err="$(
      {
        printf '%s\n' \
          'set -eu' \
          'umask 077' \
          'tmp="$(mktemp /etc/pishkan/.recovery.XXXXXX)"' \
          'trap "rm -f \"$tmp\"" EXIT' \
          'openssl rand -hex 32 > "$tmp"' \
          "mv \"\$tmp\" \"$RECOVERY_KEY_PATH\"" \
          'trap - EXIT' \
        | mig_ssh source "sudo -n sh -s" 2>&1
      } 2>&1 | tail -n 3
    )" || true
    src_size="$(key_exists_on source)"
    [ "$src_size" != "no" ] \
      || mig_fail "could not create the recovery key on the source: ${copy_err:-no output from the remote command}"
  fi

  src_key_sha="$(key_sha source)" || mig_fail "the recovery key on the source cannot be read: ${MIG_KEY_SHA_ERR:-no output}"
  local attempt
  # shellcheck disable=SC2034  # the counter only bounds the attempts
  for attempt in 1 2 3; do
    dst_key_sha="$(key_sha dest 2>/dev/null)" || dst_key_sha=""
    [ "$src_key_sha" = "$dst_key_sha" ] && break
    mig_log "copying the recovery key to the destination (root-only, streamed, never displayed)"
    # The key arrives on stdin and never appears in an argument list or a log.
    # `install -m` rather than a stdin script: a shell fed its script on stdin has
    # already consumed the stream the key would travel on.
    copy_err="$(mig_ssh source "sudo -n cat '$RECOVERY_KEY_PATH'" </dev/null 2>/dev/null \
      | mig_ssh dest "sudo -n install -m 0600 /dev/stdin '$RECOVERY_KEY_PATH'" 2>&1 | tail -n 2)"
  done
  dst_key_sha="$(key_sha dest 2>/dev/null)" || dst_key_sha=""
  [ "$src_key_sha" = "${dst_key_sha:-}" ] \
    || mig_fail "the recovery key on the two hosts differs; refusing to continue (source $src_key_sha, destination ${dst_key_sha:-unreadable}, ${copy_err:-no copy error})"
  mig_state_set backup.recoveryKeyMatches "true"

  PISHKAN_ROLE=source mig_run_agent source backup --key "$RECOVERY_KEY_PATH" --tag "$tag" --operation-id "$OPERATION_ID" \
    || mig_fail "creating the migration bundle on the source failed"
  local json_copy="${MIG_WORKDIR}/state-backup-${tag}.json"
  cp "$MIG_LAST_JSON" "$json_copy"
  mig_state_merge_agent_json backup "$MIG_LAST_JSON"
  mig_state_set backup.tag "$tag"
  mig_state_set backup.createdAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  local app_bundle extra_bundle app_sha extra_sha
  app_bundle="$(mig_json_value "$MIG_LAST_JSON" backup.appBundle '')"
  extra_bundle="$(mig_json_value "$MIG_LAST_JSON" backup.extraBundle '')"
  app_sha="$(mig_json_value "$MIG_LAST_JSON" backup.appBundleSha256 '')"
  extra_sha="$(mig_json_value "$MIG_LAST_JSON" backup.extraBundleSha256 '')"
  [ -n "$app_bundle" ] && [ -n "$app_sha" ] || mig_fail "the source did not report an application bundle"

  # Verify the bundle from the destination's point of view before any transfer:
  # a bundle that cannot be decrypted there is worthless after the freeze.
  mig_state_set backup.appBundle "$app_bundle"
  mig_state_set backup.appBundleSha256 "$app_sha"
  mig_state_set backup.extraBundle "$extra_bundle"
  mig_state_set backup.extraBundleSha256 "$extra_sha"
  mig_state_set backup.uploadsFiles "$(mig_json_value "$MIG_LAST_JSON" backup.uploadsFiles 0)"
  mig_state_set backup.uploadsManifestSha256 "$(mig_json_value "$MIG_LAST_JSON" backup.uploadsManifestSha256 '')"
  mig_state_set backup.databaseSizeBytes "$(mig_json_value "$MIG_LAST_JSON" backup.databaseSizeBytes 0)"
  mig_state_set backup.sourceCommit "$(mig_json_value "$MIG_LAST_JSON" backup.sourceCommit '')"

  mig_phase backup ok "tag=${tag} app=${app_bundle} extra=${extra_bundle}"
  mig_notice "backup OK (${tag}) — $(mig_json_value "$MIG_LAST_JSON" backup.uploadsFiles 0) files, database $(mig_json_value "$MIG_LAST_JSON" backup.databaseSizeBytes 0) bytes"
}

# ---------------------------------------------------------------------------
# transfer — stream both bundles to the destination
# ---------------------------------------------------------------------------

# Measures the transfer path on real bytes without touching any recorded bundle:
# copies the existing app bundle to a scratch name, checks the sha, reports the
# rate, deletes it. Run before a sync window so its length is a measurement, not
# an estimate.

# Put the destination behind the holding page ahead of the DNS change, so the
# first visitor who arrives on the new server sees the same closed page they saw
# on the old one. `activate` reapplies the same window with the real open time.

# Get HTTPS onto the destination without waiting for every alias to move: the
# certificate covers only the names that already resolve here.
phase_tls() {
  CURRENT_PHASE="tls"
  require_phase_ok sync "the destination has to hold the final snapshot first"
  require_confirm_any "requests a certificate and reloads nginx" COPY ACTIVATE

  local domain www
  domain="${DOMAIN:-$(source_domain)}"
  [ -n "$domain" ] || mig_fail "no domain recorded; pass domain=..."
  www="www.${domain}"
  mig_log "── tls: requesting a certificate for ${domain} and ${www} only"
  mig_run_agent dest tls-issue --domain "$domain" --www "$www" --email "${ACME_EMAIL:-}" \
    || mig_fail "the certificate could not be issued; see the record for certbot's own words"
  mig_state_merge_agent_json "activation.tls" "$MIG_LAST_JSON"
  mig_state_set activation.certificateValidUntil "$(mig_json_value "$MIG_LAST_JSON" validUntil unknown)"

  local code
  code="$(curl -sS -o /dev/null -m 20 -w '%{http_code}' "https://${domain}/" 2>/dev/null || true)"
  mig_state_set activation.httpsFromRunner "${code:-none}"
  [ "$code" = "000" ] || [ -z "$code" ] \
    && mig_warn "HTTPS did not answer from the runner (code ${code:-none}); check from a browser"
  mig_state_merge_agent_json "activation.tls" "$MIG_LAST_JSON" || true
  mig_phase tls ok "domain=${domain} validUntil=$(mig_json_value "$MIG_LAST_JSON" validUntil unknown) https=${code:-none}"
  mig_notice "HTTPS is on for ${domain} — certificate recorded in the operation file"
}


# Move the mail images from the source to the destination when the registry is
# not reachable from Iran, then start the stack and confirm the DKIM key.

# Create the DKIM key on the destination and put its record into the operation
# file, so the DNS change is a copy-paste of one exact value.
# Two modes behind one gate: confirm=ACTIVATE reports what a purge would remove,
# confirm=PURGE-TEST performs it after taking a backup. The command runs
# detached on the server, so the phase waits for the report rather than staying
# inside one SSH call.
phase_purge() {
  CURRENT_PHASE="purge"
  local mode="dry-run" rc=0 deadline=0 view
  if [ "${CONFIRM:-}" = "PROBE" ]; then
    MIG_REMOTE_ENV="PURGE_MODE=probe" mig_run_agent dest purge-test || mig_fail "the purge probe failed"
    mig_state_merge_agent_json "purgeProbe" "$MIG_LAST_JSON"
    mig_phase purge ok "probe — see purgeProbe.log"
    return 0
  fi
  if [ "${CONFIRM:-}" = "PURGE-TEST" ]; then
    mode="apply"
    mig_run_agent dest backup || mig_fail "a backup is required before a purge"
    mig_state_merge_agent_json "purgeBackup" "$MIG_LAST_JSON"
  else
    require_confirm_any "reports what a purge would delete" ACTIVATE
  fi

  MIG_REMOTE_ENV="PURGE_MODE=${mode}" mig_run_agent dest purge-test || mig_fail "the purge command could not be started"
  mig_state_merge_agent_json "purge" "$MIG_LAST_JSON"

  while [ "$deadline" -lt 40 ]; do
    sleep 15
    deadline=$((deadline + 1))
    MIG_REMOTE_ENV="PURGE_MODE=log" mig_run_agent dest purge-test || mig_fail "the purge log could not be read"
    view="$(mig_json_value "$MIG_LAST_JSON" log '')"
    case "$view" in
      *"exit=0"*) mig_state_merge_agent_json "purgeLog" "$MIG_LAST_JSON"; mig_phase purge ok "mode=$mode"; return 0 ;;
      *"exit="*) mig_state_merge_agent_json "purgeLog" "$MIG_LAST_JSON"; mig_fail "the purge command failed — see purgeLog in the operation file" ;;
    esac
  done
  MIG_REMOTE_ENV="PURGE_MODE=log" mig_run_agent dest purge-test || true
  mig_state_merge_agent_json "purgeLog" "$MIG_LAST_JSON"
  mig_fail "the purge did not finish in ten minutes — see purgeLog"
}

phase_unpin() {
  CURRENT_PHASE="unpin"
  require_confirm_any "releases the version pin so the server follows the branch" ACTIVATE
  mig_run_agent dest unpin || mig_fail "the version pin could not be released"
  mig_state_merge_agent_json "unpin" "$MIG_LAST_JSON"
  mig_phase unpin ok "before=$(mig_json_value "$MIG_LAST_JSON" before 'none')"
}

phase_cors() {
  CURRENT_PHASE="cors"
  require_confirm_any "narrows the copied CORS origins and restarts the API" ACTIVATE
  mig_run_agent dest cors-fix "${MIG_CORS_ORIGINS:-}" || mig_fail "CORS origins could not be narrowed"
  mig_state_merge_agent_json "cors" "$MIG_LAST_JSON"
  mig_phase cors ok "origins=$(mig_json_value "$MIG_LAST_JSON" after '')"
}

phase_update() {
  CURRENT_PHASE="update"
  require_confirm_any "runs the updater on the destination" ACTIVATE
  mig_run_agent dest update-try "${MIG_UPDATE_REF:-}" || true
  mig_state_merge_agent_json "updateTry" "$MIG_LAST_JSON"
  mig_phase update ok "see updateTry"
}

phase_dkim() {
  CURRENT_PHASE="dkim"
  require_phase_ok sync "the destination has to hold the final snapshot first"
  require_confirm_any "creates a DKIM key on the destination" COPY ACTIVATE

  mig_run_agent dest mail-dkim || mig_fail "the DKIM key could not be created on the destination"
  mig_state_merge_agent_json "mailDkim" "$MIG_LAST_JSON"
  local rec priv
  rec="$(mig_json_value "$MIG_LAST_JSON" record '')"
  priv="$(mig_json_value "$MIG_LAST_JSON" privateKey 'none')"
  mig_state_set mailDkim.hasPrivateKey "$([ -n "$priv" ] && [ "$priv" != "none" ] && echo true || echo false)"
  [ -n "$rec" ] || mig_fail "no public DKIM record was returned"
  mig_phase dkim ok "recordChars=${#rec} privateKey=$([ -n "$priv" ] && echo yes || echo no)"
  mig_notice "DKIM record is in the operation file (mailDkim.record)"
}

phase_mail_images() {
  CURRENT_PHASE="mail-images"
  require_phase_ok sync "the destination has to hold the final snapshot first"
  require_confirm_any "loads images and starts the mail stack on the destination" COPY ACTIVATE

  mig_log "── mail-images: checking which images the destination is missing"
  mig_run_agent dest mail-images --mode have \
    || mig_fail "could not ask the destination which mail images it has"
  local missing all_present
  missing="$(mig_json_value "$MIG_LAST_JSON" missing '')"
  all_present="$(mig_json_value "$MIG_LAST_JSON" allPresent 'no')"
  mig_state_merge_agent_json "mailImages.destination" "$MIG_LAST_JSON"
  mig_log "destination missing: ${missing:-none}"

  if [ "$all_present" != "yes" ] && [ -n "$missing" ]; then
    local only archive sha bytes
    only="$(printf '%s' "$missing" | tr ' ' ',' | sed 's/,$//')"
    archive="/var/lib/pishkan/migration/mail-images.tar.gz"
    mig_log "saving ${missing} on the source"
    PISHKAN_ROLE=source mig_run_agent source mail-images --mode save --file "$archive" --only "$only" \
      || mig_fail "the source could not write the image archive"
    mig_state_merge_agent_json "mailImages.source" "$MIG_LAST_JSON"
    sha="$(mig_json_value "$MIG_LAST_JSON" sha256 '')"
    bytes="$(mig_json_value "$MIG_LAST_JSON" bytes '0')"
    [ -n "$sha" ] || mig_fail "the source did not report a checksum for the image archive"
    mig_log "image archive: ${bytes} bytes, transferring"

    mig_transfer_file_parallel "$archive" "$archive" "$sha"
    mig_run_agent dest mail-images --mode load --file "$archive" \
      || mig_fail "the destination could not load the image archive"
    mig_state_merge_agent_json "mailImages.load" "$MIG_LAST_JSON"
    mig_ssh source "sudo -n rm -f '$archive'" >/dev/null 2>&1 || true
    mig_ssh dest "sudo -n rm -f '$archive'" >/dev/null 2>&1 || true
  fi

  mig_run_agent dest mail-up --operation-id "$OPERATION_ID" \
    || mig_fail "the mail stack did not start on the destination"
  mig_state_merge_agent_json "mailImages.up" "$MIG_LAST_JSON"
  local running dkim
  running="$(mig_json_value "$MIG_LAST_JSON" running 0)"
  dkim="$(mig_json_value "$MIG_LAST_JSON" dkimPrivateKeys 0)"
  mig_state_set mailImages.dkimPrivateKeys "$dkim"
  mig_phase mail-images ok "containers=${running} dkimKeys=${dkim}"
  mig_notice "mail stack is up on the destination (${running} containers, ${dkim} DKIM key(s))"
}

phase_hold() {
  CURRENT_PHASE="hold"
  require_phase_ok sync "the destination has to hold the final snapshot first"
  require_confirm_any "closes the destination to visitors" COPY SYNC

  local minutes="${FREEZE_MINUTES:-180}" open_at="${OPEN_AT:-}"
  if [ -n "$open_at" ]; then
    local open_epoch now_epoch
    open_epoch="$(date -d "$open_at" +%s 2>/dev/null)" || open_epoch=""
    now_epoch="$(date +%s)"
    if [ -n "$open_epoch" ] && [ "$open_epoch" -gt "$now_epoch" ]; then
      minutes=$(( (open_epoch - now_epoch + 59) / 60 ))
    else
      mig_warn "open_at '${open_at}' is not in the future; closing for ${minutes} minutes instead"
    fi
  fi
  mig_run_agent dest freeze on --minutes "$minutes" --operation-id "$OPERATION_ID" \
    || mig_fail "the destination could not be put behind the holding page"
  mig_state_merge_agent_json hold "$MIG_LAST_JSON"
  mig_state_set hold.minutes "$minutes"
  mig_state_set hold.openAt "$open_at"
  mig_phase hold ok "destination closed for ${minutes} minutes; opens at ${open_at:-manual}"
  mig_notice "destination is holding: visitors see the maintenance page until ${open_at:-it is opened by hand}"
}

phase_transfer_bench() {
  CURRENT_PHASE="transfer-bench"
  require_phase_ok prepare "the destination has to exist first"
  local app_bundle app_sha
  app_bundle="$(fact backup.appBundle)"
  app_sha="$(fact backup.appBundleSha256)"
  [ -n "$app_bundle" ] && [ -n "$app_sha" ] || mig_fail "no bundle recorded yet; run backup first"

  local scratch
  scratch=".bench-$(date -u +%H%M%S).enc"
  local streams="${MIG_TRANSFER_STREAMS:-4}"
  mig_log "── transfer-bench: ${app_bundle} to a scratch name over ${streams} streams"
  local started finished
  started="$(date +%s)"
  mig_transfer_file_parallel "/var/backups/pishkan/${app_bundle}" "/var/lib/pishkan/migration/${scratch}" "$app_sha"
  finished="$(date +%s)"
  local seconds=$(( finished - started ))
  local bytes
  bytes="$(mig_ssh source "sudo -n stat -c %s '/var/backups/pishkan/${app_bundle}'" </dev/null 2>/dev/null | tr -d '\r')"
  mig_ssh dest "sudo -n rm -f '/var/lib/pishkan/migration/${scratch}'" >/dev/null 2>&1 || true

  local rate=0 mbps=0
  [ "$seconds" -gt 0 ] || seconds=1
  rate=$(( ${bytes:-0} / seconds / 1024 ))
  mbps=$(( rate * 8 / 1024 ))
  mig_state_set transferBench.mode "$(fact transfer.lastMode)"
  mig_state_set transferBench.bytes "${bytes:-0}"
  mig_state_set transferBench.seconds "$seconds"
  mig_state_set transferBench.kbPerSecond "$rate"
  mig_state_set transferBench.megabits "$mbps"
  mig_phase transfer-bench ok "mode=$(fact transfer.lastMode) bytes=${bytes:-0} seconds=${seconds} rate=${rate}KB/s"
  mig_notice "bench OK — ${rate} KB/s (~${mbps} Mbit/s); a 95 MiB bundle would take ~$(( 97412 / rate / 60 )) minutes"
}

phase_transfer() {
  CURRENT_PHASE="transfer"
  require_phase_ok backup "create the bundle first"
  require_confirm_any "writes the migration bundle onto the destination server" COPY SYNC

  local tag="${BACKUP_TAG:-$(fact backup.tag)}"
  local app_bundle extra_bundle app_sha extra_sha
  app_bundle="$(fact backup.appBundle)"
  extra_bundle="$(fact backup.extraBundle)"
  app_sha="$(fact backup.appBundleSha256)"
  extra_sha="$(fact backup.extraBundleSha256)"
  [ -n "$app_bundle" ] || mig_fail "no application bundle recorded in the state"
  [ -n "$app_sha" ] || mig_fail "the application bundle checksum is missing from the state"

  mig_log "── transfer: streaming ${tag} bundles to the destination (nothing is stored on the runner)"
  mig_ssh dest "sudo -n install -d -m 0700 /var/lib/pishkan/migration" || mig_fail "could not prepare the migration directory on the destination"

  mig_transfer_file_parallel "/var/backups/pishkan/${app_bundle}" "/var/lib/pishkan/migration/${app_bundle}" "$app_sha"
  mig_state_set transfer.appBundle "$app_bundle"

  if [ -n "$extra_bundle" ] && [ -n "$extra_sha" ]; then
    mig_transfer_file_parallel "/var/lib/pishkan/migration/${extra_bundle}" "/var/lib/pishkan/migration/${extra_bundle}" "$extra_sha"
    mig_state_set transfer.extraBundle "$extra_bundle"
  fi

  # The manifest that proves the file tree is byte-identical travels with the
  # bundle as a plain digest list (no file content).
  mig_ssh dest "sudo -n sh -c 'test -f /var/lib/pishkan/migration/${app_bundle}'" || mig_fail "the bundle is missing on the destination after transfer"

  mig_log "verifying the bundle is decryptable on the destination"
  mig_run_agent dest verify-bundle --bundle "/var/lib/pishkan/migration/${app_bundle}" --key "$RECOVERY_KEY_PATH" \
    || mig_fail "the bundle does not verify on the destination — refusing to restore from it"
  mig_state_set transfer.verified "true"

  mig_phase transfer ok "bundle=${app_bundle} verified=true"
  mig_notice "transfer OK — bundle ${app_bundle} verified on the destination"
}

# ---------------------------------------------------------------------------
# restore
# ---------------------------------------------------------------------------
phase_restore() {
  CURRENT_PHASE="restore"
  require_phase_ok transfer "transfer the bundle first"
  require_confirm_any "replaces the destination database and files" COPY SYNC

  local app_bundle extra_bundle
  app_bundle="$(fact backup.appBundle)"
  extra_bundle="$(fact backup.extraBundle)"
  mig_log "── restore: replacing the destination data with the verified bundle"

  # The copy's own API writes telemetry into the database every minute. If it is
  # running while the database is replaced, and again while it is compared, the
  # copy reports its own noise as a difference. It stays down until validate has
  # finished with a still database.
  local api_running=no
  if mig_ssh dest "systemctl is-active --quiet pishkan-api" </dev/null 2>/dev/null; then
    api_running=yes
    mig_ssh dest "sudo -n systemctl stop pishkan-api" >/dev/null 2>&1 || true
    sleep 2
    mig_log "destination API stopped so the database stays still from restore to validate"
  fi
  mig_state_set restore.apiStopped "$api_running"

  # Replacing a destination that already holds users needs an explicit approval
  # flag; a first restore into an empty database does not. The agent fails closed
  # on its own when users exist and the flag is absent.
  local previous_env="${MIG_REMOTE_ENV:-}"
  # The workflow passes 'true'; accept the spellings a human might type.
  local allow_existing="0"
  case "$(printf '%s' "${ALLOW_EXISTING_DATA:-0}" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|y) allow_existing="1" ;;
  esac
  if [ "$(fact_bool restore.completed)" = "true" ] || [ "$allow_existing" = "1" ]; then
    MIG_REMOTE_ENV="PISHKAN_ALLOW_EXISTING_DATA=1"
  else
    MIG_REMOTE_ENV=""
  fi
  mig_run_agent dest restore --bundle "/var/lib/pishkan/migration/${app_bundle}" --key "$RECOVERY_KEY_PATH" --operation-id "$OPERATION_ID" \
    || { MIG_REMOTE_ENV="$previous_env"; mig_fail "restoring the bundle on the destination failed"; }
  MIG_REMOTE_ENV="$previous_env"
  mig_state_set restore.existingDataApproved "$allow_existing"
  mig_state_merge_agent_json restore "$MIG_LAST_JSON"
  mig_state_set restore.completed "true"
  mig_state_set restore.finishedAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  if [ -n "$extra_bundle" ]; then
    # The mail stack lives outside install.sh; the destination needs docker first.
    mig_run_agent dest ensure-mail-prereqs \
      || mig_fail "the mail prerequisites could not be prepared on the destination"
    mig_state_merge_agent_json mailPrereqs "$MIG_LAST_JSON"
    mig_log "mail prerequisites: docker=$(mig_json_value "$MIG_LAST_JSON" docker '?') compose=$(mig_json_value "$MIG_LAST_JSON" compose '?')"
    mig_run_agent dest restore-extra --bundle "/var/lib/pishkan/migration/${extra_bundle}" --key "$RECOVERY_KEY_PATH" --operation-id "$OPERATION_ID" \
      || mig_fail "restoring the configuration and quarantine bundle failed"
    mig_state_merge_agent_json restoreExtra "$MIG_LAST_JSON"
  fi

  mig_phase restore ok "bundle=${app_bundle}"
  mig_notice "restore OK — destination database and files replaced from ${app_bundle}"
}

# ---------------------------------------------------------------------------
# validate — compare the destination with what the source recorded
# ---------------------------------------------------------------------------
phase_validate() {
  CURRENT_PHASE="validate"
  require_phase_ok restore "restore first"

  mig_log "── validate: comparing the destination against the recorded source inventory"
  local expect="/var/lib/pishkan/migration/inventory.from-source.tsv"
  local exists
  exists="$(mig_ssh dest "[ -f '$expect' ] && echo yes || echo no" 2>/dev/null | tr -d '\r')" || true
  [ "$exists" = "yes" ] || mig_fail "the recorded source inventory did not arrive with the bundle; re-run the restore phase"

  # The bracket inventory proves the snapshot was consistent; without it (bundles
  # made before this existed) tables written during the snapshot cannot be held
  # to an exact number.
  local before="/var/lib/pishkan/migration/inventory.before-from-source.tsv"
  local has_before args=()
  has_before="$(mig_ssh dest "sudo -n test -f '$before' && echo yes || echo no" </dev/null 2>/dev/null | tr -d '\r')" || true
  [ "$has_before" = "yes" ] && args+=(--before "$before")
  if [ -n "${ACCEPT_DRIFT:-}" ]; then
    mig_log "accepting known drift for: ${ACCEPT_DRIFT}"
    args+=(--accept-drift "$ACCEPT_DRIFT")
  fi

  # A previous run's entries must not be read together with this one's.
  python3 "$MIG_STATE_PY" unset "$MIG_STATE_FILE" verification >/dev/null 2>&1 || true

  # The destination's API is live in test mode and writes its own telemetry rows
  # into the database it just received — comparing a moving database reports the
  # copy's own noise as a mismatch. Stop it for the comparison, always restart it.
  local api_was_running=no
  if mig_ssh dest "systemctl is-active --quiet pishkan-api" </dev/null 2>/dev/null; then
    api_was_running=yes
    mig_state_set verification.apiStoppedByRestore "false"
    mig_ssh dest "sudo -n systemctl stop pishkan-api" >/dev/null 2>&1 || true
    sleep 2
  fi
  mig_state_set verification.apiStoppedForComparison "$api_was_running"

  local rc=0
  mig_run_agent dest verify-data --expect "$expect" --operation-id "$OPERATION_ID" "${args[@]}" || rc=$?
  cp "$MIG_LAST_JSON" "${MIG_WORKDIR}/state-verification.json"
  mig_state_merge_agent_json verification "$MIG_LAST_JSON"

  local mismatches
  mismatches="$(mig_json_value "$MIG_LAST_JSON" verify.mismatches unknown)"
  mig_state_set verification.mismatches "$mismatches"
  mig_state_set verification.at "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  if [ "$api_was_running" = "yes" ] || [ "$(fact_bool restore.apiStopped)" = "true" ]; then
    mig_ssh dest "sudo -n systemctl start pishkan-api" >/dev/null 2>&1 || true
    sleep 3
    for _ in 1 2 3 4 5 6; do
      mig_ssh dest "curl -fsS -m 5 http://127.0.0.1:\$(grep -E '^PORT=' /etc/pishkan/pishkan.env | tail -1 | cut -d= -f2-)/api/health" </dev/null >/dev/null 2>&1 && break
      sleep 2
    done
    mig_log "destination API restarted after the comparison (health: $(mig_ssh dest "curl -fsS -m 5 http://127.0.0.1:4000/api/health" </dev/null 2>/dev/null | cut -c1-40 || echo unknown))"
  fi

  # The accounts, their password hashes, their MFA secrets and the application
  # key must be identical — not merely counted. A fingerprint is only accepted if
  # it is a real md5; "unreadable" on both sides is not a match.
  local vjson="${MIG_WORKDIR}/state-verification.json"
  local sjson="${MIG_WORKDIR}/state-identity-source.json" djson="${MIG_WORKDIR}/state-identity-destination.json"
  mig_run_agent source identity >/dev/null 2>&1 || true
  cp "$MIG_LAST_JSON" "$sjson" 2>/dev/null || : >"$sjson"
  mig_state_merge_agent_json "verification.sourceIdentity" "$sjson"
  mig_run_agent dest identity >/dev/null 2>&1 || true
  cp "$MIG_LAST_JSON" "$djson" 2>/dev/null || : >"$djson"
  mig_state_merge_agent_json "verification.destinationIdentity" "$djson"

  local src_fp dst_fp
  src_fp="$(mig_json_value "$sjson" identity.usersFingerprint unreadable)"
  dst_fp="$(mig_json_value "$djson" identity.usersFingerprint unreadable)"
  local match=false
  case "$src_fp" in
    [0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) [ "$src_fp" = "$dst_fp" ] && match=true ;;
  esac
  mig_state_set verification.usersFingerprintMatch "$match"
  [ "$match" = "true" ] \
    || mig_fail "the accounts on the destination do not match the source (source ${src_fp:0:12}, destination ${dst_fp:0:12}); passwords or MFA secrets would differ" 6
  mig_log "accounts on both hosts: $(mig_json_value "$djson" identity.usersCount '?') users, $(mig_json_value "$djson" identity.staffCount '?') staff, $(mig_json_value "$djson" identity.adminCount '?') admin, fingerprint ${dst_fp:0:12}… equal"

  if [ "$rc" != "0" ]; then
    mig_phase validate failed "mismatches=${mismatches}"
    mig_fail "verification found ${mismatches} mismatch(es); the destination does not match the source snapshot" 6
  fi

  mig_state_set verification.passed "true"
  mig_phase validate ok "tables=$(mig_json_value "$vjson" verify.tablesCompared 0) mismatches=0 accounts=identical"
  mig_notice "validate OK — $(mig_json_value "$MIG_LAST_JSON" verify.tablesCompared 0) tables and the full file manifest match the source snapshot"
}

# ---------------------------------------------------------------------------
# test-mode — no real side effects from the copy
# ---------------------------------------------------------------------------
phase_test_mode() {
  CURRENT_PHASE="test-mode"
  require_phase_ok restore "restore first"
  require_confirm_any "silences outbound SMS, email, payments and chat on the destination" COPY SYNC

  mig_log "── test-mode: muting outbound integrations on the destination copy"
  mig_run_agent dest test-mode on --operation-id "$OPERATION_ID" || mig_fail "could not enable test mode on the destination"
  mig_state_merge_agent_json testMode "$MIG_LAST_JSON"
  mig_run_agent dest health || mig_warn "the destination health probe did not complete"
  mig_state_merge_agent_json destinationHealth "$MIG_LAST_JSON"
  mig_phase test-mode ok "outbound integrations off on the destination"
  mig_notice "test-mode ON — the destination copy will not send SMS, email, chat messages or take payments"
}

# ---------------------------------------------------------------------------
# sync — controlled freeze, final bundle, final restore, re-verify
# ---------------------------------------------------------------------------
phase_sync() {
  CURRENT_PHASE="sync"
  require_phase_ok test-mode "prepare and verify the copy first (test-mode)"
  require_confirm SYNC "briefly freezes the live site and replaces the destination data"

  mig_log "── sync: freezing the source, taking the final snapshot, re-restoring the destination"

  # 1. Hold the public site behind the holding page. Customers keep a clear page,
  #    nothing writes to the source, and the gate reopens by itself if this run
  #    dies while the operator is looking at the outcome.
  local freeze_minutes="${FREEZE_MINUTES:-180}"
  PISHKAN_ROLE=source mig_run_agent source freeze on --minutes "$freeze_minutes" --operation-id "$OPERATION_ID" \
    || mig_fail "could not put the source behind the holding page"
  mig_state_set sync.frozenAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  mig_state_set sync.freezeMinutes "$freeze_minutes"
  mig_notice "source frozen behind the holding page for up to ${freeze_minutes} minutes (reopens automatically)"

  # 2. Let in-flight requests drain before the snapshot so the dump is not taken
  #    while a write transaction is committing.
  sleep 10

  # 3. Final bundle + transfer + restore + verify, reusing the same phases.
  BACKUP_TAG=final phase_backup
  BACKUP_TAG=final phase_transfer
  ALLOW_EXISTING_DATA=1 phase_restore
  phase_validate

  mig_state_set sync.completedAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  mig_phase sync ok "frozen=${freeze_minutes}min final bundle restored and verified"
  mig_notice "sync OK — the destination holds the final snapshot; the source stays frozen until activation"
}

# ---------------------------------------------------------------------------
# dns-check
# ---------------------------------------------------------------------------
phase_dns_check() {
  CURRENT_PHASE="dns-check"
  require_phase_ok sync "run the final sync first"

  local domain
  domain="${DOMAIN:-$(source_domain)}"
  [ -n "$domain" ] || mig_fail "no domain is known for this operation; pass domain=..."
  mig_state_set dns.domain "$domain"

  mig_log "── dns-check: does ${domain} answer from the destination?"
  # The addresses themselves stay out of the public artefacts; the comparison
  # and a masked form are enough to confirm the change without publishing the
  # origin IP behind Cloudflare.
  local resolved dest_live source_live
  resolved="$(getent ahostsv4 "$domain" 2>/dev/null | awk 'NR==1 {print $1}')" || true
  dest_live="$(mig_public_ip dest)"
  source_live="$(mig_public_ip source)"
  mig_state_set dns.resolved "$(printf '%s' "$resolved" | mig_mask_ip)"
  mig_state_set dns.destinationPublicIp "$(printf '%s' "$dest_live" | mig_mask_ip)"
  mig_state_set dns.sourcePublicIp "$(printf '%s' "$source_live" | mig_mask_ip)"

  if [ -z "$resolved" ]; then
    mig_phase dns-check pending "domain does not resolve yet"
    mig_notice "dns-check: ${domain} does not resolve yet — the DNS change has not propagated"
    exit 0
  fi
  # Compare against the live destination address (fetched now, not remembered).
  if [ -n "$dest_live" ] && [ "$resolved" = "$dest_live" ]; then
    mig_state_set dns.pointsToDestination "true"
    # Mail has its own hostname and its own MX target; if only the site moved,
    # mail keeps arriving on the old server.
    local mail_host mail_resolved
    mail_host="$(mig_json_value "${MIG_WORKDIR}/state-inventory.json" mail.hostname 2>/dev/null)" || true
    if [ -z "$mail_host" ]; then mail_host="mail.${domain}"; fi
    mail_resolved="$(getent ahostsv4 "$mail_host" 2>/dev/null | awk 'NR==1 {print $1}')" || true
    mig_state_set dns.mailHost "$mail_host"
    mig_state_set dns.mailResolved "$(printf '%s' "$mail_resolved" | mig_mask_ip)"
    mig_state_set dns.mailPointsToDestination "$([ -n "$mail_resolved" ] && [ "$mail_resolved" = "$dest_live" ] && echo true || echo false)"
    if [ -n "$mail_resolved" ] && [ "$mail_resolved" != "$dest_live" ]; then
      mig_warn "${mail_host} still resolves to $(printf '%s' "$mail_resolved" | mig_mask_ip) — change that record too, or mail keeps arriving on the old server"
    fi
    mig_phase dns-check ok "resolved=$(printf '%s' "$resolved" | mig_mask_ip)"
    mig_notice "dns-check: ${domain} resolves to the destination server"
  elif [ -n "$source_live" ] && [ "$resolved" = "$source_live" ]; then
    mig_state_set dns.pointsToDestination "false"
    mig_phase dns-check pending "still pointing at the source"
    mig_notice "dns-check: ${domain} still resolves to the source — change the A record to the destination IP, then re-run"
  else
    mig_state_set dns.pointsToDestination "unknown"
    mig_phase dns-check pending "resolved=$(printf '%s' "$resolved" | mig_mask_ip) is neither host"
    mig_warn "dns-check: ${domain} resolves to an address that is neither host (Cloudflare proxy or a third party?)"
  fi
}

# ---------------------------------------------------------------------------
# activate
# ---------------------------------------------------------------------------
phase_activate() {
  CURRENT_PHASE="activate"
  require_phase_ok sync "run the final sync first"
  require_confirm ACTIVATE "turns on TLS and real SMS/email/payments on the destination"

  local domain
  domain="${DOMAIN:-$(source_domain)}"
  [ -n "$domain" ] || mig_fail "no domain recorded; activate requires domain=..."

  # Refuse to activate before the domain actually reaches the destination: a
  # certificate request would fail and the copy would stay on HTTP.
  local resolved dest_public
  resolved="$(getent ahostsv4 "$domain" 2>/dev/null | awk 'NR==1 {print $1}')" || true
  dest_public="$(mig_public_ip dest)"
  if [ -n "$dest_public" ] && [ "$resolved" != "$dest_public" ] && [ "$(fact_bool dns.pointsToDestination)" != "true" ]; then
    mig_fail "the domain does not resolve to the destination yet; finish the DNS change, run dns-check, then activate" 7
  fi

  mig_log "── activate: HTTPS on the destination, then real integrations"
  mig_run_agent dest provision --domain "$domain" --email "$ACME_EMAIL" --tls \
    --import-conf "/var/lib/pishkan/migration/deploy.conf.from-source" \
    --operation-id "$OPERATION_ID" \
    || mig_fail "provisioning TLS on the destination failed"
  mig_state_merge_agent_json activation.provision "$MIG_LAST_JSON"

  local cert_days
  cert_days="$(mig_ssh dest "openssl x509 -enddate -noout -in /etc/letsencrypt/live/${domain}/fullchain.pem 2>/dev/null | cut -d= -f2" 2>/dev/null | tr -d '\r')" || true
  if [ -z "$cert_days" ]; then
    # A missing certificate is the difference between a working site and a browser
    # warning; the reason is always in this log.
    local cert_note
    cert_note="$(mig_ssh dest "sudo -n tail -n 12 /var/log/letsencrypt/letsencrypt.log 2>/dev/null | tr '\n' '~'" </dev/null 2>/dev/null | cut -c1-700)"
    mig_state_set activation.certificateNote "${cert_note:-no letsencrypt log}"
    mig_warn "no certificate found for ${domain} after provisioning — HTTPS is not active yet"
  fi
  mig_state_set activation.certificateValidUntil "$cert_days"

  # The application's own record of "where this domain should point" still holds
  # the old server's address (and it holds a Cloudflare token that can act on
  # it): leaving it stale is how a later self-check quietly moves the domain
  # back to France.
  dest_public="$(mig_public_ip dest)"
  if [ -n "$dest_public" ] && [ "$dest_public" != "unknown" ]; then
    mig_run_agent dest set-dns-target --ip "$dest_public" --operation-id "$OPERATION_ID" \
      || mig_warn "the stored DNS target could not be updated; set domain.dns_target_ip by hand in the panel"
    mig_state_merge_agent_json activation.dnsTarget "$MIG_LAST_JSON"
  fi

  # The mail server starts only now: with DNS still on France it could answer for
  # the same domain and split delivery. DKIM keys and mailboxes came with the
  # bundle, so this is a start, not a re-provision.
  mig_run_agent dest mail-up --operation-id "$OPERATION_ID" \
    || mig_fail "the mail stack could not be started on the destination"
  mig_state_merge_agent_json activation.mail "$MIG_LAST_JSON"
  mig_log "mail on the destination: $(mig_json_value "$MIG_LAST_JSON" running 0) containers, dkim keys=$(mig_json_value "$MIG_LAST_JSON" dkimPrivateKeys 0)"

  # Real integrations are enabled only now, on the live destination.
  mig_run_agent dest test-mode off --operation-id "$OPERATION_ID" || mig_fail "could not re-enable integrations on the destination"
  mig_state_set activation.integrationsEnabledAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  # Reopening is a business decision as much as a technical one: the destination
  # can hold the holding page until a stated moment and open by itself, so nobody
  # has to be awake at 7 a.m. to remove it.
  if [ -n "${OPEN_AT:-}" ]; then
    local open_epoch now_epoch minutes_left
    open_epoch="$(date -d "$OPEN_AT" +%s 2>/dev/null)" || open_epoch=""
    now_epoch="$(date +%s)"
    if [ -z "$open_epoch" ] || [ "$open_epoch" -le "$now_epoch" ]; then
      mig_warn "open_at '${OPEN_AT}' is not a future time with an offset; the destination stays open from now"
    else
      minutes_left=$(( (open_epoch - now_epoch + 59) / 60 ))
      mig_run_agent dest freeze on --minutes "$minutes_left" --operation-id "$OPERATION_ID" \
        || mig_fail "the destination could not be put behind the holding page until ${OPEN_AT}"
      mig_state_merge_agent_json activation.holdUntil "$MIG_LAST_JSON"
      mig_state_set activation.openAt "$OPEN_AT"
      mig_log "the destination will reopen by itself at ${OPEN_AT} (${minutes_left} minutes from now)"
    fi
  fi

  # The source keeps its data and its certificate, but stays closed to writes so
  # a visitor on stale DNS cannot create records the destination will never see.
  mig_run_agent source freeze on --minutes "${SOURCE_HOLD_MINUTES:-10080}" --operation-id "$OPERATION_ID" \
    || mig_warn "the source could not be re-armed behind the holding page — check it by hand"

  mig_phase activate ok "domain=${domain} tls=auto integrations=on source=held"
  mig_notice "activate OK — ${domain} now serves from the destination, integrations enabled"
}

# ---------------------------------------------------------------------------
# verify
# ---------------------------------------------------------------------------
phase_verify() {
  CURRENT_PHASE="verify"
  require_phase_ok activate "activate first"

  local domain
  domain="${DOMAIN:-$(source_domain)}"
  mig_log "── verify: end-to-end checks against the public domain"

  local home api login assets
  home="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://${domain}/" || echo 000)"
  api="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://${domain}/api/health" || echo 000)"
  login="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://${domain}/login" || echo 000)"
  assets="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://${domain}/manifest.webmanifest" || echo 000)"
  mig_state_set verification.public.home "$home"
  mig_state_set verification.public.api "$api"
  mig_state_set verification.public.login "$login"
  mig_state_set verification.public.manifest "$assets"

  # TLS chain validation from a real client, not a local socket.
  local tls_ok="false"
  if curl -fsS --max-time 20 "https://${domain}/api/health" >/dev/null 2>&1; then tls_ok="true"; fi
  mig_state_set verification.public.tls "$tls_ok"

  mig_run_agent dest health || mig_warn "the destination health probe did not complete"
  mig_state_merge_agent_json destinationHealth "$MIG_LAST_JSON"

  # Customer data must be readable through the public API, not just present in
  # the database: the service catalogue is public and proves the DB link works.
  local services
  services="$(curl -s --max-time 20 "https://${domain}/api/public/services" | head -c 200)" || true
  mig_state_set verification.public.servicesReachable "$([ -n "$services" ] && echo true || echo false)"

  local failures=0
  for pair in "home:${home}" "api:${api}" "login:${login}"; do
    case "${pair#*:}" in 200|30*) ;; *) failures=$((failures + 1)) ;; esac
  done
  [ "$tls_ok" = "true" ] || failures=$((failures + 1))
  mig_state_set verification.public.failures "$failures"

  if [ "$failures" -gt 0 ]; then
    mig_phase verify failed "home=${home} api=${api} login=${login} tls=${tls_ok}"
    mig_fail "public verification failed (${failures} check(s)); the source is still intact and frozen" 8
  fi

  mig_phase verify ok "home=${home} api=${api} tls=${tls_ok}"
  mig_notice "verify OK — homepage ${home}, API ${api}, TLS ${tls_ok}"
}

# ---------------------------------------------------------------------------
# rollback
# ---------------------------------------------------------------------------
phase_rollback() {
  CURRENT_PHASE="rollback"
  local mode="${ROLLBACK_MODE:-a}"
  case "$mode" in
    a|b) ;; *) mig_fail "ROLLBACK_MODE must be a (destination has no new data) or b (destination took new data)"; esac
  require_confirm "ROLLBACK-$(printf '%s' "$mode" | tr '[:lower:]' '[:upper:]')" "returns service to the source server"

  mig_log "── rollback (mode ${mode})"

  if [ "$mode" = "a" ]; then
    # Nothing new was written on the destination: reopen the source and let DNS
    # come back. The destination is left untouched (data preserved) and frozen.
    mig_run_agent source freeze off --operation-id "$OPERATION_ID" \
      || mig_fail "could not reopen the source site; run: sudo pishkan maintenance off"
    mig_state_set rollback.mode "a"
    mig_state_set rollback.sourceReopenedAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    mig_phase rollback ok "mode=a source reopened; destination data preserved"
    mig_notice "rollback (mode a) — the source serves again; point DNS back to the source IP. The destination copy is untouched."
    return 0
  fi

  # Mode B: the destination has accepted real writes. Capture them, move them
  # back, and only then reopen the source — never overwrite live destination
  # data with the older source copy.
  mig_warn "mode b: the destination has new data; it will be captured and moved back to the source before the source is reopened"
  require_phase_ok restore "nothing was ever restored; use mode a"

  BACKUP_TAG=rollback phase_backup
  local app_bundle app_sha
  app_bundle="$(fact backup.appBundle)"
  app_sha="$(fact backup.appBundleSha256)"

  # Destination → source (reverse of the initial transfer).
  mig_ssh source "sudo -n install -d -m 0700 /var/lib/pishkan/migration"
  mig_log "streaming the destination snapshot back to the source"
  set +e
  mig_ssh dest "sudo -n cat '/var/lib/pishkan/migration/${app_bundle}'" 2>/dev/null \
    | mig_ssh source "sudo -n sh -c 'cat > \"\$1\" && chmod 0600 \"\$1\"' _ '/var/lib/pishkan/migration/${app_bundle}'"
  set -e
  local src_sha
  src_sha="$(mig_remote_sha source "/var/lib/pishkan/migration/${app_bundle}")"
  [ "$src_sha" = "$app_sha" ] || mig_fail "the reverse transfer checksum does not match"

  mig_ssh source "sudo -n env PISHKAN_ALLOW_EXISTING_DATA=1 bash '${SOURCE_AGENT}' restore --bundle '/var/lib/pishkan/migration/${app_bundle}' --key '${RECOVERY_KEY_PATH}' --operation-id '${OPERATION_ID}'" \
    || mig_fail "restoring the destination snapshot on the source failed; both servers still hold their data"
  mig_run_agent source freeze off --operation-id "$OPERATION_ID" || mig_warn "could not reopen the source; run sudo pishkan maintenance off"
  mig_state_set rollback.mode "b"
  mig_state_set rollback.completedAt "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  mig_phase rollback ok "mode=b destination data moved to the source"
  mig_notice "rollback (mode b) — destination data was restored onto the source and the source serves again; point DNS back"
}


# ---------------------------------------------------------------------------
# diagnose — read the servers' own logs into the operation record (read-only)
#
# The Actions log is not reachable from every environment (it was not reachable
# from the one that built this), and the failure of a long install is written to
# the destination's own log. This phase publishes bounded, redacted tails so a
# failure can be understood and fixed without asking anyone to copy a console.
# ---------------------------------------------------------------------------
phase_diagnose() {
  CURRENT_PHASE="diagnose"
  mig_log "── diagnose: collecting the servers' own logs (read-only)"

  local role
  for role in source dest; do
    mig_run_agent "$role" snapshot-logs --lines 80 >/dev/null 2>&1 || true
    if [ -s "$MIG_LAST_JSON" ]; then
      mig_state_merge_agent_json "diagnostics.${role}" "$MIG_LAST_JSON"
      local f
      for f in install.log install-journal.jsonl deploy-session.log; do
        mig_log "${role} ${f}: $(mig_json_value "$MIG_LAST_JSON" "logFile.${f}" 'not found')"
      done
    fi
  done
  # Whether the destination is working or idle (an install step can be silent
  # for a long time without being stuck).
  mig_run_agent dest health >/dev/null 2>&1 || true
  if [ -s "$MIG_LAST_JSON" ]; then
    mig_state_merge_agent_json "diagnostics.dest.health" "$MIG_LAST_JSON"
  fi

  # What the destination's install session is showing right now.
  mig_run_agent dest logs --tmux pishkan-deploy --lines 120 >/dev/null 2>&1 || true
  if [ -s "$MIG_LAST_JSON" ]; then
    mig_state_merge_agent_json "diagnostics.dest.sessionScreen" "$MIG_LAST_JSON"
  fi

  # The API's own journal: when a service does not come back after a
  # configuration change, this is where the reason is.
  mig_run_agent dest journal --unit pishkan-api --lines 600 \
    --grep 'error|fatal|exception|cannot|EADDR|refused|missing|invalid|ENOENT|not found|unhandled' >/dev/null 2>&1 || true
  if [ -s "$MIG_LAST_JSON" ]; then
    mig_state_merge_agent_json "diagnostics.dest.journal" "$MIG_LAST_JSON"
  fi

  # Privileged primitives on the source, one by one: when a helper command
  # fails with no output, the useful question is which exact step is refused.
  local i=0 line rc out
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    i=$((i + 1))
    rc=0
    # stdin must not come from the heredoc: ssh would swallow the remaining probes.
    out="$(mig_ssh source "$line" </dev/null 2>&1)" || rc=$?
    mig_state_set "diagnostics.source.probe$i" "rc=$rc cmd=$line out=$(printf '%s' "$out" | tr '\n' '~' | cut -c1-200)"
  done <<'PROBES'
id -u
sudo -n id -u
sudo -n sh -c 'echo outer-ok'
sudo -n sh -c 'umask 077; openssl rand -hex 4'
sudo -n sh -c 't=$(mktemp /etc/pishkan/.probe.XXXXXX) && echo made:$(dirname $t) && rm -f $t'
ls -ld /etc/pishkan
sudo -n test -x /usr/local/sbin/pishkan-migrate-remote && echo agent-exec-ok
PROBES

  # Both mail stacks: whether the containers are up is the first thing to know
  # after any snapshot that stopped them, and the last thing before a sync.
  for role in source dest; do
    mig_run_agent "$role" mail-status >/dev/null 2>&1 || true
    if [ -s "$MIG_LAST_JSON" ]; then
      mig_state_merge_agent_json "diagnostics.${role}.mail" "$MIG_LAST_JSON"
      mig_log "${role} mail: $(mig_json_value "$MIG_LAST_JSON" running 0)/$(mig_json_value "$MIG_LAST_JSON" total 0) containers running"
    fi
  done

  # What the world sees on the destination: the certificate that is missing and
  # the request that comes back empty both live in this record.
  mig_run_agent dest web-status >/dev/null 2>&1 || true
  if [ -s "$MIG_LAST_JSON" ]; then
    mig_state_merge_agent_json "diagnostics.dest.web" "$MIG_LAST_JSON"
    mig_log "destination web: nginx=$(mig_json_value "$MIG_LAST_JSON" nginxActive '?') local=$(mig_json_value "$MIG_LAST_JSON" localHttp '?') public=$(mig_json_value "$MIG_LAST_JSON" publicHttp '?')"
  fi

  # Log tables are the one place a copy can silently differ; their bounds say
  # whether rows were pruned or simply never copied.
  for role in source dest; do
    mig_run_agent "$role" sql --query "SELECT count(*) || '|' || COALESCE(min(created_at),'-') || '|' || COALESCE(max(created_at),'-') FROM system_logs" >/dev/null 2>&1 || true
    [ -s "$MIG_LAST_JSON" ] && mig_state_set "diagnostics.${role}.systemLogs" "$(mig_json_value "$MIG_LAST_JSON" sql.value 'unknown')"
  done

  local exit_code
  exit_code="$(mig_ssh_retry dest "cat /var/log/pishkan/deploy-session.exit 2>/dev/null || echo none" | tr -d '\r')" || true
  mig_state_set destination.installSessionAlive "$(mig_ssh_retry dest "tmux has-session -t pishkan-deploy 2>/dev/null && echo yes || echo no" | tr -d '\r')" || true
  mig_state_set destination.installExitCode "${exit_code:-none}"
  mig_phase diagnose ok "logs collected"
  mig_notice "diagnose OK — log tails are in the operation record"
}

# ---------------------------------------------------------------------------
# status
# ---------------------------------------------------------------------------
phase_status() {
  CURRENT_PHASE="status"
  mig_log "── status"
  python3 "$MIG_STATE_PY" summary "$MIG_STATE_FILE"
  mig_phase status ok
}

# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------
run_phase() {
  case "$1" in
    preflight)  phase_preflight ;;
    inventory)  phase_inventory ;;
    assess)     phase_assess ;;
    prepare)    phase_prepare ;;
    backup)     phase_backup ;;
    transfer-bench) phase_transfer_bench ;;
    transfer)   phase_transfer ;;
    restore)    phase_restore ;;
    validate)   phase_validate ;;
    test-mode)  phase_test_mode ;;
    hold)       phase_hold ;;
    tls)        phase_tls ;;
    mail-images) phase_mail_images ;;
    dkim)       phase_dkim ;;
    update)     phase_update ;;
    cors)       phase_cors ;;
    unpin)      phase_unpin ;;
    purge)      phase_purge ;;
    sync)       phase_sync ;;
    dns-check)  phase_dns_check ;;
    activate)   phase_activate ;;
    verify)     phase_verify ;;
    rollback)   phase_rollback ;;
    status)     phase_status ;;
    diagnose)   phase_diagnose ;;
    *) mig_fail "unknown phase '${1}'" 2 ;;
  esac
}

main() {
  bootstrap_operation
  if [ "$PHASE" = "auto" ]; then
    # `auto` is deliberately read-only: it never changes either server.
    phase_preflight
    phase_inventory
    phase_assess
    mig_notice "auto finished (read-only) — review the report, then run the prepare phase with confirm=COPY"
  else
    run_phase "$PHASE"
  fi

  # A human-readable summary is written next to the machine state, so the
  # publish step (which runs even when a phase fails) can commit both.
  local report="${MIG_REPORT_FILE:-${MIG_WORKDIR}/report.md}"
  python3 "$MIG_STATE_PY" summary "$MIG_STATE_FILE" | mig_redact >"$report" || true
  chmod 0644 "$report" 2>/dev/null || true
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -f "$report" ]; then
    cat "$report" >>"$GITHUB_STEP_SUMMARY"
  fi
}

main "$@"
