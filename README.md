# Pishkan migration — operation state

Machine-written by `.github/workflows/copy-to-iran.yml`. One document per
migration operation:

- `state.json` — the durable phase record the workflow resumes from.
- `REPORT.md` — the same record rendered for humans.

It contains phase names, statuses, timestamps, table counts, byte sizes, digests,
the public domain and masked server addresses. It contains no credentials, no
recovery key, no customer record and no file content. Do not commit anything else
to this branch: the workflow force-updates it on every phase.
