import fs from 'node:fs';
import path from 'node:path';
import { env } from '../../env.js';

export type MigrationStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export type MigrationStatus = 'idle' | 'running' | 'waiting_dns' | 'ready' | 'completed' | 'failed';

export interface MigrationStep {
  key: string;
  label: string;
  status: MigrationStepStatus;
  message?: string;
  at?: string;
}

export interface DomainMigrationState {
  status: MigrationStatus;
  oldDomain: string;
  newDomain: string;
  serverIp: string;
  mailHost: string;
  zoneFilePath?: string;
  zoneDownloadToken?: string;
  zoneDownloadedAt?: string;
  zoneDownloadUrl?: string;
  startedAt?: string;
  updatedAt?: string;
  completedAt?: string;
  terminalAckAt?: string;
  error?: string;
  currentStep?: string;
  progressPercent?: number;
  steps: MigrationStep[];
  checks?: {
    dnsOk?: boolean;
    httpsOk?: boolean;
    checkedAt?: string;
    message?: string;
  };
  [key: string]: unknown;
}

const DEFAULT_STATE: DomainMigrationState = {
  status: 'idle',
  oldDomain: '',
  newDomain: '',
  serverIp: '',
  mailHost: 'mail',
  steps: [],
};

function stateFilePath(): string {
  const explicit = String(process.env.PISHKAN_DOMAIN_MIGRATION_STATE_FILE || process.env.DOMAIN_MIGRATION_STATE_FILE || '').trim();
  if (explicit) return explicit;
  const dataDir = String(process.env.PISHKAN_DATA_DIR || process.env.DATA_DIR || '').trim() || path.join(process.cwd(), 'data');
  return path.join(dataDir, 'domain-migration-state.json');
}

export function readDomainMigrationState(): DomainMigrationState {
  try {
    const p = stateFilePath();
    if (!fs.existsSync(p)) return { ...DEFAULT_STATE };
    const raw = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_STATE };
    return { ...DEFAULT_STATE, ...parsed, steps: Array.isArray(parsed.steps) ? parsed.steps : [] };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function writeDomainMigrationState(next: DomainMigrationState): void {
  const p = stateFilePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  fs.renameSync(tmp, p);
  try { fs.chmodSync(p, 0o664); } catch { /* ignore */ }
}

export function isMigrationActive(state?: DomainMigrationState): boolean {
  const s = state ?? readDomainMigrationState();
  return ['running', 'waiting_dns', 'ready'].includes(s.status);
}

export async function probeDomain(domain: string): Promise<{ dnsOk: boolean; httpsOk: boolean; message: string }> {
  const d = String(domain || '').trim().toLowerCase();
  if (!d) return { dnsOk: false, httpsOk: false, message: 'no domain' };

  let dnsOk = false;
  let httpsOk = false;
  let message = 'not reachable';

  // DNS/resolve check via fetch/lookup side-effect: try HTTPS first.
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(`https://${d}/api/health/live`, { signal: controller.signal, redirect: 'follow' as any });
    clearTimeout(timer);
    dnsOk = true; // got a response
    httpsOk = res.ok;
    message = httpsOk ? `HTTPS OK (${res.status})` : `HTTPS reachable but status ${res.status}`;
  } catch (err: any) {
    // try plain DNS resolution by attempting http too? no, keep simple.
    message = err?.name === 'AbortError' ? 'timeout' : String(err?.message || 'unreachable');
  }

  return { dnsOk, httpsOk, message };
}
