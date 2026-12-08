import { createSqliteDb } from '../../db/index.js';
import { migrateDatabase } from '../../db/migrate.js';

/**
 * Work only on a private, disposable copy of a backup. Check its schema and
 * migrate that copy before touching the live database or uploaded files.
 * Never call this with the original backup or the live SQLite file.
 */
export async function prepareSqliteRestoreCandidate(file: string): Promise<void> {
  const db = await createSqliteDb(file);
  try {
    const integrity = await db.query<Record<string, unknown>>('PRAGMA integrity_check');
    if (integrity.length !== 1 || Object.values(integrity[0]!)[0] !== 'ok') throw new Error('Invalid SQLite backup');
    const history = await db.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    if (!history.length) throw new Error('Missing application migration history');
    await migrateDatabase(db);
    await db.query('SELECT COUNT(*) FROM users');
    // A restored snapshot may predate actual push deliveries. In-panel restore
    // does not restart the process, so fence and pause on the private candidate
    // before it can become live, rather than relying on the startup hook.
    const stamp = new Date().toISOString();
    await db.tx(async (transaction) => {
      await transaction.run("UPDATE broadcast_push_jobs SET status = 'paused', web_paused = 1, app_paused = 1, lock_token = NULL, lock_until = NULL, updated_at = ? WHERE status IN ('running', 'paused')", [stamp]);
      await transaction.run(`UPDATE broadcast_push_tasks SET status = 'unknown', updated_at = ? WHERE status = 'sending' AND EXISTS
        (SELECT 1 FROM broadcast_push_jobs WHERE broadcast_push_jobs.request_key = broadcast_push_tasks.request_key AND broadcast_push_jobs.status = 'paused')`, [stamp]);
    });
    await db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    await db.close();
  }
}
