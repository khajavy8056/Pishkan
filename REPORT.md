# Operation mig-20261225T130650Z-69c2a5

- created: 2026-12-25T13:06:50Z
- updated: 2026-12-26T21:24:50Z
- last phase: purge (ok)

| Phase | Status | At | Detail |
| --- | --- | --- | --- |
| preflight | failed | 2026-12-25T13:07:33Z | both SSH endpoints report the SAME machine — the two secret sets point at one host |
| preflight | failed | 2026-12-25T13:09:59Z | no Pishkan installation was found on the source server |
| preflight | ok | 2026-12-25T13:11:59Z | src=79137125492670162907 dst=19451771242670163029 commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b |
| inventory | ok | 2026-12-25T13:13:08Z | db=390945815B uploads=39 files/3080192B |
| assess | failed | 2026-12-25T13:13:32Z | the destination cannot reach the package endpoints the installer needs: ubuntuHttps ubuntuHttp securityUbuntu nodesource. Fix the destination's egress (mirror or proxy) and re-run assess. |
| preflight | ok | 2026-12-25T13:15:28Z | src=79137125492670162907 dst=19451771242670163029 commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b |
| inventory | ok | 2026-12-25T13:16:32Z | db=390962199B state=52 files/70668288B migrations=101 |
| assess | ok | 2026-12-25T13:16:58Z | freeKB=41087452 requiredKB=7643889 |
| preflight | ok | 2026-12-25T13:19:13Z | src=79137125492670162907 dst=19451771242670163029 commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b |
| inventory | ok | 2026-12-25T13:20:13Z | db=391003159B state=52 files/70668288B migrations=101 |
| assess | ok | 2026-12-25T13:20:39Z | freeKB=41087244 requiredKB=7644009 |
| preflight | ok | 2026-12-25T13:24:15Z | src=79137125492670162907 dst=19451771242670163029 commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b |
| inventory | ok | 2026-12-25T13:25:14Z | db=391076887B state=52 files/70668288B migrations=101 |
| assess | ok | 2026-12-25T13:25:43Z | freeKB=41087104 requiredKB=7644225 |
| preflight | ok | 2026-12-25T13:27:43Z | src=79137125492670162907 dst=19451771242670163029 commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b |
| inventory | ok | 2026-12-25T13:28:55Z | db=391093271B state=52 files/70668288B migrations=101 |
| assess | ok | 2026-12-25T13:29:24Z | freeKB=41086872 requiredKB=7644273 |
| preflight | ok | 2026-12-25T13:32:45Z | src=79137125492670162907 dst=19451771242670163029 commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b |
| inventory | ok | 2026-12-25T13:33:48Z | db=391158807B state=52 files/70668288B migrations=101 |
| assess | ok | 2026-12-25T13:34:14Z | freeKB=41086604 requiredKB=7644465 |
| preflight | ok | 2026-12-25T13:42:15Z | src=79137125492670162907 dst=19451771242670163029 commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b |
| prepare | failed | 2026-12-25T14:43:45Z | the installer failed on the destination (exit 1); see the job log for the redacted installer output |
| diagnose | ok | 2026-12-25T14:49:35Z | logs collected |
| diagnose | ok | 2026-12-25T14:51:31Z | logs collected |
| diagnose | ok | 2026-12-25T14:53:30Z | logs collected |
| diagnose | ok | 2026-12-25T14:55:13Z | logs collected |
| prepare | failed | 2026-12-25T14:58:43Z | aborted at line 201 (exit 1) |
| prepare | failed | 2026-12-25T14:58:43Z | aborted at line 393 (exit 1) |
| prepare | failed | 2026-12-25T14:58:43Z | aborted at line 393 (exit 1) |
| prepare | failed | 2026-12-25T17:31:32Z | the installer did not finish within 150 minutes; it may still be running on the destination (tmux: pishkan-deploy). Re-run prepare to continue waiting. |
| prepare | failed | 2026-12-25T17:31:39Z | aborted at line 1 (exit 9) |
| diagnose | ok | 2026-12-25T17:33:23Z | logs collected |
| prepare | failed | 2026-12-25T17:36:43Z | the installer is waiting for input on its terminal ('(e.g. pishkan.example.ir — without https:// and without a path): '), which no detached run can give it. Nothing was changed; re-run prepare (it now passes the domain explicitly). |
| prepare | failed | 2026-12-25T17:50:45Z | provisioning the destination nginx/domain configuration failed |
| prepare | failed | 2026-12-25T18:04:42Z | provisioning the destination nginx/domain configuration failed: no detail recorded |
| prepare | failed | 2026-12-25T18:07:31Z | provisioning the destination nginx/domain configuration failed:  [1mApplying deployment configuration[0m [0;32m✔[0m File: /etc/pishkan/deploy.conf [0;33m![0m deploy.conf: DOMAIN_WWW is still the sample value (www.pishkan.example.ir) and was ignored. Set it to match the real domain. [0;32m✔[0m Domain |
| diagnose | ok | 2026-12-25T18:09:46Z | logs collected |
| diagnose | ok | 2026-12-25T18:15:03Z | logs collected |
| prepare | ok | 2026-12-25T18:18:12Z | commit=27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b version=1.0.1269 domain=takpishkhan.com tls=off api=healthy |
| backup | failed | 2026-12-25T18:20:03Z | creating the migration bundle on the source failed |
| backup | failed | 2026-12-25T18:22:06Z | could not create the recovery key on the source |
| backup | failed | 2026-12-25T18:23:30Z | could not create the recovery key on the source: no output from the remote command |
| diagnose | ok | 2026-12-25T18:25:39Z | logs collected |
| diagnose | ok | 2026-12-25T18:27:30Z | logs collected |
| backup | failed | 2026-12-25T18:28:28Z | could not create the recovery key on the source: created |
| backup | failed | 2026-12-25T18:29:48Z | the recovery key on the two hosts differs; refusing to continue |
| backup | failed | 2026-12-25T18:31:33Z | the recovery key on the two hosts differs; refusing to continue (source e8d3fb35cfeda213af3877f64845f0260092b70d57ecac48072988ec69fb8846, destination e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855, exists=yes) |
| backup | failed | 2026-12-25T18:33:35Z | creating the migration bundle on the source failed: archiving the state directory extras failed |
| backup | failed | 2026-12-25T18:35:09Z | the recovery key on the two hosts differs; refusing to continue (source e8d3fb35cfeda213af3877f64845f0260092b70d57ecac48072988ec69fb8846, destination unreadable, exists=yes) |
| backup | ok | 2026-12-25T18:38:26Z | tag=initial app=pishkan-backup-20261225T183630Z-SL7GtadY.pishkan.enc extra=pishkan-migration-initial-20261225T183808Z.tar.gz.pishkan.enc |
| transfer | ok | 2026-12-25T20:28:32Z | bundle=pishkan-backup-20261225T183630Z-SL7GtadY.pishkan.enc verified=true |
| restore | failed | 2026-12-25T20:29:59Z | restoring the bundle on the destination failed: the destination already contains users; refusing to replace them without explicit approval |
| restore | failed | 2026-12-25T20:31:25Z | restoring the bundle on the destination failed: the destination already contains 1 users that predate its own installation; refusing to replace them without explicit approval |
| restore | failed | 2026-12-25T20:34:10Z | restoring the bundle on the destination failed: the destination already contains 1 users that predate its own installation; refusing to replace them without explicit approval |
| restore | failed | 2026-12-25T20:37:11Z | restoring the configuration and quarantine bundle failed: the mail bundle arrived but docker is not installed on the destination |
| restore | failed | 2026-12-25T20:44:16Z | restoring the configuration and quarantine bundle failed: importing the webmail database failed |
| restore | ok | 2026-12-25T20:48:11Z | bundle=pishkan-backup-20261225T183630Z-SL7GtadY.pishkan.enc |
| validate | failed | 2026-12-25T20:49:52Z | mismatches=7 |
| validate | failed | 2026-12-25T20:49:52Z | verification found 7 mismatch(es); the destination does not match the source snapshot |
| validate | ok | 2026-12-25T20:52:12Z | tables=135 mismatches=0 |
| test-mode | ok | 2026-12-25T20:53:34Z | outbound integrations off on the destination |
| diagnose | ok | 2026-12-25T20:55:40Z | logs collected |
| validate | ok | 2026-12-25T21:18:00Z | tables=0 mismatches=0 |
| validate | ok | 2026-12-25T21:19:39Z | tables=135 mismatches=0 accounts=identical |
| transfer-bench | ok | 2026-12-25T21:26:15Z | mode=parallel-4 bytes=23436061 seconds=292 rate=78KB/s |
| transfer-bench | ok | 2026-12-25T21:27:42Z | mode=parallel-4 bytes=23436061 seconds=26 rate=880KB/s |
| backup | failed | 2026-12-25T21:37:23Z | phase 'sync' changes a server (creates a backup bundle on the production server); re-run with confirm=COPY |
| backup | ok | 2026-12-25T21:43:33Z | tag=final app=pishkan-backup-20261225T214153Z-LMUNZ8xs.pishkan.enc extra=pishkan-migration-final-20261225T214323Z.tar.gz.pishkan.enc |
| transfer | ok | 2026-12-25T21:49:44Z | bundle=pishkan-backup-20261225T214153Z-LMUNZ8xs.pishkan.enc verified=true |
| restore | ok | 2026-12-25T21:51:20Z | bundle=pishkan-backup-20261225T214153Z-LMUNZ8xs.pishkan.enc |
| validate | failed | 2026-12-25T21:51:47Z | mismatches=2 |
| validate | failed | 2026-12-25T21:51:47Z | verification found 2 mismatch(es); the destination does not match the source snapshot |
| validate | failed | 2026-12-25T21:54:29Z | mismatches=3 |
| validate | failed | 2026-12-25T21:54:29Z | verification found 3 mismatch(es); the destination does not match the source snapshot |
| restore | ok | 2026-12-25T21:57:39Z | bundle=pishkan-backup-20261225T214153Z-LMUNZ8xs.pishkan.enc |
| validate | failed | 2026-12-25T21:59:34Z | mismatches=3 |
| validate | failed | 2026-12-25T21:59:34Z | verification found 3 mismatch(es); the destination does not match the source snapshot |
| validate | failed | 2026-12-25T22:02:17Z | mismatches=2 |
| validate | failed | 2026-12-25T22:02:17Z | verification found 2 mismatch(es); the destination does not match the source snapshot |
| diagnose | ok | 2026-12-25T22:04:16Z | logs collected |
| backup | ok | 2026-12-25T22:08:50Z | tag=final app=pishkan-backup-20261225T220700Z-4t2fc3Cz.pishkan.enc extra=pishkan-migration-final-20261225T220839Z.tar.gz.pishkan.enc |
| transfer | ok | 2026-12-25T22:09:48Z | bundle=pishkan-backup-20261225T220700Z-4t2fc3Cz.pishkan.enc verified=true |
| restore | ok | 2026-12-25T22:11:30Z | bundle=pishkan-backup-20261225T220700Z-4t2fc3Cz.pishkan.enc |
| validate | ok | 2026-12-25T22:12:33Z | tables=135 mismatches=0 accounts=identical |
| sync | ok | 2026-12-25T22:12:33Z | frozen=2880min final bundle restored and verified |
| hold | ok | 2026-12-26T14:23:13Z | destination closed for 787 minutes; opens at 2026-12-27T07:00:00+03:30 |
| dns-check | ok | 2026-12-26T15:10:47Z | resolved=194.5.177.x |
| activate | failed | 2026-12-26T15:12:50Z | the mail stack could not be started on the destination: starting the mail stack failed: unknown: failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://production.cloudfront.docker.com/registry-v2/docker/registry/v2/blobs/sha256/06/062dd3c89a008c202193d9fc5f2ce709 |
| activate | failed | 2026-12-26T15:17:49Z | the mail stack could not be started on the destination: starting the mail stack failed: Error response from daemon: failed to resolve reference "docker.io/roundcube/roundcubemail:1.6.x-apache": failed to do request: Head "https://registry-1.docker.io/v2/roundcube/roundcubemail/manifests/1.6.x-apache |
| diagnose | ok | 2026-12-26T15:20:39Z | logs collected |
| diagnose | ok | 2026-12-26T15:33:01Z | logs collected |
| tls | ok | 2026-12-26T15:46:43Z | domain=takpishkhan.com validUntil=unknown https=503 |
| mail-images | failed | 2026-12-26T15:55:10Z | the mail stack did not start on the destination: no DKIM private key found under /opt/pishkan/mail; outgoing mail would fail verification |
| mail-images | ok | 2026-12-26T16:20:53Z | containers=0 dkimKeys=0 |
| dkim | failed | 2026-12-26T17:31:08Z | no public DKIM record was returned |
| activate | ok | 2026-12-26T17:41:17Z | domain=takpishkhan.com tls=auto integrations=on source=held |
| diagnose | ok | 2026-12-26T17:59:32Z | logs collected |
| update | ok | 2026-12-26T18:26:06Z | see updateTry |
| cors | ok | 2026-12-26T18:56:25Z | origins= |
| diagnose | ok | 2026-12-26T18:58:52Z | logs collected |
| cors | ok | 2026-12-26T19:00:19Z | origins= |
| cors | ok | 2026-12-26T19:01:36Z | origins= |
| unpin | ok | 2026-12-26T19:39:25Z | before=none |
| update | ok | 2026-12-26T19:46:53Z | see updateTry |
| purge | failed | 2026-12-26T20:38:17Z | the purge report failed: the purge command exited 5 |
| purge | failed | 2026-12-26T20:39:48Z | the purge reported a problem (rc=3) — see purge.purge.out: the purge command exited 5 |
| purge | ok | 2026-12-26T20:41:21Z | mode=dry-run |
| purge | ok | 2026-12-26T21:21:54Z | probe — see purgeProbe.log |
| purge | failed | 2026-12-26T21:23:19Z | the purge probe failed |
| purge | ok | 2026-12-26T21:24:50Z | probe — see purgeProbe.log |

## Source
- hostname: 79137125492670162907
- machineFingerprint: 6a2e7ad5bec5b236f6a13473251a3dbdd48fcb4ae2663bef26e26c1342f751a0
- osPretty: Ubuntu 24.04.5 LTS
- installVersion: 1.0.1269
- installCommit: 27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b
- domain: takpishkhan.com
- publicIp: 79.137.125.x

## Destination
- hostname: 19451771242670163029
- machineFingerprint: 9d1102344027c2bea36e1e0228e1fdc336e8369f35043d6d41d6a3109284f951
- osPretty: Ubuntu 24.04.5 LTS
- installVersion: 1.0.1269
- installCommit: 27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b
- domain: takpishkhan.com
- publicIp: 194.5.177.x

## Backup
- tag: final
- appBundle: pishkan-backup-20261225T220700Z-4t2fc3Cz.pishkan.enc
- uploadsFiles: 39
- databaseSizeBytes: 396901399
- sourceCommit: 27cdd1c91e7cc8d3e94134244a9bbfc1dbd0b07b

## Verification
- mismatches: 0
