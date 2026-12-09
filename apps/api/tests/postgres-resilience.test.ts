import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { installPostgresConnectionErrorHandlers } from '../src/db/index.js';

afterEach(() => vi.restoreAllMocks());

describe('PostgreSQL connection resilience', () => {
  it('handles idle and checked-out errors without printing connection credentials or SQL', () => {
    const pool = new EventEmitter();
    const client = new EventEmitter();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    installPostgresConnectionErrorHandlers(pool as Pool);
    pool.emit('connect', client);
    pool.emit('acquire', client);
    const error = Object.assign(new Error('database password=secret sql=private'), { code: 'ECONNRESET' });
    expect(() => client.emit('error', error)).not.toThrow();
    pool.emit('release', null, client);
    expect(() => pool.emit('error', error, client)).not.toThrow();
    const text = log.mock.calls.flat().join(' ');
    expect(text).toContain('ECONNRESET');
    expect(text).toContain('active');
    expect(text).toContain('idle');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('private');
    expect(log).toHaveBeenCalledTimes(2);
  });

  it.skipIf(!process.env.PISHKAN_PG_RESILIENCE_URL)('survives real idle and transaction disconnects without replaying writes', async () => {
    const url = process.env.PISHKAN_PG_RESILIENCE_URL!;
    const parsed = new URL(url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) || !parsed.pathname.startsWith('/pishkan_resilience_test_')) throw new Error('This test requires a disposable local database');
    const script = fileURLToPath(new URL('./fixtures/postgres-pool-resilience.ts', import.meta.url));
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', script], { env: { ...process.env, DB_DRIVER: 'postgres', DATABASE_URL: url, NODE_ENV: 'test' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += String(chunk); });
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Child timed out')); }, 30_000);
      child.on('error', reject);
      child.on('close', status => { clearTimeout(timeout); resolve({ status, stdout, stderr }); });
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('POOL_RECOVERED_TRANSACTION_ROLLED_BACK');
    expect(result.stderr).toContain('PostgreSQL idle connection lost');
    expect(result.stderr).toContain('PostgreSQL active connection lost');
    expect(result.stderr).not.toContain(url);
  }, 40_000);
});
