# Repository guidance for agents and developers

## Update availability policy — required for every change

Before finishing **every code change / release**, explicitly decide whether updating an installed server can happen online or requires the maintenance holding page. Record that decision and its concrete reason in `deploy/update-policy.json` in the same change. Do not rely on a previous change's declaration: review the whole change, then update the policy file and reason even when the answer remains `online`.

- Set `mode` to `online` only after confirming that the change has no incompatible database/schema operation, offline-only data conversion, unsafe live configuration switch, or other requirement to stop customer traffic. The reason must name what was checked and why online activation is safe.
- Set `mode` to `maintenance-required` when the update genuinely needs customer traffic closed, and explain the exact operation and why it cannot safely run online.
- The file must be valid JSON with exactly the required `mode` and non-empty `reason` fields. Missing, malformed, unknown, or incomplete policy is treated as `maintenance-required`; never assume online by default.
- The updater clones the chosen, verified commit and runs dependency installation, API/web builds, and nginx preflight before it opens maintenance. For an `online` policy it does not arm the maintenance gate. For `maintenance-required`, maintenance begins only after those checks and the pre-update backup have succeeded, immediately before the operation that needs it.
- Never use a progress percentage unless it is derived from measured work. The CLI may report the actual current/completed phase without inventing a percentage.

## API restarts

Graceful shutdown must stop accepting new requests, let every active HTTP response finish (including a polite close/reconnect of notification event streams), and close the database only after the active-request count reaches zero. Do not add an exit timer, a `closeAllConnections` fallback, or a finite systemd stop timeout that can kill an in-flight request. If draining cannot be confirmed, leave the service waiting for operator intervention rather than sacrificing the request.

## Update safety checks

Keep the panel's sudoers grant argument-exact and narrow. Scheduled updates must capture the full commit SHA that was reviewed, verify it is still the configured branch tip before scheduling, and run that pinned SHA later; do not pass an arbitrary commit through a wildcard sudoers rule. Keep the schedule manifest and updater lock in a root-owned directory outside the API-writable `STATE_DIR`; expose only group-readable job reports to the API, and never let a root process follow API-controlled symlinks for job or control files. Preserve the immediate update route and `--json` / job-report contracts.

Run the focused tests for the code changed. There is no requirement to run the entire test suite.
