#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pishkan — publish the migration operation state to a branch
#
#   bash scripts/migration/publish-state.sh <state.json> <report.md> [phase]
#
# Why a branch: a workflow run can be cancelled, a runner can die, an operator
# can close the laptop. The state of a partly executed migration must survive
# all of that, and it must be readable by the next run — and by the agent —
# without downloading an Actions log (which is not reachable from every sandbox)
# and without leaving customer data anywhere public.
#
# What is published: phase names, statuses, timestamps, counts, sizes, digests,
# domains and masked addresses. What is never published: credentials, recovery
# keys, connection strings, customer records, file contents, raw server IPs.
# `copy-run.sh` already runs every string through mig_redact before it reaches
# the state file; this script refuses to publish anything that still looks like
# a credential as a second line of defence.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

STATE_FILE="${1:-}"
REPORT_FILE="${2:-}"
PHASE="${3:-update}"

BRANCH="${MIG_STATE_BRANCH:-pishkan-migration-state}"
REPO="${GITHUB_REPOSITORY:-}"
TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}"

say() { printf '%s\n' "$*"; }
warn() { printf '::warning::%s\n' "$*"; }

if [ ! -s "$STATE_FILE" ]; then
  warn "no state file to publish (${STATE_FILE:-unset})"
  exit 0
fi
python3 "$(dirname "${BASH_SOURCE[0]}")/lib/migration-state.py" validate "$STATE_FILE" >/dev/null \
  || { warn "the state file failed validation; refusing to publish it"; exit 1; }

if [ -z "$REPO" ] || [ -z "$TOKEN" ]; then
  warn "GITHUB_REPOSITORY or token is unavailable; the state stays on the runner"
  exit 0
fi

# Second line of defence against a secret reaching a public branch.
if grep -qE 'BEGIN [A-Z ]*PRIVATE KEY|(DB_PASSWORD|APP_ENCRYPTION_KEY|BACKUP_RECOVERY_FILE|VPS_SSH_KEY)[[:space:]]*[:=][[:space:]]*[^" ]|postgres(ql)?://[^"@]*:[^"@]*@' "$STATE_FILE" 2>/dev/null; then
  warn "the state file appears to contain a credential; it was NOT published. Inspect the run log."
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
URL="https://x-access-token:${TOKEN}@github.com/${REPO}.git"

if git clone --quiet --depth 1 --branch "$BRANCH" "$URL" "$WORK/repo" 2>/dev/null; then
  say "state branch ${BRANCH} found"
else
  say "creating state branch ${BRANCH}"
  git init --quiet "$WORK/repo"
  git -C "$WORK/repo" remote add origin "$URL"
  git -C "$WORK/repo" checkout --quiet --orphan "$BRANCH"
fi

install -m 0644 "$STATE_FILE" "$WORK/repo/state.json"
if [ -s "${REPORT_FILE:-}" ]; then
  install -m 0644 "$REPORT_FILE" "$WORK/repo/REPORT.md"
fi
cat >"$WORK/repo/README.md" <<'TXT'
# Pishkan migration — operation state

Machine-written by `.github/workflows/copy-to-iran.yml`. One document per
migration operation:

- `state.json` — the durable phase record the workflow resumes from.
- `REPORT.md` — the same record rendered for humans.

It contains phase names, statuses, timestamps, table counts, byte sizes, digests,
the public domain and masked server addresses. It contains no credentials, no
recovery key, no customer record and no file content. Do not commit anything else
to this branch: the workflow force-updates it on every phase.
TXT

git -C "$WORK/repo" config user.email "migration@pishkan.invalid"
git -C "$WORK/repo" config user.name "Pishkan migration (automated)"
git -C "$WORK/repo" add -A >/dev/null 2>&1 || true
if git -C "$WORK/repo" diff --cached --quiet 2>/dev/null; then
  say "state unchanged; nothing to publish"
  exit 0
fi
git -C "$WORK/repo" commit --quiet -m "migration state: ${PHASE} $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
# Forced on purpose: this branch is a single-operation document and a merge
# conflict would hide the newest state from the next run.
if git -C "$WORK/repo" push --quiet --force origin "HEAD:${BRANCH}" 2>/dev/null; then
  say "state published to ${BRANCH}"
else
  warn "pushing the state branch failed; the run's state stays on the runner only"
  exit 1
fi
