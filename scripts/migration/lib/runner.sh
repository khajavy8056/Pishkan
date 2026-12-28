#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan migration — runner-side plumbing (sourced, never executed)
#
# Everything that talks to a server lives here, so the phase logic in
# copy-run.sh stays readable and the SSH rules cannot drift between phases:
#
#   * strict host-key verification against a pinned known_hosts entry — no
#     trust-on-first-use, ever;
#   * the server-side agent is uploaded fresh per run and removed afterwards;
#   * its JSON document is extracted here and appended to the state file;
#   * everything written into the state file, the job summary or the public
#     Actions log passes through `mig_redact` first.
# ---------------------------------------------------------------------------

# Deliberately no `set -e` here: this file is sourced both by the phase runner
# (which sets its own strict mode) and by the test harness, and a library that
# silently changes its caller's shell options caused exactly one bug already.

MIG_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG_REMOTE_SCRIPT="${MIG_ROOT}/remote/pishkan-migrate-remote.sh"
MIG_STATE_PY="${MIG_ROOT}/lib/migration-state.py"
MIG_WORKDIR="${MIG_WORKDIR:-}"

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

mig_log()  { printf '[%s] %s\n' "$(date -u '+%H:%M:%SZ')" "$*"; }
mig_warn() { printf '::warning::%s\n' "$*"; }
# A GitHub notice is the only part of a run that is readable through the public
# API without downloading logs, so phase outcomes go through it deliberately.
mig_notice() { printf '::notice::%s\n' "$*"; }
mig_fail() {
  local message="$1" code="${2:-1}"
  MIG_FAILED=1
  # If the server-side agent said why it refused, that reason belongs in the
  # failure message: the Actions log is not always reachable, and a bare
  # "failed" costs an hour of guessing.
  if [ -n "${MIG_LAST_JSON:-}" ] && [ -s "${MIG_LAST_JSON:-}" ]; then
    local detail
    detail="$(python3 "$MIG_STATE_PY" get "$MIG_LAST_JSON" error 2>/dev/null || true)"
    case "$message" in
      *"$detail"*) ;;
      *) [ -n "$detail" ] && message="${message}: ${detail}" ;;
    esac
  fi
  printf '::error::%s\n' "$message" >&2
  mig_phase "${CURRENT_PHASE:-unknown}" failed "$message"
  exit "$code"
}

# Anything derived from a server's output is redacted before it can reach the
# state branch, the step summary or the Actions log. The rules are deliberately
# blunt: a false positive costs a line of diagnostics, a false negative leaks.
mig_redact() {
  # Digests are kept on purpose: they are the audit trail of the transfer and
  # they reveal nothing about the content. Credentials, connection URLs, server
  # addresses and mailbox addresses are removed, because this repository — and
  # therefore its Actions log, step summary and state branch — is public.
  sed -E \
    -e 's#(postgres(ql)?://)[^@[:space:]]*@#\1[redacted]@#Ig' \
    -e 's/\b[0-9]{1,3}(\.[0-9]{1,3}){3}\b/[ip]/g' \
    -e 's#[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}#[email]#g' \
    -e 's/(password|passwd|secret|token|api[_-]?key|private[_-]?key|encryption_key)([[:space:]]*[:=][[:space:]]*)[^[:space:]]+/\1\2[redacted]/Ig'
}

# Server addresses are operational secrets for this deployment, so only the
# network part is ever published; enough to confirm what changed, not enough to
# hand an attacker the origin IP behind Cloudflare.
mig_mask_ip() {
  awk -F. 'NF==4 {printf "%s.%s.%s.x\n", $1, $2, $3; next} {print}' | tr -d '\r'
}

# ---------------------------------------------------------------------------
# State helpers (single writer: migration-state.py)
# ---------------------------------------------------------------------------

mig_state() {
  python3 "$MIG_STATE_PY" "$@"
}

mig_state_set() { mig_state set "$MIG_STATE_FILE" "$1" "${2-}" >/dev/null; }
mig_state_get() { mig_state get "$MIG_STATE_FILE" "$1" 2>/dev/null || true; }

mig_phase() {
  local name="$1" status="$2" detail="${3-}"
  python3 "$MIG_STATE_PY" phase "$MIG_STATE_FILE" "$name" "$status" "$(printf '%s' "$detail" | mig_redact | cut -c1-1500)" >/dev/null
}

mig_phase_status() { mig_state status "$MIG_STATE_FILE" "$1" 2>/dev/null || true; }

# SSH that survives a busy server. A first build pegs the CPU and sshd
# occasionally drops a connection with its own exit code 255; under `set -e`
# that would abort a phase that is perfectly healthy.
mig_ssh_retry() {
  local role="$1"; shift
  local attempt=1 rc=0 out=""
  while [ "$attempt" -le 3 ]; do
    out="$(mig_ssh "$role" "$@" 2>/dev/null)"
    rc=$?
    [ "$rc" = "0" ] && { printf '%s' "$out"; return 0; }
    # 255 is ssh's own transport failure; anything else is the remote command.
    [ "$rc" = "255" ] || { printf '%s' "$out"; return "$rc"; }
    attempt=$((attempt + 1))
    sleep 10
  done
  printf '%s' "$out"
  return "$rc"
}

# The public address of a host, asked from the host itself. Several providers,
# because one of them is routinely unreachable from Iran — a single hard-coded
# endpoint silently produced "unknown" and would have made the DNS check compare
# an address against an empty string.
mig_public_ip() {
  local role="$1"
  mig_ssh "$role" '
    for u in https://www.cloudflare.com/cdn-cgi/trace https://icanhazip.com \
             https://api.ipify.org https://ifconfig.me/ip; do
      out="$(curl -fsS -m 6 "$u" 2>/dev/null | tr -d "\r" || true)"
      case "$u" in */cdn-cgi/trace) out="$(printf "%s\n" "$out" | awk -F= "/^ip=/{print \$2; exit}")" ;; esac
      case "$out" in
        [0-9]*.[0-9]*.[0-9]*.*|[0-9a-fA-F:]*:*) printf "%s" "$out"; exit 0 ;;
      esac
    done
    if command -v dig >/dev/null 2>&1; then
      dig +short +time=4 +tries=1 myip.opendns.com @resolver1.opendns.com 2>/dev/null | head -1 | grep -E "^[0-9]" && exit 0
    fi
    echo unknown
  ' 2>/dev/null | tr -d '\r' | tail -1
}

# ---------------------------------------------------------------------------
# Confirmation gate
#
# Any phase that changes a server must be approved with the phrase that names
# exactly what it does. This lives here (not in the phase script) so the test
# harness enforces the same rule the workflow does.
# ---------------------------------------------------------------------------
require_confirm() {
  local expected="$1" why="$2"
  if [ "${CONFIRM:-}" != "$expected" ]; then
    mig_fail "phase '${PHASE:-unknown}' changes a server (${why}); re-run with confirm=${expected}" 4
  fi
}

# A phase that is also run from inside a bigger one accepts either approval:
# sync passes its own gate, then runs backup, transfer, restore and validate,
# which each ask for the copy approval they would need on their own.
require_confirm_any() {
  local why="$1" wanted
  shift
  for wanted in "$@"; do
    [ "${CONFIRM:-}" = "$wanted" ] && return 0
  done
  mig_fail "phase '${PHASE:-unknown}' changes a server (${why}); re-run with confirm=COPY or confirm=SYNC" 4
}

# ---------------------------------------------------------------------------
# SSH
#
# Each host gets: a private key file, a pinned known_hosts file and an option
# array. `mig_setup_host` fails closed when a secret is missing — a fallback to
# ssh-keyscan (trust-on-first-use) would silently accept an impersonated host,
# which is exactly the failure this migration cannot afford.
# ---------------------------------------------------------------------------

declare -a SOURCE_SSH=() DEST_SSH=()
SOURCE_TARGET=""
DEST_TARGET=""
SOURCE_AGENT=""
DEST_AGENT=""

mig_setup_host() {
  local role="$1" host="$2" user="$3" port="$4" key_material="$5" host_key="$6"
  local prefix
  prefix="$(printf '%s' "$role" | tr '[:lower:]' '[:upper:]')"

  [ -n "$host" ] || mig_fail "${prefix}_HOST secret is empty"
  [ -n "$user" ] || mig_fail "${prefix}_USER secret is empty"
  [ -n "$key_material" ] || mig_fail "${prefix}_SSH_KEY secret is empty"
  [ -n "$host_key" ] || mig_fail "${prefix}_HOST_KEY secret is empty — a pinned host key is required (no trust-on-first-use)"
  [[ "$port" =~ ^[0-9]{1,5}$ ]] || mig_fail "${prefix}_PORT must be numeric (got '${port}')"

  local key_file="${MIG_WORKDIR}/${role}_key"
  local known_file="${MIG_WORKDIR}/${role}_known_hosts"
  ( umask 077; printf '%s\n' "$key_material" >"$key_file" )
  ( umask 077; printf '%s\n' "$host_key" >"$known_file" )
  chmod 600 "$key_file" "$known_file"
  # A key pasted with CRLF line endings is the single most common "invalid
  # format" failure; normalise it here rather than failing with an opaque error.
  if grep -q $'\r' "$key_file"; then
    sed -i 's/\r$//' "$key_file"
    mig_warn "${prefix}_SSH_KEY contained CR characters; normalised before use."
  fi

  local -a options=(
    -i "$key_file"
    -o IdentitiesOnly=yes
    -o StrictHostKeyChecking=yes
    -o "UserKnownHostsFile=${known_file}"
    -o ConnectTimeout=25
    -o ServerAliveInterval=20
    -o ServerAliveCountMax=15
    -o BatchMode=yes
    -p "$port"
  )

  if [ "$role" = "source" ]; then
    SOURCE_SSH=("${options[@]}")
    SOURCE_TARGET="${user}@${host}"
  else
    DEST_SSH=("${options[@]}")
    DEST_TARGET="${user}@${host}"
  fi
}

mig_ssh() {
  # mig_ssh <source|dest> <command...>
  local role="$1"; shift
  if [ "$role" = "source" ]; then
    ssh "${SOURCE_SSH[@]}" "$SOURCE_TARGET" "$@"
  else
    ssh "${DEST_SSH[@]}" "$DEST_TARGET" "$@"
  fi
}

mig_ssh_stdin() {
  # mig_ssh_stdin <source|dest> <stdin-file|-> <command...>
  local role="$1" input="$2"; shift 2
  if [ "$role" = "source" ]; then
    if [ "$input" = "-" ]; then ssh "${SOURCE_SSH[@]}" "$SOURCE_TARGET" "$@"
    else ssh "${SOURCE_SSH[@]}" "$SOURCE_TARGET" "$@" <"$input"; fi
  else
    if [ "$input" = "-" ]; then ssh "${DEST_SSH[@]}" "$DEST_TARGET" "$@"
    else ssh "${DEST_SSH[@]}" "$DEST_TARGET" "$@" <"$input"; fi
  fi
}

# Confirm that the login user can become root non-interactively. Every write
# phase depends on it, and finding out halfway through a restore is too late.
mig_require_root() {
  local role="$1"
  local probe
  probe="$(mig_ssh "$role" 'if [ "$(id -u)" -eq 0 ]; then echo root; elif sudo -n true 2>/dev/null; then echo sudo; else echo none; fi' 2>&1)" || {
    mig_fail "SSH to the ${role} host failed (network, key or host-key mismatch)"
  }
  case "$probe" in
    root|sudo) mig_log "${role}: administrative access confirmed (${probe})" ;;
    *) mig_fail "${role}: the SSH user has no root access and no passwordless sudo" ;;
  esac
  printf '%s' "$probe"
}

# Upload the agent once per run, then run it through sudo.
mig_agent_prepare() {
  local role="$1"
  local path="/tmp/pishkan-migrate-$$.sh"
  mig_ssh_stdin "$role" "$MIG_REMOTE_SCRIPT" "sudo -n install -m 0700 /dev/stdin '$path'" >/dev/null 2>&1 \
    || mig_fail "could not upload the migration agent to the ${role} host"
  # Prove the uploaded copy is exactly what this repository ships.
  local local_sha remote_sha
  local_sha="$(sha256sum "$MIG_REMOTE_SCRIPT" | awk '{print $1}')"
  remote_sha="$(mig_ssh "$role" "sudo -n sha256sum '$path' | awk '{print \$1}'" 2>/dev/null | tr -d '\r')"
  [ "$local_sha" = "$remote_sha" ] || mig_fail "the agent uploaded to the ${role} host does not match the repository copy"
  if [ "$role" = "source" ]; then SOURCE_AGENT="$path"; else DEST_AGENT="$path"; fi
  mig_log "${role}: migration agent uploaded and checksum-verified"
}

mig_agent_cleanup() {
  local role="$1" path="$2"
  [ -n "$path" ] || return 0
  mig_ssh "$role" "sudo -n rm -f '$path'" >/dev/null 2>&1 || true
}

# ---------------------------------------------------------------------------
# Remote execution with JSON extraction
#
# The agent prints human progress plus exactly one JSON document between
# markers. We keep the human part in the run log, extract the JSON into the
# state file, and return the agent's exit code so a fail-closed (3) is
# distinguishable from an ordinary failure (1).
# ---------------------------------------------------------------------------

MIG_LAST_JSON=""
# Set by mig_fail so the ERR trap does not report the same failure twice.
export MIG_FAILED=""

mig_run_agent() {
  local role="$1"; shift
  local agent="$SOURCE_AGENT"
  [ "$role" = "dest" ] && agent="$DEST_AGENT"
  # MIG_REMOTE_ENV carries the few non-secret switches a phase needs on the
  # remote side (e.g. PISHKAN_ALLOW_EXISTING_DATA=1 during a re-run). It is
  # validated so it can never smuggle a shell metacharacter into the command.
  local env_prefix=""
  if [ -n "${MIG_REMOTE_ENV:-}" ]; then
    [[ "$MIG_REMOTE_ENV" =~ ^[A-Z_][A-Z0-9_]*=[A-Za-z0-9_./:-]*$ ]] \
      || mig_fail "MIG_REMOTE_ENV must look like NAME=value (got '${MIG_REMOTE_ENV}')"
    env_prefix="env ${MIG_REMOTE_ENV} "
  fi

  local out="${MIG_WORKDIR}/agent-${role}.out"
  local err="${MIG_WORKDIR}/agent-${role}.err"
  local rc=0

  local -a args=()
  local arg
  for arg in "$@"; do args+=("$(printf '%q' "$arg")"); done

  mig_ssh "$role" "sudo -n ${env_prefix}bash '$agent' ${args[*]}" >"$out" 2>"$err" || rc=$?

  # Human-readable lines (progress, warnings) go to the log, redacted.
  if [ -s "$out" ]; then
    awk -v b='###PISHKAN-JSON-BEGIN###' -v e='###PISHKAN-JSON-END###' '
      $0 == b { inside = 1; next }
      $0 == e { inside = 0; next }
      !inside { print }
    ' "$out" | sed -E 's/^/    /' | mig_redact | head -n 200 || true
  fi
  if [ -s "$err" ]; then
    sed -E 's/^/    ! /' "$err" | mig_redact | head -n 100 || true
  fi

  MIG_LAST_JSON="${MIG_WORKDIR}/agent-${role}.json"
  if awk -v b='###PISHKAN-JSON-BEGIN###' -v e='###PISHKAN-JSON-END###' '
      $0 == b { inside = 1; next }
      $0 == e { inside = 0; next }
      inside { print }
    ' "$out" >"$MIG_LAST_JSON.tmp"; then
    if [ -s "$MIG_LAST_JSON.tmp" ] && python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$MIG_LAST_JSON.tmp" 2>/dev/null; then
      mv "$MIG_LAST_JSON.tmp" "$MIG_LAST_JSON"
    else
      rm -f "$MIG_LAST_JSON.tmp"
      : >"$MIG_LAST_JSON"
    fi
  fi

  return "$rc"
}

# Merge the agent's JSON into the state file under <section>.
mig_state_merge_agent_json() {
  local section="$1" file="${2:-$MIG_LAST_JSON}"
  [ -s "$file" ] || return 0
  python3 "$MIG_STATE_PY" merge "$MIG_STATE_FILE" "$section" "$file" >/dev/null
}

mig_json_value() {
  # mig_json_value <file> <dotted.path> [default]
  local file="$1" dotted="$2" fallback="${3-}"
  [ -s "$file" ] || { printf '%s' "$fallback"; return 0; }
  local value
  value="$(python3 - "$file" "$dotted" <<'PYVALUE'
import json, sys
path = sys.argv[2].split('.')
try:
    node = json.load(open(sys.argv[1], encoding='utf-8'))
    for part in path:
        if isinstance(node, dict) and part in node:
            node = node[part]
        elif isinstance(node, list) and part.isdigit() and int(part) < len(node):
            node = node[int(part)]
        else:
            raise KeyError(part)
    print('' if node is None else node)
except Exception:
    pass
PYVALUE
)"
  printf '%s' "${value:-$fallback}"
}

# ---------------------------------------------------------------------------
# Streaming transfer
#
# The runner is a relay: bytes go source -> ssh -> ssh -> destination and are
# never stored on the runner, so a migration bundle containing customer data
# cannot leak into a runner artifact, a cache or a workspace.
# ---------------------------------------------------------------------------

mig_transfer_file() {
  local remote_path="$1" dest_path="$2" expected_sha="$3"
  mig_log "transferring $(basename "$remote_path") ($(mig_ssh source "sudo -n stat -c %s '$remote_path'" 2>/dev/null | tr -d '\r') bytes, streamed)"

  # A long stream with no output is indistinguishable from a stalled one, so the
  # destination's file size is reported while the bytes are still moving.
  local expected_bytes reporter=""
  expected_bytes="$(mig_ssh source "sudo -n stat -c %s '$remote_path'" </dev/null 2>/dev/null | tr -d '\r')"
  (
    local last=0 size
    while sleep 45; do
      size="$(mig_ssh dest "sudo -n stat -c %s '$dest_path' 2>/dev/null || echo 0" </dev/null 2>/dev/null | tr -d '\r')"
      size="${size:-0}"
      [ "$size" -gt "$last" ] 2>/dev/null || continue
      last="$size"
      mig_log "  … $(basename "$remote_path"): $((size / 1048576)) of $(( ${expected_bytes:-0} / 1048576 )) MiB"
    done
  ) &
  reporter=$!

  local -a pipe_status=()
  set +e
  mig_ssh source "sudo -n cat '$remote_path'" 2>"${MIG_WORKDIR}/transfer-source.err" \
    | mig_ssh dest "sudo -n sh -c 'cat > \"\$1\" && chmod 0600 \"\$1\"' _ '$dest_path'" 2>"${MIG_WORKDIR}/transfer-dest.err"
  pipe_status=("${PIPESTATUS[@]}")
  set -e
  [ -n "$reporter" ] && kill "$reporter" 2>/dev/null || true

  if [ "${pipe_status[0]}" != "0" ]; then
    mig_fail "reading $(basename "$remote_path") on the source host failed"
  fi
  if [ "${pipe_status[1]}" != "0" ]; then
    mig_fail "writing $(basename "$remote_path") on the destination host failed (disk full?)"
  fi

  local remote_sha
  remote_sha="$(mig_ssh dest "sudo -n sha256sum '$dest_path' | awk '{print \$1}'" 2>/dev/null | tr -d '\r')"
  [ -n "$remote_sha" ] || mig_fail "could not checksum the transferred bundle on the destination"
  [ "$remote_sha" = "$expected_sha" ] || mig_fail "the transferred bundle does not match the source checksum"
  mig_log "transfer verified: sha256 match"
}

mig_remote_sha() {
  local role="$1" path="$2"
  mig_ssh "$role" "sudo -n sha256sum '$path' 2>/dev/null | awk '{print \$1}'" 2>/dev/null | tr -d '\r'
}

# A single stream to the destination ran at ~14 KB/s for 95 MB. Splitting the
# file into byte ranges and sending them over several connections at once is the
# same bytes over the same link, just not serialised; the sha256 comparison at the
# end is what makes it safe, and any failure falls back to the single stream.
mig_transfer_file_parallel() {
  local remote_path="$1" dest_path="$2" expected_sha="$3"
  local streams="${MIG_TRANSFER_STREAMS:-4}"
  local size
  size="$(mig_ssh source "sudo -n stat -c %s '$remote_path'" </dev/null 2>/dev/null | tr -d '\r')"
  case "$size" in
    ''|*[!0-9]*) mig_transfer_file "$remote_path" "$dest_path" "$expected_sha"; return 0 ;;
  esac
  # Small files are not worth four connections; below this the single stream wins.
  if [ "$size" -lt 8388608 ] || [ "$streams" -lt 2 ]; then
    mig_transfer_file "$remote_path" "$dest_path" "$expected_sha"
    return 0
  fi

  local started elapsed rate chunk i
  started="$(date +%s)"
  mig_log "transferring $(basename "$remote_path") ($((size / 1048576)) MiB) over ${streams} parallel streams"
  mig_ssh dest "sudo -n install -d -m 0700 '$(dirname "$dest_path")'" >/dev/null 2>&1 || true
  mig_ssh dest "sudo -n sh -c 'rm -f \"$dest_path\"; truncate -s $size \"$dest_path\"; chmod 0600 \"$dest_path\"'" \
    || { mig_warn "could not prepare the destination file; using a single stream"; mig_transfer_file "$remote_path" "$dest_path" "$expected_sha"; return 0; }

  chunk=$(( (size + streams - 1) / streams ))
  local -a pids=()
  for i in $(seq 0 $((streams - 1))); do
    local skip=$(( i * chunk ))
    local count=$chunk
    [ $(( skip + count )) -gt "$size" ] && count=$(( size - skip ))
    [ "$count" -gt 0 ] || continue
    (
      set +e
      mig_ssh source "sudo -n dd if='$remote_path' bs=64K iflag=skip_bytes,count_bytes skip=$skip count=$count 2>/dev/null" </dev/null 2>/dev/null \
        | mig_ssh dest "sudo -n dd of='$dest_path' bs=64K oflag=seek_bytes seek=$skip conv=notrunc 2>/dev/null" >/dev/null 2>&1
      echo "${PIPESTATUS[0]}:${PIPESTATUS[1]}" >"${MIG_WORKDIR}/stream-$i.status"
    ) &
    pids+=($!)
  done
  for i in "${!pids[@]}"; do wait "${pids[$i]}" 2>/dev/null || true; done

  local failed=0 st
  for i in $(seq 0 $((streams - 1))); do
    st="$(cat "${MIG_WORKDIR}/stream-$i.status" 2>/dev/null || echo "")"
    [ -n "$st" ] || continue
    case "$st" in 0:0) ;; *) failed=1 ;; esac
  done

  local remote_sha
  remote_sha="$(mig_ssh dest "sudo -n sha256sum '$dest_path' | awk '{print \$1}'" </dev/null 2>/dev/null | tr -d '\r')"
  elapsed=$(( $(date +%s) - started ))
  if [ "$failed" = "0" ] && [ "$remote_sha" = "$expected_sha" ]; then
    [ "$elapsed" -gt 0 ] || elapsed=1
    rate=$(( size / elapsed / 1024 ))
    mig_log "transfer verified over ${streams} streams: sha256 match, ${elapsed}s, ~${rate} KB/s"
    mig_state_set transfer.lastMode "parallel-${streams}"
    mig_state_set transfer.lastSeconds "$elapsed"
    return 0
  fi

  mig_warn "the parallel transfer did not verify (failed=${failed}, elapsed=${elapsed}s); falling back to a single stream"
  mig_transfer_file "$remote_path" "$dest_path" "$expected_sha"
  mig_state_set transfer.lastMode "single-fallback"
}
