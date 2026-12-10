/**
 * Best-effort daily JSONL log archive.
 *
 * This is the file source used by `pishkan logs` / SSH option 3 for
 * 1-2 hour history and daily archive browsing. It complements the
 * `system_logs` DB table (admin panel/API queries) and stdout/journald
 * (systemd). It must NEVER throw into the caller and must NEVER block or
 * break API/business operations.
 */
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../../env.js';

export const LOG_RETENTION_DAYS = 7;
const FILE_PREFIX = 'api-';
const FILE_SUFFIX = '.jsonl';

type SinkState = {
  dir: string;
  enabled: boolean;
  disabledReason: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastWriteAt: string | null;
  dropped: number;
  written: number;
  lastPruneAt: number;
};

const state: SinkState = {
  dir: env.logDir,
  enabled: env.logToFile,
  disabledReason: null,
  lastError: null,
  lastErrorAt: null,
  lastWriteAt: null,
  dropped: 0,
  written: 0,
  lastPruneAt: 0,
};

function safeNameDay(value: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export function logArchiveDir(): string {
  return state.dir;
}

export function logFileName(day: string): string {
  return `${FILE_PREFIX}${day}${FILE_SUFFIX}`;
}

export function logFilePath(day: string): string | null {
  const safe = safeNameDay(day);
  if (!safe) return null;
  return path.join(state.dir, logFileName(safe));
}

export function dayFromIso(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function ensureDir(): boolean {
  if (!state.enabled) return false;
  try {
    fs.mkdirSync(state.dir, { recursive: true });
    return true;
  } catch (error) {
    noteError(error);
    return false;
  }
}

function noteError(error: unknown): void {
  state.lastErrorAt = new Date().toISOString();
  state.lastError = error instanceof Error ? error.name : 'Error';
  state.dropped += 1;
  // Disable file sink for obvious permanent misconfigurations; transient
  // write failures will be retried on next event.
  const code = (error as { code?: string } | null)?.code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    state.enabled = false;
    state.disabledReason = code;
  }
}

export function appendLogFile(record: Record<string, unknown>): void {
  if (!state.enabled) return;
  try {
    if (!ensureDir()) return;
    const day = dayFromIso(String(record.ts ?? new Date().toISOString()));
    const file = logFilePath(day);
    if (!file) return;
    const line = JSON.stringify(record) + '\n';
    fs.appendFile(file, line, { encoding: 'utf8' }, (err) => {
      if (err) { noteError(err); return; }
      state.written += 1;
      state.lastWriteAt = new Date().toISOString();
      maybePruneAsync();
    });
  } catch (error) {
    noteError(error);
  }
}

function maybePruneAsync(): void {
  const now = Date.now();
  // Prune at most once per hour to avoid scanning the dir on every log line.
  if (now - state.lastPruneAt < 60 * 60_000) return;
  state.lastPruneAt = now;
  setImmediate(() => {
    try { pruneLogFiles(LOG_RETENTION_DAYS); } catch { /* best effort */ }
  });
}

export function pruneLogFiles(days = LOG_RETENTION_DAYS): { removed: string[]; kept: string[]; errors: string[] } {
  const removed: string[] = [];
  const kept: string[] = [];
  const errors: string[] = [];
  const effectiveDays = Math.max(1, Math.min(days, LOG_RETENTION_DAYS));
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(state.dir, { withFileTypes: true });
  } catch {
    return { removed, kept, errors };
  }
  const cutoff = Date.now() - effectiveDays * 86_400_000;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.startsWith(FILE_PREFIX) || !entry.name.endsWith(FILE_SUFFIX)) continue;
    const day = entry.name.slice(FILE_PREFIX.length, -FILE_SUFFIX.length);
    if (!safeNameDay(day)) continue;
    const ts = Date.parse(`${day}T23:59:59.999Z`);
    if (!Number.isFinite(ts) || ts >= cutoff) { kept.push(entry.name); continue; }
    try {
      fs.unlinkSync(path.join(state.dir, entry.name));
      removed.push(entry.name);
    } catch (error) {
      errors.push(entry.name);
      noteError(error);
    }
  }
  return { removed, kept, errors };
}

export function listLogArchiveDays(): { day: string; file: string; sizeBytes: number; modifiedAt: string }[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(state.dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const rows: { day: string; file: string; sizeBytes: number; modifiedAt: string }[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.startsWith(FILE_PREFIX) || !entry.name.endsWith(FILE_SUFFIX)) continue;
    const day = entry.name.slice(FILE_PREFIX.length, -FILE_SUFFIX.length);
    if (!safeNameDay(day)) continue;
    try {
      const st = fs.statSync(path.join(state.dir, entry.name));
      rows.push({ day, file: entry.name, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() });
    } catch {
      // ignore
    }
  }
  rows.sort((a, b) => a.day.localeCompare(b.day));
  return rows;
}

export function readLogFileLines(day: string, opts?: { limit?: number; fromMs?: number; toMs?: number }): string[] {
  const file = logFilePath(day);
  if (!file) return [];
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const limit = Math.max(1, Math.min(opts?.limit ?? 50000, 200000));
  const lines = text.split('\n').filter(Boolean);
  const filtered = lines.filter((line) => {
    if (!opts?.fromMs && !opts?.toMs) return true;
    // cheap timestamp extraction without full JSON parse
    const m = line.match(/"ts":"([^"]+)"/);
    if (!m) return true;
    const ms = Date.parse(m[1]);
    if (!Number.isFinite(ms)) return true;
    if (opts.fromMs && ms < opts.fromMs) return false;
    if (opts.toMs && ms > opts.toMs) return false;
    return true;
  });
  return filtered.length > limit ? filtered.slice(filtered.length - limit) : filtered;
}

export function logSinkState() {
  return { ...state, retentionDays: LOG_RETENTION_DAYS };
}

export function __resetLogSinkForTests(dir: string, enabled = true) {
  state.dir = dir;
  state.enabled = enabled;
  state.disabledReason = null;
  state.lastError = null;
  state.lastErrorAt = null;
  state.lastWriteAt = null;
  state.dropped = 0;
  state.written = 0;
  state.lastPruneAt = 0;
}
