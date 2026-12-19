-- 090: revoke the guard's active AUTO blocks so wrongly caught visitors are
-- free the moment this deploys.
--
-- The guard's per-IP detectors (404/403/429 bursts) fired during a scanner
-- storm and, while the blocks were active, `blockedUntil` responses plus the
-- rate limiter's 429s (which runs ahead of the guard) kept feeding the
-- counters — sliding every expiry and pinning visitors on the public API for
-- hours. The homepage's «مهلت‌های مهم» rail and the popular-services block
-- both read /api/public, so those visitors saw exactly those two sections
-- disappear while the page itself kept rendering.
--
-- detectors.ts no longer counts responses from an already-blocked IP, so this
-- cannot recur; this migration clears whatever is stuck right now:
--   * only rows the guard itself issued (`created_by = 'guard'`);
--   * manual blocks placed by an administrator are left untouched;
--   * a real scanner simply crosses its threshold again and is re-blocked on
--     its own IP within one window — correct behaviour, now without lock-in.
UPDATE guard_blocks
   SET revoked_at = CAST(CURRENT_TIMESTAMP AS TEXT),
       revoked_by = 'migration-090'
 WHERE revoked_at IS NULL
   AND created_by = 'guard';
