import { Router } from 'express';
import { requireAuth } from '../http/middleware.js';

/**
 * Retired: the test-data cleanup card and its `/test-data*` endpoints were
 * removed at the office's request once the pre-launch purge was finished and
 * verified. The console command (`npm run purge-test`, see
 * src/cli/purge-test-data.ts) remains only for the completed migration tooling;
 * nothing in the panel or the API exposes data deletion anymore.
 */
export const maintenanceRouter = Router();
maintenanceRouter.use(requireAuth);
