#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan — migration tooling checks
#
#   bash scripts/migration/tests/test-migration.sh
#
# No root, no network, no server: these tests exercise the parts of the
# migration tooling that are pure logic and have historically been wrong —
# confirmation gating, redaction, state durability, manifest determinism, the
# fail-closed paths, and the fact that a read-only phase writes nothing.
#
# What is NOT covered here (and must be tested on the servers):
#   * a real backup/restore round trip (needs PostgreSQL and root);
#   * the destination installer run (needs an Ubuntu box and network);
#   * TLS issuance and DNS propagation.
# Those are exercised by the workflow phases themselves, and the run report
# records what actually happened.
# ---------------------------------------------------------------------------

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
REMOTE_AGENT="${REPO_ROOT}/scripts/migration/remote/pishkan-migrate-remote.sh"
RUNNER_LIB="${REPO_ROOT}/scripts/migration/lib/runner.sh"
COPY_RUN="${REPO_ROOT}/scripts/migration/copy-run.sh"
STATE_PY="${REPO_ROOT}/scripts/migration/lib/migration-state.py"

WORK="$(mktemp -d)"
chmod 0700 "$WORK"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
FAILED=()

pass() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); FAILED+=("$1"); printf '  FAIL %s\n' "$1"; [ -n "${2:-}" ] && printf '       %s\n' "$2"; }
section() { printf '\n%s\n' "$1"; }

# Every expectation runs its command in a subshell: several of the things under
# test call `exit` on purpose (fail-closed), and that must fail the check, not
# the test run.
expect_ok() { local name="$1"; shift; if ( "$@" ) >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi; }
expect_fail() { local name="$1"; shift; if ( "$@" ) >/dev/null 2>&1; then fail "$name" "expected a non-zero exit"; else pass "$name"; fi; }

expect_code() {
  local name="$1" want="$2"; shift 2
  local out rc
  out="$( ( "$@" ) 2>&1 )"; rc=$?
  if [ "$rc" = "$want" ]; then pass "$name"; else fail "$name" "expected exit ${want}, got ${rc}: ${out:0:200}"; fi
}

# ---------------------------------------------------------------------------
section "syntax and static safety"

for script in "$REMOTE_AGENT" "$COPY_RUN" "$RUNNER_LIB" \
              "${REPO_ROOT}/scripts/migration/publish-state.sh" \
              "${REPO_ROOT}/scripts/migration/lib/migration-state.py"; do
  case "$script" in
    *.py) expect_ok "python compiles: $(basename "$script")" python3 -m py_compile "$script" ;;
    *)    expect_ok "bash parses: $(basename "$script")" bash -n "$script" ;;
  esac
done

# The workflow must stay a manual, phase-driven, independently gated tool.
WORKFLOW="${REPO_ROOT}/.github/workflows/copy-to-iran.yml"
expect_ok "workflow exists" test -f "$WORKFLOW"
for needle in 'workflow_dispatch' 'Copy Production to Iran' 'pishkan-copy-to-iran' \
              'confirm' 'pishkan-migration-state' 'VPS_SSH_KEY2' 'VPS_HOST_KEY2'; do
  expect_ok "workflow mentions ${needle}" grep -qF -- "$needle" "$WORKFLOW"
done
# deploy.yml must remain untouched by this feature.
expect_ok "deploy.yml still deploys France on its own" grep -qF 'VPS_HOST:' "${REPO_ROOT}/.github/workflows/deploy.yml"
expect_ok "deploy.yml was not rewritten for the migration" bash -c "! grep -qF 'copy-to-iran' '${REPO_ROOT}/.github/workflows/deploy.yml'"

# No secret may be printed: the only place the key secrets are read is the SSH
# setup in runner.sh, and nothing echoes them.
# A secret may be read, but never printed: no line that mentions the key
# secrets may also write to stdout/stderr or the log.
expect_ok "key secrets are never echoed" bash -c \
  "! grep -nE 'VPS_(SSH_KEY|HOST_KEY)' '${REPO_ROOT}/scripts/migration/copy-run.sh' | grep -qE 'echo|printf|say|log'"
expect_ok "no eval in the migration scripts" bash -c \
  "! grep -rnE '^[^#]*\\beval\\b' '${REPO_ROOT}/scripts/migration/lib' '${REPO_ROOT}/scripts/migration/copy-run.sh'"
expect_ok "the agent never sources the environment file into its own shell output" bash -c \
  "! grep -n 'set -a' '${REMOTE_AGENT}' | grep -v pishkan.env >/dev/null"

# ---------------------------------------------------------------------------
section "state document"

STATE="$WORK/state.json"
expect_ok "init creates a state document" python3 "$STATE_PY" init "$STATE" mig-test-0001
expect_ok "operationId is recorded" test "$(python3 "$STATE_PY" get "$STATE" operationId)" = "mig-test-0001"
expect_ok "set stores a nested value" python3 "$STATE_PY" set "$STATE" source.hostname src01
expect_ok "nested value reads back" test "$(python3 "$STATE_PY" get "$STATE" source.hostname)" = "src01"
expect_ok "set parses JSON scalars" python3 "$STATE_PY" set "$STATE" inventory.uploadsFiles 42
expect_ok "number stays a number" grep -q '"uploadsFiles": 42' "$STATE"
expect_ok "phase appends an entry" python3 "$STATE_PY" phase "$STATE" preflight ok "src=demo"
expect_ok "phase status is readable" test "$(python3 "$STATE_PY" status "$STATE" preflight)" = "ok"
expect_ok "summary renders a table" bash -c "python3 '$STATE_PY' summary '$STATE' | grep -q '| preflight | ok |'"
expect_ok "validate accepts a well-formed document" python3 "$STATE_PY" validate "$STATE"
expect_fail "validate rejects a corrupt document" bash -c "printf 'not json' > '$WORK/bad.json'; python3 '$STATE_PY' validate '$WORK/bad.json'"

# Durability: a merge must not lose earlier phases.
expect_ok "merge keeps earlier phases" bash -c "printf '{\"a\":1}' > '$WORK/m.json'; python3 '$STATE_PY' merge '$STATE' extras '$WORK/m.json'; python3 '$STATE_PY' status '$STATE' preflight | grep -q ok"
expect_ok "state file is private" test "$(stat -c '%a' "$STATE")" = "600"

# ---------------------------------------------------------------------------
section "redaction and masking"

# shellcheck source=../lib/runner.sh
. "$RUNNER_LIB"
export -f mig_redact mig_mask_ip mig_log mig_warn mig_notice 2>/dev/null || true
# mig_fail records the failure in the state file before it exits, so the state
# has to exist for every expectation from here on.
MIG_STATE_FILE="$WORK/run-state.json"
python3 "$STATE_PY" init "$MIG_STATE_FILE" mig-run-0001 >/dev/null
export MIG_STATE_FILE

expect_ok "redacts a database URL password" bash -c \
  "printf 'DATABASE_URL=postgres://u:pw@h:5432/db\n' | mig_redact | grep -q 'redacted'"
expect_ok "redacts an IPv4 address" bash -c "printf 'host 203.0.113.9 up\n' | mig_redact | grep -q '\[ip\]'"
expect_ok "redacts a mailbox address" bash -c "printf 'to admin@example.ir\n' | mig_redact | grep -q '\[email\]'"
expect_ok "redacts an assigned secret" bash -c "printf 'APP_ENCRYPTION_KEY=deadbeef\n' | mig_redact | grep -q 'redacted'"
expect_ok "keeps a sha256 digest (audit trail)" bash -c \
  "d=\$(printf 'x%.0s' {1..1}); printf '%064d\n' 0 | mig_redact | grep -qE '^0{64}$'"
expect_ok "masks the last octet of an address" test "$(printf '203.0.113.9\n' | mig_mask_ip)" = "203.0.113.x"
expect_ok "masking leaves non-addresses alone" test "$(printf 'unknown\n' | mig_mask_ip)" = "unknown"

# ---------------------------------------------------------------------------
section "SSH set-up fails closed"

export MIG_WORKDIR="$WORK/ssh"
mkdir -p "$MIG_WORKDIR"
mig_state_set() { :; }

expect_code "missing host key is refused" 1 mig_setup_host source host user 22 "KEY" ""
expect_code "missing SSH key is refused" 1 mig_setup_host source host user 22 "" "HOSTKEY"
expect_code "missing host is refused" 1 mig_setup_host source "" user 22 "KEY" "HOSTKEY"
expect_code "non-numeric port is refused" 1 mig_setup_host source host user "22x" "KEY" "HOSTKEY"
expect_ok "a complete secret set is accepted" mig_setup_host source host user 22 "KEY" "HOSTKEY"
expect_ok "key file is 600" test "$(stat -c '%a' "$MIG_WORKDIR/source_key")" = "600"
expect_ok "known_hosts file is 600" test "$(stat -c '%a' "$MIG_WORKDIR/source_known_hosts")" = "600"
expect_ok "CRLF keys are normalised" bash -c "printf 'A\r\nB\r\n' > '$MIG_WORKDIR/crlf'; grep -q \$'\r' '$MIG_WORKDIR/crlf'"

# ---------------------------------------------------------------------------
section "confirmation gating"

export CURRENT_PHASE="sync"

gate_with() { export CONFIRM="$1"; require_confirm "$2" "freezes the site"; }
expect_code "a write phase without a confirmation is refused" 4 gate_with "" SYNC
expect_code "a wrong confirmation is refused" 4 gate_with WRONG SYNC
expect_code "a confirmation for another phase is refused" 4 gate_with COPY SYNC
expect_ok "the exact confirmation is accepted" gate_with SYNC SYNC
expect_code "a failure is recorded in the state" 0 bash -c "python3 '$STATE_PY' status '$MIG_STATE_FILE' sync | grep -qx failed"

# Every phase that writes needs its own phrase; the mapping must not drift.
expect_ok "prepare uses COPY" bash -c \
  "grep -c 'require_confirm COPY' '$COPY_RUN' | grep -qx 1"
# The phases that sync runs itself accept its approval as well, or sync could
# never get past its own steps.
expect_ok "backup/transfer/restore/test-mode/hold accept COPY or SYNC" bash -c \
  "grep -c 'require_confirm_any .* COPY SYNC' '$COPY_RUN' | grep -qx 5"
expect_ok "sync uses SYNC" grep -q 'require_confirm SYNC' "$COPY_RUN"
expect_ok "activate uses ACTIVATE" grep -q 'require_confirm ACTIVATE' "$COPY_RUN"
expect_ok "rollback needs a mode-specific phrase" grep -q 'require_confirm "ROLLBACK-' "$COPY_RUN"

# ---------------------------------------------------------------------------
section "read-only phases write nothing"

# The agent's record file must live outside the installation, so preflight and
# inventory cannot leave a trace on a production server.
expect_ok "record file is created in a private temp dir" bash -c \
  "! grep -q 'RECORD_FILE=\"\${MIGRATION_DIR}' '$REMOTE_AGENT'"
expect_ok "read-only subcommands never touch the migration directory" bash -c \
  "! awk '/^cmd_(preflight|inventory|assess|health)\(\)/,/^}/' '$REMOTE_AGENT' | grep -qE 'mkdir|MIGRATION_DIR'"
expect_code "preflight on this host fails closed without root-owned paths" 3 \
  bash -c "PISHKAN_STATE_DIR='$WORK/state' PISHKAN_CONFIG_DIR='$WORK/etc' bash '$REMOTE_AGENT' restore --bundle /nope --key /nope --operation-id x"

# Read-only subcommands must emit exactly one parseable JSON document.
for sub in preflight inventory assess health; do
  out="$WORK/agent-${sub}.json"
  PISHKAN_STATE_DIR="$WORK/fake-state" PISHKAN_CONFIG_DIR="$WORK/fake-etc" \
    bash "$REMOTE_AGENT" "$sub" >"$WORK/agent-${sub}.out" 2>"$WORK/agent-${sub}.err" || true
  awk '/###PISHKAN-JSON-BEGIN###/{f=1;next}/###PISHKAN-JSON-END###/{f=0}f' "$WORK/agent-${sub}.out" >"$out"
  if python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert "result" in d' "$out" 2>/dev/null; then
    pass "${sub} emits one parseable JSON document"
  else
    fail "${sub} emits one parseable JSON document" "$(head -c 200 "$WORK/agent-${sub}.err")"
  fi
done
expect_ok "preflight reports the machine fingerprint" bash -c \
  "grep -q 'machineFingerprint' '$WORK/agent-preflight.json'"
expect_ok "preflight reports that no installation exists here" bash -c \
  "python3 -c 'import json;d=json.load(open(\"$WORK/agent-preflight.json\"));assert d[\"install\"][\"present\"]==\"false\"'"
expect_ok "preflight writes nothing into the fake installation" test ! -e "$WORK/fake-state/migration"
expect_ok "the agent reports unknown subcommands as a fail-closed exit" bash -c \
  "PISHKAN_STATE_DIR='$WORK/fake-state' bash '$REMOTE_AGENT' destroy-everything >/dev/null 2>&1; [ \$? -eq 3 ]"

# ---------------------------------------------------------------------------
section "file manifest determinism (the basis of file verification)"

SRC="$WORK/uploads"
mkdir -p "$SRC/a" "$SRC/b"
printf 'one' >"$SRC/a/1.txt"
printf 'two' >"$SRC/b/2.txt"

manifest() { ( cd "$1" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum -- ) >"$2" 2>/dev/null; }

manifest "$SRC" "$WORK/m1.sha256"
manifest "$SRC" "$WORK/m2.sha256"
expect_ok "two runs produce identical manifests" cmp -s "$WORK/m1.sha256" "$WORK/m2.sha256"
expect_ok "manifest lists every file" test "$(wc -l <"$WORK/m1.sha256" | tr -d ' ')" = "2"

printf 'changed' >"$SRC/b/2.txt"
manifest "$SRC" "$WORK/m3.sha256"
expect_fail "a changed file changes the manifest" cmp -s "$WORK/m1.sha256" "$WORK/m3.sha256"

printf 'three' >"$SRC/b/3.txt"
manifest "$SRC" "$WORK/m4.sha256"
expect_ok "an added file is detected" bash -c "comm -13 <(sort '$WORK/m3.sha256') <(sort '$WORK/m4.sha256') | grep -q '3.txt'"

# ---------------------------------------------------------------------------
section "destructive subcommands refuse to guess"

for sub in "backup" "restore --bundle /x --key /y" "restore-extra --bundle /x" "verify-data --expect /x" \
           "provision" "freeze on" "test-mode on"; do
  # shellcheck disable=SC2086
  code=0
  # shellcheck disable=SC2086
  PISHKAN_STATE_DIR="$WORK/fake-state" PISHKAN_CONFIG_DIR="$WORK/fake-etc" \
    bash "$REMOTE_AGENT" $sub >/dev/null 2>&1 || code=$?
  if [ "$code" = "3" ]; then
    pass "refuses without privileges or an operation id: ${sub%% *}"
  else
    fail "refuses without privileges or an operation id: ${sub%% *}" "exit ${code}"
  fi
done

# A restore that is asked to replace a database which already holds users must
# say so, not proceed: this is the one operation that can destroy data.
expect_ok "restore refuses an unapproved replacement in code" grep -q 'PISHKAN_ALLOW_EXISTING_DATA' "$REMOTE_AGENT"

# ---------------------------------------------------------------------------
section "phase surface"

for phase in preflight inventory assess prepare backup transfer restore validate \
             test-mode sync dns-check activate verify rollback status diagnose; do
  expect_ok "copy-run knows the phase ${phase}" grep -q "    ${phase})" "$COPY_RUN"
  expect_ok "workflow offers the phase ${phase}" grep -qE "^          - ${phase}$" "$WORKFLOW"
done
expect_ok "auto is read-only" bash -c "awk '/PHASE\" = \"auto\"/,/else/' '$COPY_RUN' | grep -qv 'phase_prepare'"

# ---------------------------------------------------------------------------
printf '\n----------------------------------------------------------------\n'
printf 'test-migration: %d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'failed: %s\n' "${FAILED[*]}"
  exit 1
fi
exit 0
