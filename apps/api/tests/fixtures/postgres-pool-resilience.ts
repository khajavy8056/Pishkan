import pg from 'pg';
import { getDb, closeDb, q, run, tx } from '../../src/db/index.js';

// Executed only as a child process against a disposable, explicitly named
// local test database. Never pass production credentials to this fixture.
const url = process.env.PISHKAN_PG_RESILIENCE_URL;
if (!url) throw new Error('Missing test URL');
const parsed = new URL(url);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) || !parsed.pathname.startsWith('/pishkan_resilience_test_')) throw new Error('Refusing non-test database');
const admin = new pg.Client({ connectionString: url, application_name: 'pool-resilience-controller' });
const table = `resilience_probe_${process.pid}`;
await admin.connect();
try {
  await admin.query(`CREATE TABLE ${table} (id INTEGER NOT NULL)`);
  await getDb();
  // The application's connection is released and idle between these calls.
  const pid = (await q<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]!.pid;
  await admin.query('SELECT pg_terminate_backend($1)', [pid]);
  await new Promise(resolve => setTimeout(resolve, 300));
  if ((await q<{ value: number }>('SELECT 42 AS value'))[0]?.value !== 42) throw new Error('Pool did not recover');

  let failed = false;
  try {
    await tx(async () => {
      await run(`INSERT INTO ${table} (id) VALUES (1)`);
      const activePid = (await q<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]!.pid;
      await admin.query('SELECT pg_terminate_backend($1)', [activePid]);
      await new Promise(resolve => setTimeout(resolve, 300));
      // This must fail; the application must not replay or commit partial work.
      await run(`INSERT INTO ${table} (id) VALUES (2)`);
    });
  } catch { failed = true; }
  const count = await admin.query(`SELECT COUNT(*)::integer AS count FROM ${table}`);
  if (!failed || count.rows[0].count !== 0) throw new Error('Transaction was not rolled back');
  let commitFailed = false;
  try {
    await tx(async () => {
      await run(`INSERT INTO ${table} (id) VALUES (3)`);
      const activePid = (await q<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]!.pid;
      await admin.query('SELECT pg_terminate_backend($1)', [activePid]);
      await new Promise(resolve => setTimeout(resolve, 300));
      // Even if the callback does no more queries, COMMIT must fail.
    });
  } catch { commitFailed = true; }
  const countAfterCommit = await admin.query(`SELECT COUNT(*)::integer AS count FROM ${table}`);
  if (!commitFailed || countAfterCommit.rows[0].count !== 0) throw new Error('Disconnected COMMIT falsely succeeded');
  if ((await q<{ value: number }>('SELECT 43 AS value'))[0]?.value !== 43) throw new Error('Pool did not recover after transaction');
  console.log('POOL_RECOVERED_TRANSACTION_ROLLED_BACK');
} finally {
  await closeDb().catch(() => undefined);
  await admin.query(`DROP TABLE IF EXISTS ${table}`).catch(() => undefined);
  await admin.end().catch(() => undefined);
}
