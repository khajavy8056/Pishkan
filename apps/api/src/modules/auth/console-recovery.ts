import { one, run, nowIso, tx } from '../../db/index.js';
import { writeAudit } from '../audit/service.js';
import { badRequest } from '../../http/errors.js';

/** Break-glass operation. Its only caller must require an interactive root shell. */
export async function resetSuperAdminMfaFromConsole(username: string) {
  const user = await one<{ id: string; username: string }>(
    "SELECT u.id, u.username FROM users u JOIN roles r ON r.id = u.role_id WHERE LOWER(u.username) = ? AND u.kind = 'admin' AND u.status = 'active' AND r.code = 'super_admin'",
    [username.trim().toLowerCase()],
  );
  if (!user) throw badRequest('Active super-admin not found.');
  await tx(async () => {
    await run('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_generation = mfa_generation + 1, mfa_deferrals = 5, updated_at = ? WHERE id = ?', [nowIso(), user.id]);
    await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [nowIso(), user.id]);
    await writeAudit({ actorId: 'system', actorName: 'CLI (server console)', action: 'auth.mfa_reset_cli', entityType: 'user', entityId: user.id, after: { username: user.username } });
  });
  return user.username;
}
