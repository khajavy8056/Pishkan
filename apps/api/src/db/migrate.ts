import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb, nowIso, type Db } from './index.js';
import { safeErrorText } from '../lib/safe-log.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Migration directory resolution works both from src/ (tsx) and dist/ (compiled). */
export function migrationsDir(): string {
  const candidates = [
    path.resolve(here, '../../migrations'),
    path.resolve(process.cwd(), 'migrations'),
    path.resolve(process.cwd(), 'apps/api/migrations'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  throw new Error(`migration directory not found (looked in: ${candidates.join(', ')})`);
}

/** Ordered, stable list of migration files. */
export function listMigrations(dir = migrationsDir()): { name: string; sql: string; checksum: string }[] {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      return { name: file, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') };
    });
}

export type MigrationResult = { applied: string[]; skipped: string[] };
type MigrationIdentity = { name: string; checksum: string };

/** Reject an incompatible/newer history before running *any* new migration. */
export function validateMigrationHistory(available: MigrationIdentity[], applied: MigrationIdentity[]): void {
  const known = new Map(available.map((migration) => [migration.name, migration.checksum]));
  for (const migration of applied) {
    if (!known.has(migration.name)) {
      throw new Error(`database contains unknown migration ${migration.name}; install a compatible newer application before restoring.`);
    }
    if (known.get(migration.name) !== migration.checksum) {
      throw new Error(`migration ${migration.name} changed after being applied (checksum mismatch). Create a new migration instead of editing an applied one.`);
    }
  }
}

/**
 * Idempotent migration runner. Every migration is recorded with a checksum so
 * that a modified migration is detected instead of silently ignored.
 */
export async function migrate(options: { log?: (msg: string) => void } = {}): Promise<MigrationResult> {
  return migrateDatabase(await getDb(), options);
}

/** Also used on an isolated restore candidate, before any live data is swapped. */
export async function migrateDatabase(db: Db, options: { log?: (msg: string) => void } = {}): Promise<MigrationResult> {
  const log = options.log ?? (() => undefined);
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);

  const appliedRows = await db.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
  const migrations = listMigrations();
  validateMigrationHistory(migrations, appliedRows);
  const appliedMap = new Map(appliedRows.map((r) => [r.name, r.checksum]));
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const migration of migrations) {
    if (appliedMap.has(migration.name)) {
      result.skipped.push(migration.name);
      continue;
    }

    log(`applying ${migration.name}`);
    // SQLite and PostgreSQL both support transactional DDL. A failed additive
    // migration must not leave half-applied ALTERs without a checksum record.
    await db.tx(async connection=>{
      if (!(migration.sql.startsWith('-- @pg-only') && db.driver !== 'postgres')) {
        await connection.exec(migration.sql);
      }
      await connection.run('INSERT INTO schema_migrations (name, checksum, applied_at) VALUES (?, ?, ?)',[migration.name,migration.checksum,nowIso()]);
    });
    result.applied.push(migration.name);
  }

  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate({ log: (m) => console.log(`[migrate] ${m}`) })
    .then((r) => {
      console.log(`[migrate] done. applied=${r.applied.length} skipped=${r.skipped.length}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`[migrate] failed: ${safeErrorText(err)}`);
      process.exit(1);
    });
}
