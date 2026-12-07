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
    await db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    await db.close();
  }
}
