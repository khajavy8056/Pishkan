import { Router } from 'express';
import { one } from '../db/index.js';
import { safeErrorText } from '../lib/safe-log.js';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  let dbOk = false;
  try {
    const row = await one<{ c: number }>('SELECT COUNT(*) AS c FROM schema_migrations');
    dbOk = Number(row?.c ?? 0) > 0;
  } catch (err: any) {
    // The raw driver message can embed host/user fragments of DATABASE_URL;
    // the public probe only reports that the check failed, details go to the log.
    console.error('[health] database probe failed:', safeErrorText(err));
  }

  const healthy = dbOk;
  res.status(healthy ? 200 : 503).json({ ok: healthy, status: healthy ? 'ok' : 'degraded', service: 'pishkan' });
});

healthRouter.get('/ready', async (_req, res) => {
  try {
    await one('SELECT 1 AS ok');
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

healthRouter.get('/live', (_req, res) => {
  res.json({ ok: true });
});
