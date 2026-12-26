/**
 * Clear test requests and their financial trail before a launch.
 *
 *   node dist/cli/purge-test-data.js                       # dry run
 *   node dist/cli/purge-test-data.js --apply --confirm PURGE-TEST
 *   node dist/cli/purge-test-data.js --scope financial     # money only
 *   node dist/cli/purge-test-data.js --scope files         # unreferenced uploads
 *
 * The planning and the deletion live in modules/maintenance/test-data.ts, which
 * is the same code the admin panel card calls; this file is the console face.
 */
import { closeDb } from '../db/index.js';
import { planPurge, runPurge, type PurgeScope } from '../modules/maintenance/test-data.js';

const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const apply = args.includes('--apply');
const confirmIndex = args.indexOf('--confirm');
const confirmWord = confirmIndex >= 0 ? (args[confirmIndex + 1] ?? '') : '';
const scopeIndex = args.indexOf('--scope');
const scope = ((scopeIndex >= 0 ? args[scopeIndex + 1] : 'all') ?? 'all') as PurgeScope;
const REQUIRED_WORD = 'PURGE-TEST';

if (!['all', 'financial', 'files'].includes(scope)) {
  console.error(`unknown scope '${scope}' (all | financial | files)`);
  process.exit(2);
}

const plan = await planPurge(scope);
const blocked = [...plan.blocked, ...plan.cyclic];

if (!apply) {
  if (jsonOut) {
    console.log(JSON.stringify({ ok: blocked.length === 0, mode: 'dry-run', ...plan }, null, 2));
  } else {
    console.log(`DRY RUN (${scope}) — nothing was changed.\n`);
    for (const [table, count] of Object.entries(plan.counts).sort((a, b) => b[1] - a[1])) {
      if (count > 0) console.log(`  ${table.padEnd(34)} ${String(count).padStart(7)}`);
    }
    console.log(`\n  wallets                    ${plan.wallets.count} (balance ${plan.wallets.balance})`);
    console.log(`  files attached to removed  ${plan.files}`);
    if (blocked.length) console.log(`\n  BLOCKED: ${blocked.join(', ')}`);
    console.log('\nRe-run with --apply --confirm PURGE-TEST to perform it.');
  }
  await closeDb();
  process.exit(blocked.length === 0 ? 0 : 5);
}

if (confirmWord !== REQUIRED_WORD) {
  console.error(`Refusing to apply: pass --confirm ${REQUIRED_WORD}`);
  await closeDb();
  process.exit(4);
}
if (blocked.length) {
  console.error(`Refusing to apply: ${blocked.join(', ')}`);
  await closeDb();
  process.exit(5);
}

const report = await runPurge(scope);
const after = await planPurge(scope);
console.log(jsonOut ? JSON.stringify({ ok: true, ...report, remaining: after.counts }, null, 2) : [
  `PURGE COMPLETE (${scope})`,
  `  requests remaining: ${after.counts.requests ?? 0}`,
  `  wallet balance remaining: ${after.wallets.balance}`,
  `  files deleted: ${report.filesDeleted} (kept in use: ${report.filesKept})`,
].join('\n'));
await closeDb();
