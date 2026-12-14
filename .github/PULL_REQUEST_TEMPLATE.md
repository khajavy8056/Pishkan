## Update policy (required for every code change)

- [ ] I reviewed and updated `deploy/update-policy.json` for this change.
- [ ] The `online` / `maintenance-required` choice has a concrete reason; `online` was not assumed by default.
- [ ] Build and deployment checks run before maintenance is enabled; the updater reports only observed progress.
- [ ] Scheduled-update SHA/manifest and lock are protected under a root-owned path outside API-writable state; only read-only job reports are exposed to the API.

## Focused checks

List the relevant tests/checks run for this change:
