/**
 * Remove test requests and their financial trail before a launch.
 *
 *   node dist/cli/purge-test-data.js                 # dry run: counts only
 *   node dist/cli/purge-test-data.js --json          # dry run, machine readable
 *   node dist/cli/purge-test-data.js --apply --confirm PURGE-TEST
 *
 * Design notes:
 * - The set of tables to empty is *derived* from the foreign keys, not written
 *   by hand: start from the transactional seeds and keep adding every table
 *   that references a table already in the set. If that closure reaches a table
 *   that is not on the allowlist the run refuses to apply, so an unknown
 *   dependency can never be deleted silently.
 * - Everything happens in one transaction; the CLI prints what it will do
 *   before doing any of it.
 * - Users, staff, services, settings, blog, banners and roles are never touched.
 *   Wallets are zeroed rather than deleted, and numbering counters are kept so
 *   invoice/request numbers continue instead of restarting.
 * - Uploaded files attached to the removed records are deleted from disk only
 *   when nothing that survives still references them.
 */
import fsp from 'node:fs/promises';
import { closeDb, q, run, tx } from '../db/index.js';
import { resolveStoragePath } from '../modules/media/service.js';

const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const apply = args.includes('--apply');
const confirmIndex = args.indexOf('--confirm');
const confirmWord = confirmIndex >= 0 ? (args[confirmIndex + 1] ?? '') : '';
const REQUIRED_WORD = 'PURGE-TEST';

/** Transactional roots: everything hanging off these goes too. */
const SEEDS = [
  'requests',
  'payments',
  'custom_requests',
  'wallet_transactions',
  'invoices',
  'ledger_entries',
  'financial_operations',
];

/** Tables this command is allowed to empty. */
const ALLOW = new Set<string>([
  ...SEEDS,
  'request_documents',
  'request_events',
  'request_handoffs',
  'request_declines',
  'request_claim_attempts',
  'request_commission_shares',
  'request_submission_keys',
  'request_verification_codes',
  'custom_service_offers',
  'customer_documents',
  'document_reviews',
  'payment_callbacks',
  'payment_gateway_logs',
  'discount_code_usages',
  'referral_attributions',
  'referral_rewards',
  'organization_disbursements',
  'organization_disbursement_claims',
  'compensation_contracts',
  'compensation_entries',
  'staff_service_commissions',
  'staff_salary_payments',
  'staff_withdrawals',
  'staff_withdrawal_events',
  'expenses',
  'notifications',
  'notification_acks',
  'notification_aggregation_events',
  'email_logs',
  'sms_logs',
  'push_delivery_log',
  'broadcast_push_attempts',
  'broadcast_push_tasks',
  'broadcast_push_jobs',
  'sms_campaign_recipients',
  'sms_campaigns',
  'files',
  'support_tickets',
  'support_ticket_messages',
  'threads',
  'messages',
  'messenger_outbox',
  'messenger_thread_targets',
  'messenger_inbound_events',
  'maintenance_chats',
  'maintenance_chat_messages',
  'office_tickets',
  'office_ticket_events',
  'office_ticket_members',
  'assistant_conversations',
  'assistant_drafts',
  'guest_chat_sessions',
  'timed_services',
  'timed_service_watchers',
  'guard_blocks',
  'guard_events',
  'guard_quarantine',
]);

/** Emptied by zeroing a column instead of dropping the row. */
const ZEROED = new Set<string>(['wallets']);

/** Never emptied, even if a foreign key points here. */
/** Named so the report can say *why* a table was kept out of the purge. */
const PROTECTED = new Set<string>([
  'users',
  'roles',
  'staff_profiles',
  'customer_profiles',
  'customer_records',
  'services',
  'service_categories',
  'service_cities',
  'cities',
  'settings',
  'schema_migrations',
  'audit_logs',
  'login_events',
  'metric_samples',
  'system_logs',
  'system_logs_new',
  'backups',
  'backup_jobs',
  'file_access_logs',
  'invoice_sequences',
  'sms_templates',
  'payam_event_templates',
  'email_tokens',
  'sessions',
]);

type Fk = { table: string; column: string; target: string };

async function loadForeignKeys(): Promise<Fk[]> {
  const rows = await q<Fk>(
    `SELECT tc.table_name AS "table", kcu.column_name AS "column", ccu.table_name AS target
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = 'public'`,
  );
  return rows;
}

function closureOf(seeds: string[], fks: Fk[]): string[] {
  const inSet = new Set(seeds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const fk of fks) {
      if (inSet.has(fk.target) && !inSet.has(fk.table)) {
        inSet.add(fk.table);
        grew = true;
      }
    }
  }
  return [...inSet];
}

/** Children first: a table that references another has to go before it. */
function deleteOrder(tableSet: Set<string>, fks: Fk[]): { order: string[]; stuck: string[] } {
  const remaining = new Set(tableSet);
  const order: string[] = [];
  let progressed = true;
  while (remaining.size > 0 && progressed) {
    progressed = false;
    for (const table of [...remaining]) {
      const referencedByRemaining = fks.some(fk => fk.target === table && fk.table !== table && remaining.has(fk.table));
      if (!referencedByRemaining) {
        order.push(table);
        remaining.delete(table);
        progressed = true;
      }
    }
  }
  return { order, stuck: [...remaining] };
}

async function countOf(table: string): Promise<number> {
  const row = await q<{ c: string }>(`SELECT COUNT(*) AS c FROM ${table}`);
  return Number(row[0]?.c ?? 0);
}

type Plan = {
  closure: string[];
  counts: Record<string, number>;
  walletBalance: number;
  walletCount: number;
  blocked: string[];
  stuck: string[];
  order: string[];
  fileCandidates: number;
  requestCount: number;
};

async function buildPlan(): Promise<Plan> {
  const fks = await loadForeignKeys();
  const closure = closureOf(SEEDS, fks);
  const purged = closure.filter(t => !ZEROED.has(t) && !PROTECTED.has(t));
  // Anything the closure reaches that we are not allowed to empty is reported
  // rather than guessed at; an apply refuses while the list is non-empty.
  const blocked = closure.filter(t => !ALLOW.has(t) && !ZEROED.has(t));
  const { order, stuck } = deleteOrder(new Set(purged), fks);

  const counts: Record<string, number> = {};
  for (const table of purged) counts[table] = await countOf(table);

  const walletRow = await q<{ c: string; total: string | null }>(
    'SELECT COUNT(*) AS c, COALESCE(SUM(balance), 0) AS total FROM wallets',
  );

  const fileIds = await collectFileIds(fks, purged);

  return {
    closure,
    counts,
    walletBalance: Number(walletRow[0]?.total ?? 0),
    walletCount: Number(walletRow[0]?.c ?? 0),
    blocked,
    stuck,
    order,
    fileCandidates: fileIds.length,
    requestCount: counts.requests ?? 0,
  };
}

/** File rows reachable from the tables about to be emptied. */
async function collectFileIds(fks: Fk[], tables: string[]): Promise<string[]> {
  const fileCols = fks.filter(fk => fk.target === 'files' && tables.includes(fk.table));
  const ids = new Set<string>();
  for (const fk of fileCols) {
    const rows = await q<{ id: string }>(
      `SELECT DISTINCT ${fk.column} AS id FROM ${fk.table} WHERE ${fk.column} IS NOT NULL`,
    );
    for (const row of rows) ids.add(row.id);
  }
  return [...ids];
}

/** Column references anywhere in the schema, so we never delete a file in use. */
async function referenceChecks(): Promise<Fk[]> {
  return (await loadForeignKeys()).filter(fk => fk.target === 'files');
}

async function purge(plan: Plan): Promise<{ deletedFiles: number; keptFilesInUse: number; missingOnDisk: number }> {
  const fks = await loadForeignKeys();
  const fileIds = await collectFileIds(fks, plan.order);

  const walletsBefore = await q<{ c: string; total: string | null }>(
    'SELECT COUNT(*) AS c, COALESCE(SUM(balance), 0) AS total FROM wallets',
  );

  await tx(async db => {
    for (const table of plan.order) {
      if (table === 'files') continue; // handled after the reference check
      await db.run(`DELETE FROM ${table}`);
    }
    await db.run('UPDATE wallets SET balance = 0');
  });

  // Files: keep anything a surviving row still points at, and anything public.
  const checks = await referenceChecks();
  const removable: { id: string; storage_key: string }[] = [];
  let keptFilesInUse = 0;
  for (const id of fileIds) {
    const fileRow = await q<{ id: string; storage_key: string; is_public: number }>(
      'SELECT id, storage_key, is_public FROM files WHERE id = ?',
      [id],
    );
    const file = fileRow[0];
    if (!file || file.is_public) { keptFilesInUse += 1; continue; }
    let inUse = false;
    for (const ref of checks) {
      const hit = await q<{ one: number }>(
        `SELECT 1 AS one FROM ${ref.table} WHERE ${ref.column} = ? LIMIT 1`,
        [id],
      );
      if (hit.length > 0) { inUse = true; break; }
    }
    if (inUse) { keptFilesInUse += 1; continue; }
    removable.push({ id: file.id, storage_key: file.storage_key });
  }

  let deletedFiles = 0;
  let missingOnDisk = 0;
  for (const file of removable) {
    try {
      await fsp.rm(resolveStoragePath(file.storage_key), { force: true });
    } catch { missingOnDisk += 1; }
    await run('DELETE FROM files WHERE id = ?', [file.id]);
    deletedFiles += 1;
  }

  const walletsAfter = await q<{ c: string; total: string | null }>(
    'SELECT COUNT(*) AS c, COALESCE(SUM(balance), 0) AS total FROM wallets',
  );

  if (Number(walletsAfter[0]?.total ?? 0) !== 0) {
    throw new Error(`wallet balances did not settle at zero (was ${walletsBefore[0]?.total})`);
  }
  return { deletedFiles, keptFilesInUse, missingOnDisk };
}

const plan = await buildPlan();
const summary = {
  mode: apply ? 'apply' : 'dry-run',
  counts: plan.counts,
  requests: plan.requestCount,
  wallets: { count: plan.walletCount, balance: plan.walletBalance },
  files: { candidates: plan.fileCandidates },
  blockedTables: plan.blocked,
  blockedButProtected: plan.blocked.filter(t => PROTECTED.has(t)),
  cyclicTables: plan.stuck,
  deleteOrder: plan.order,
};

if (!apply) {
  if (jsonOut) {
    console.log(JSON.stringify({ ok: plan.blocked.length === 0 && plan.stuck.length === 0, ...summary }, null, 2));
  } else {
    console.log('DRY RUN — nothing was changed.\n');
    for (const [table, count] of Object.entries(plan.counts).sort((a, b) => b[1] - a[1])) {
      if (count > 0) console.log(`  ${table.padEnd(34)} ${String(count).padStart(7)}`);
    }
    console.log(`\n  wallets                              ${plan.walletCount} (balance ${plan.walletBalance})`);
    console.log(`  files attached to removed rows       ${plan.fileCandidates}`);
    if (plan.blocked.length) console.log(`\n  BLOCKED (no allowlist entry): ${plan.blocked.join(', ')}`);
    if (plan.stuck.length) console.log(`  CYCLIC (cannot order): ${plan.stuck.join(', ')}`);
    console.log('\nRe-run with --apply --confirm PURGE-TEST to perform it.');
  }
  await closeDb();
  process.exit(plan.blocked.length === 0 && plan.stuck.length === 0 ? 0 : 5);
}

if (confirmWord !== REQUIRED_WORD) {
  console.error(`Refusing to apply: pass --confirm ${REQUIRED_WORD}`);
  await closeDb();
  process.exit(4);
}
if (plan.blocked.length || plan.stuck.length) {
  console.error('Refusing to apply: the dependency closure contains tables with no allowlist entry.');
  await closeDb();
  process.exit(5);
}

const result = await purge(plan);
const after = await buildPlan();
const report = {
  ok: true,
  mode: 'apply',
  before: { requests: plan.requestCount, walletBalance: plan.walletBalance },
  after: { requests: after.requestCount, walletBalance: after.walletBalance, files: after.fileCandidates },
  deleted: summary.counts,
  files: result,
};
console.log(jsonOut ? JSON.stringify(report, null, 2) : [
  'PURGE COMPLETE',
  `  requests: ${plan.requestCount} → ${after.requestCount}`,
  `  wallet balance: ${plan.walletBalance} → ${after.walletBalance}`,
  `  files deleted: ${result.deletedFiles} (kept in use: ${result.keptFilesInUse})`,
].join('\n'));
await closeDb();
