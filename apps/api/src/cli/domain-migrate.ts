import fs from 'node:fs';
import path from 'node:path';
import { closeDb } from '../db/index.js';
import { buildDomainMigrationPreview, applyDomainMigration, normalizeDomain, isValidDomain } from '../modules/domain/migration.js';
import { readDomainMigrationState, writeDomainMigrationState } from '../modules/domain/migration-state.js';
import type { DomainMigrationState } from '../modules/domain/migration-state.js';

function arg(name: string, def = ''): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return def;
  return process.argv[i + 1] ?? def;
}
function has(name: string): boolean { return process.argv.includes(`--${name}`); }

function nowIso() { return new Date().toISOString(); }

const STEPS: Array<[string, string]> = [
  ['backup_settings', 'Backup settings'],
  ['update_settings', 'Update app settings and user emails'],
  ['update_env', 'Update server env/config'],
  ['mail_reset', 'Reset mail server for new domain'],
  ['generate_zone', 'Generate DNS zone file'],
  ['update_nginx', 'Apply web server config'],
  ['wait_dns', 'Wait for new domain DNS/HTTPS'],
  ['finalize', 'Finalize migration'],
];

function ensureSteps(state: DomainMigrationState) {
  const existing = new Set((state.steps || []).map((s) => s.key));
  for (const [key, label] of STEPS) {
    if (!existing.has(key)) (state.steps ||= []).push({ key, label, status: 'pending' });
  }
}
function setStep(state: DomainMigrationState, key: string, status: any, message = '') {
  ensureSteps(state);
  const step = (state.steps || []).find((s) => s.key === key);
  if (step) {
    step.status = status;
    if (message) step.message = message;
    step.at = nowIso();
  }
  const total = state.steps.length || STEPS.length;
  const done = state.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const running = state.steps.filter((s) => s.status === 'running').length;
  state.progressPercent = Math.min(state.status === 'completed' ? 100 : 99, Math.round(((done + 0.5 * running) / total) * 100));
  state.currentStep = key;
}

async function main() {
  const cmd = process.argv[2] || '';
  const stateFile = arg('state-file');
  if (stateFile) process.env.PISHKAN_DOMAIN_MIGRATION_STATE_FILE = stateFile;

  if (cmd === 'init') {
    const newDomain = normalizeDomain(arg('new-domain'));
    const oldDomain = normalizeDomain(arg('old-domain'));
    if (!isValidDomain(newDomain)) throw new Error('invalid_domain');
    const state: DomainMigrationState = {
      status: 'running',
      oldDomain,
      newDomain,
      serverIp: arg('server-ip').trim(),
      mailHost: arg('mail-host').trim() || 'mail',
      zoneFilePath: arg('zone-file').trim() || undefined,
      startedAt: nowIso(),
      updatedAt: nowIso(),
      completedAt: undefined,
      error: undefined,
      currentStep: 'backup_settings',
      progressPercent: 0,
      steps: STEPS.map(([key, label]) => ({ key, label, status: 'pending' })),
    };
    writeDomainMigrationState(state);
    console.log(JSON.stringify({ ok: true, state }));
    return;
  }

  if (cmd === 'set-step') {
    const state = readDomainMigrationState();
    ensureSteps(state);
    setStep(state, arg('key'), arg('status') as any, arg('message'));
    if (arg('status') === 'running') state.status = 'running';
    if (arg('status') === 'failed') { state.status = 'failed'; state.error = arg('message') || 'failed'; }
    writeDomainMigrationState(state);
    console.log(JSON.stringify({ ok: true }));
    return;
  }

  if (cmd === 'set-state') {
    const state = readDomainMigrationState();
    if (arg('status')) state.status = arg('status') as any;
    if (has('error')) state.error = arg('error');
    if (arg('progress')) state.progressPercent = Number(arg('progress'));
    if (arg('current-step')) state.currentStep = arg('current-step');
    if (arg('zone-file')) state.zoneFilePath = arg('zone-file');
    if (state.status === 'completed') { state.completedAt = nowIso(); state.progressPercent = 100; }
    writeDomainMigrationState(state);
    console.log(JSON.stringify({ ok: true }));
    return;
  }

  if (cmd === 'backup') {
    const state = readDomainMigrationState();
    ensureSteps(state);
    setStep(state, 'backup_settings', 'running', 'Backing up current settings');
    writeDomainMigrationState(state);

    const { q } = await import('../db/index.js');
    const rows = await q<{ key: string; value: string | null }>('SELECT key, value FROM settings').catch(() => [] as any[]);
    const backup = { exportedAt: nowIso(), settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) };
    const out = arg('output');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(backup, null, 2), 'utf8');

    setStep(state, 'backup_settings', 'done', `Backup saved: ${out}`);
    writeDomainMigrationState(state);
    console.log(JSON.stringify({ ok: true, output: out, count: rows.length }));
    return;
  }

  if (cmd === 'apply-db') {
    const state = readDomainMigrationState();
    ensureSteps(state);
    setStep(state, 'update_settings', 'running', 'Updating DB settings and user emails');
    writeDomainMigrationState(state);

    const newDomain = normalizeDomain(arg('new-domain') || state.newDomain);
    const serverIp = arg('server-ip') || state.serverIp || '';
    const mailHost = arg('mail-host') || state.mailHost || 'mail';
    const preview = await buildDomainMigrationPreview({
      newDomain,
      serverIp,
      mailHost,
      includeWww: true,
      includeApiSubdomain: false,
      apiSubdomain: 'api',
      dkimTxt: arg('dkim-txt') || '',
      dmarcRua: arg('dmarc-rua') || '',
    });

    if (preview.userEmailConflicts.length > 0) {
      setStep(state, 'update_settings', 'failed', `Email conflicts: ${preview.userEmailConflicts.length}`);
      state.status = 'failed';
      state.error = 'email_conflicts';
      writeDomainMigrationState(state);
      console.log(JSON.stringify({ ok: false, error: 'email_conflicts', conflicts: preview.userEmailConflicts }, null, 2));
      process.exitCode = 3;
      return;
    }

    const result = await applyDomainMigration({
      newDomain,
      serverIp,
      mailHost,
      includeWww: true,
      includeApiSubdomain: false,
      apiSubdomain: 'api',
      dkimTxt: arg('dkim-txt') || '',
      dmarcRua: arg('dmarc-rua') || '',
      confirm: 'APPLY_DOMAIN_MIGRATION',
      rewriteUserEmails: !has('no-rewrite-user-emails'),
      rewriteMailboxRecords: !has('no-rewrite-mailbox-records'),
    });

    state.oldDomain = result.oldDomain || state.oldDomain;
    state.newDomain = result.newDomain;
    setStep(state, 'update_settings', 'done', `settings=${result.appliedSettingKeys.length} users=${result.rewrittenUsers} mailbox_records_deleted=${(result as any).deletedMailboxRecords ?? 0}`);
    writeDomainMigrationState(state);
    console.log(JSON.stringify({ ok: true, result, preview: { settingChanges: preview.settingChanges.length, userEmailMigrations: preview.userEmailMigrations.length, mailboxCount: preview.mailboxCount } }, null, 2));
    return;
  }

  if (cmd === 'generate-zone') {
    const state = readDomainMigrationState();
    ensureSteps(state);
    setStep(state, 'generate_zone', 'running', 'Generating DNS zone file');
    writeDomainMigrationState(state);

    const newDomain = normalizeDomain(arg('new-domain') || state.newDomain);
    let dkimTxt = arg('dkim-txt') || '';
    const dkimFile = arg('dkim-file');
    if (!dkimTxt && dkimFile && fs.existsSync(dkimFile)) {
      dkimTxt = fs.readFileSync(dkimFile, 'utf8').trim();
    }
    const preview = await buildDomainMigrationPreview({
      newDomain,
      serverIp: arg('server-ip') || state.serverIp || '',
      mailHost: arg('mail-host') || state.mailHost || 'mail',
      includeWww: !has('no-www'),
      includeApiSubdomain: has('include-api'),
      apiSubdomain: arg('api-subdomain') || 'api',
      dkimTxt,
      dmarcRua: arg('dmarc-rua') || '',
    });
    const out = arg('output');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, preview.zoneFile, 'utf8');
    const copyTo = arg('copy-to');
    if (copyTo) {
      try {
        fs.mkdirSync(path.dirname(copyTo), { recursive: true });
        fs.writeFileSync(copyTo, preview.zoneFile, 'utf8');
      } catch { /* ignore */ }
    }
    const downloadToken = arg('download-token') || state.zoneDownloadToken || '';
    const publicBaseUrl = arg('public-base-url') || '';
    state.zoneFilePath = out;
    if (downloadToken) state.zoneDownloadToken = downloadToken;
    if (publicBaseUrl && downloadToken) state.zoneDownloadUrl = `${publicBaseUrl.replace(/\/+$/, '')}/api/public/domain-migration/zone/${downloadToken}`;
    setStep(state, 'generate_zone', 'done', `Zone file: ${out}`);
    writeDomainMigrationState(state);
    console.log(JSON.stringify({ ok: true, output: out, copyTo: copyTo || null, downloadUrl: state.zoneDownloadUrl || null, downloadToken: downloadToken || null }));
    return;
  }

  if (cmd === 'check-dns') {
    const domain = normalizeDomain(arg('new-domain'));
    const url = `https://${domain}/api/health/live`;
    let dnsOk = false;
    let httpsOk = false;
    let message = 'unreachable';
    let statusCode = 0;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      statusCode = res.status;
      dnsOk = true;
      httpsOk = res.status === 200;
      message = `HTTPS ${res.status}`;
    } catch (e: any) {
      message = e?.name === 'AbortError' ? 'timeout' : String(e?.message || e);
    }
    // DNS resolve fallback
    if (!dnsOk) {
      try {
        const dns = await import('node:dns/promises');
        const ips = await dns.lookup(domain, { all: true });
        if (ips && ips.length > 0) { dnsOk = true; message = `DNS resolves to ${ips[0].address}; HTTPS not ready (${message})`; }
      } catch { /* ignore */ }
    }
    console.log(JSON.stringify({ ok: httpsOk, dnsOk, httpsOk, statusCode, message }));
    process.exit(httpsOk ? 0 : 1);
  }

  if (cmd === 'status') {
    console.log(JSON.stringify(readDomainMigrationState(), null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().then(async () => {
  await closeDb().catch(() => undefined);
}).catch(async (err) => {
  console.error(String(err?.message || err));
  await closeDb().catch(() => undefined);
  process.exit(1);
});
