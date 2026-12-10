import { closeDb } from '../db/index.js';
import { writeAudit } from '../modules/audit/service.js';
import { runBackupDrill, type DrillTarget } from '../modules/system/backup-drill.js';

const [target, ...extra] = process.argv.slice(2);
if (!target || !['local', 'sftp', 'ftp', 'gdrive'].includes(target) || extra.length) {
  console.error('Usage: pishkan backup-test local|sftp|ftp|gdrive');
  process.exitCode = 2;
} else {
  try {
    const result = await runBackupDrill(target as DrillTarget, { id: 'system', name: 'Server test' }, async (_progress, message) => console.log(message));
    await writeAudit({ actorName: 'Server console', action: 'backup.drill', entityType: 'backup', entityId: result.backupId,
      after: { target, ok: result.ok, failedSteps: result.steps.filter(step => step.status === 'failed').map(step => step.name) } });
    for (const step of result.steps) console.log(`${step.status === 'done' ? 'OK' : 'ERROR'} ${step.name}: ${step.message}`);
    console.log(result.message);
    if (!result.ok) process.exitCode = 1;
  } catch {
    console.error('Backup drill failed; inspect configuration and server storage.');
    process.exitCode = 1;
  } finally { await closeDb(); }
}
