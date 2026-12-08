import { safeErrorText } from '../lib/safe-log.js';
import { closeDb } from '../db/index.js';
import { resetSuperAdminMfaFromConsole } from '../modules/auth/console-recovery.js';

const username = process.argv[2];
if (!username || process.argv.length !== 3) {
  console.error('A single super-admin username is required.');
  process.exit(1);
}
try {
  const reset = await resetSuperAdminMfaFromConsole(username);
  console.log(`[mfa] Reset for ${reset}; all sessions revoked. If policy requires MFA, enrollment is mandatory at next login.`);
} catch (error) {
  console.error(`[mfa] Reset failed: ${safeErrorText(error)}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
