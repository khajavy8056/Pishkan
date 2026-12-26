/**
 * Test-data cleanup: the plan and the purge behind both the CLI and the admin
 * panel card.
 *
 * The tables to empty are *derived* from the foreign keys rather than written
 * by hand: start from the transactional seeds, keep adding every table that
 * references a table already in the set, and refuse to run when the closure
 * reaches something the allowlist does not cover. That way an unknown
 * dependency shows up as a refusal instead of disappearing.
 *
 * What never moves: users, staff, roles, services, pricing, settings, blog,
 * banners, backups, audit/login history and the numbering counters.
 */
import fsp from 'node:fs/promises';
import { env } from '../../env.js';
import { q, run, tx } from '../../db/index.js';
import { resolveStoragePath } from '../media/service.js';

export type PurgeScope = 'all' | 'financial' | 'files';

const SEEDS_ALL = [
  'requests',
  'payments',
  'custom_requests',
  'wallet_transactions',
  'invoices',
  'ledger_entries',
  'financial_operations',
];

const SEEDS_FINANCIAL = [
  'payments',
  'wallet_transactions',
  'invoices',
  'ledger_entries',
  'financial_operations',
];

const ALLOW = new Set<string>([
  ...SEEDS_ALL,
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

/** Emptied by zeroing a column instead of dropping rows. */
const ZEROED = new Set<string>(['wallets']);

type Fk = { table: string; column: string; target: string };

async function foreignKeys(): Promise<Fk[]> {
  if (env.dbDriver === 'sqlite') {
    const tables = await q<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    const fks: Fk[] = [];
    for (const { name } of tables) {
      const refs = await q<{ table: string; from: string; to: string | null }>(`PRAGMA foreign_key_list(${name})`);
      for (const ref of refs) {
        if (ref.to) fks.push({ table: name, column: ref.from, target: ref.table });
      }
    }
    return fks;
  }
  return q<Fk>(
    `SELECT tc.table_name AS "table", kcu.column_name AS "column", ccu.table_name AS target
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`,
  );
}

function closureOf(seeds: string[], fks: Fk[]): string[] {
  const inSet = new Set(seeds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const fk of fks) {
      if (inSet.has(fk.target) && !inSet.has(fk.table)) { inSet.add(fk.table); grew = true; }
    }
  }
  return [...inSet];
}

/** Children before parents; anything left over is a cycle and is reported. */
function deleteOrder(tableSet: Set<string>, fks: Fk[]): { order: string[]; stuck: string[] } {
  const remaining = new Set(tableSet);
  const order: string[] = [];
  let progressed = true;
  while (remaining.size > 0 && progressed) {
    progressed = false;
    for (const table of [...remaining]) {
      const referenced = fks.some(fk => fk.target === table && fk.table !== table && remaining.has(fk.table));
      if (!referenced) { order.push(table); remaining.delete(table); progressed = true; }
    }
  }
  return { order, stuck: [...remaining] };
}

async function countOf(table: string): Promise<number> {
  const rows = await q<{ c: string | number }>(`SELECT COUNT(*) AS c FROM ${table}`);
  return Number(rows[0]?.c ?? 0);
}

export type PurgePlan = {
  scope: PurgeScope;
  counts: Record<string, number>;
  order: string[];
  blocked: string[];
  cyclic: string[];
  wallets: { count: number; balance: number };
  files: number;
};

export async function planPurge(scope: PurgeScope = 'all'): Promise<PurgePlan> {
  const fks = await foreignKeys();

  if (scope === 'files') {
    const orphans = await orphanFileIds(fks);
    return {
      scope, counts: { files: orphans.length }, order: ['files'], blocked: [], cyclic: [],
      wallets: { count: 0, balance: 0 }, files: orphans.length,
    };
  }

  const seeds = scope === 'financial' ? SEEDS_FINANCIAL : SEEDS_ALL;
  const closure = closureOf(seeds, fks);
  const purged = closure.filter(t => !ZEROED.has(t));
  // `files` is only reachable through the records being removed; the file rows
  // themselves are dealt with after the reference check, so they are not planned
  // as a plain table delete.
  const tables = purged.filter(t => t !== 'files');
  const blocked = tables.filter(t => !ALLOW.has(t));
  const { order, stuck } = deleteOrder(new Set(tables.filter(t => ALLOW.has(t))), fks);

  const counts: Record<string, number> = {};
  for (const table of order) counts[table] = await countOf(table);

  const walletRows = await q<{ c: string | number; total: string | number | null }>(
    'SELECT COUNT(*) AS c, COALESCE(SUM(balance), 0) AS total FROM wallets',
  );

  return {
    scope,
    counts,
    order,
    blocked,
    cyclic: stuck,
    wallets: { count: Number(walletRows[0]?.c ?? 0), balance: Number(walletRows[0]?.total ?? 0) },
    files: (await collectFileIds(fks, order)).length,
  };
}

async function collectFileIds(fks: Fk[], tables: string[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const fk of fks.filter(f => f.target === 'files' && tables.includes(f.table))) {
    const rows = await q<{ id: string }>(
      `SELECT DISTINCT ${fk.column} AS id FROM ${fk.table} WHERE ${fk.column} IS NOT NULL`,
    );
    for (const row of rows) ids.add(row.id);
  }
  return [...ids];
}

/** Files no row anywhere points at, and that are not published site assets. */
async function orphanFileIds(fks: Fk[]): Promise<string[]> {
  const refs = fks.filter(f => f.target === 'files');
  const candidates = await q<{ id: string }>('SELECT id FROM files WHERE is_public = 0');
  const orphans: string[] = [];
  for (const { id } of candidates) {
    let used = false;
    for (const ref of refs) {
      const hit = await q<{ one: number }>(`SELECT 1 AS one FROM ${ref.table} WHERE ${ref.column} = ? LIMIT 1`, [id]);
      if (hit.length) { used = true; break; }
    }
    if (!used) orphans.push(id);
  }
  return orphans;
}

export type PurgeReport = {
  scope: PurgeScope;
  deleted: Record<string, number>;
  filesDeleted: number;
  filesKept: number;
  walletsZeroed: number;
};

export async function runPurge(scope: PurgeScope = 'all'): Promise<PurgeReport> {
  const plan = await planPurge(scope);
  if (plan.blocked.length || plan.cyclic.length) {
    throw new Error(`refusing to purge: ${[...plan.blocked, ...plan.cyclic].join(', ')}`);
  }

  if (scope === 'files') {
    const ids = await orphanFileIds(await foreignKeys());
    let filesDeleted = 0;
    for (const id of ids) {
      const row = await q<{ storage_key: string }>('SELECT storage_key FROM files WHERE id = ?', [id]);
      if (!row[0]) continue;
      try { await fsp.rm(resolveStoragePath(row[0].storage_key), { force: true }); } catch { /* already gone */ }
      await run('DELETE FROM files WHERE id = ?', [id]);
      filesDeleted += 1;
    }
    return { scope, deleted: {}, filesDeleted, filesKept: 0, walletsZeroed: 0 };
  }

  const fks = await foreignKeys();
  const fileIds = await collectFileIds(fks, plan.order);

  await tx(async db => {
    for (const table of plan.order) await db.run(`DELETE FROM ${table}`);
    if (scope === 'all') await db.run('UPDATE wallets SET balance = 0');
  });

  // Attachments: keep anything a surviving row still points at, and anything public.
  const refs = fks.filter(f => f.target === 'files');
  let filesDeleted = 0;
  let filesKept = 0;
  for (const id of fileIds) {
    const row = await q<{ storage_key: string; is_public: number }>(
      'SELECT storage_key, is_public FROM files WHERE id = ?', [id],
    );
    if (!row[0] || row[0].is_public) { filesKept += 1; continue; }
    let used = false;
    for (const ref of refs) {
      const hit = await q<{ one: number }>(`SELECT 1 AS one FROM ${ref.table} WHERE ${ref.column} = ? LIMIT 1`, [id]);
      if (hit.length) { used = true; break; }
    }
    if (used) { filesKept += 1; continue; }
    try { await fsp.rm(resolveStoragePath(row[0].storage_key), { force: true }); } catch { /* already gone */ }
    await run('DELETE FROM files WHERE id = ?', [id]);
    filesDeleted += 1;
  }

  return {
    scope,
    deleted: plan.counts,
    filesDeleted,
    filesKept,
    walletsZeroed: scope === 'all' ? plan.wallets.count : 0,
  };
}

/** Recent requests for the panel list, so the operator sees what "all" means. */
export async function recentRequests(limit = 50): Promise<{
  id: string; code: string | null; title: string | null; status: string | null;
  createdAt: string | null; amount: number | null; customer: string | null;
}[]> {
  const rows = await q<any>(
    `SELECT r.id, r.tracking_code AS code, r.title, r.status, r.created_at AS createdAt,
            r.amount, u.full_name AS customer
       FROM requests r LEFT JOIN users u ON u.id = r.customer_id
      ORDER BY r.created_at DESC LIMIT ${Math.max(1, Math.min(200, limit))}`,
  ).catch(() => []);
  return rows.map(r => ({
    id: r.id,
    code: r.code ?? null,
    title: r.title ?? null,
    status: r.status ?? null,
    createdAt: r.createdAt ?? null,
    amount: r.amount == null ? null : Number(r.amount),
    customer: r.customer ?? null,
  }));
}
