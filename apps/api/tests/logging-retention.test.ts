import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderMigrationSql } from '../src/db/migrate.js';
import { __resetLogSinkForTests, listLogArchiveDays, pruneLogFiles } from '../src/modules/logging/file-sink.js';

describe('migration SQL renderer', () => {
  const sql = `-- header
-- @begin:postgres
ALTER TABLE t ADD COLUMN a TEXT;
-- @end:postgres
-- @begin:sqlite
CREATE TABLE t2(x TEXT);
-- @end:sqlite
CREATE INDEX IF NOT EXISTS ix ON t(id);
`;

  it('selects per-driver blocks and keeps shared lines', () => {
    const pg = renderMigrationSql(sql, 'postgres');
    expect(pg).toContain('ALTER TABLE t ADD COLUMN a TEXT;');
    expect(pg).not.toContain('CREATE TABLE t2');
    expect(pg).toContain('CREATE INDEX IF NOT EXISTS ix ON t(id);');

    const sq = renderMigrationSql(sql, 'sqlite');
    expect(sq).toContain('CREATE TABLE t2(x TEXT);');
    expect(sq).not.toContain('ALTER TABLE t ADD COLUMN a TEXT;');
    expect(sq).toContain('CREATE INDEX IF NOT EXISTS ix ON t(id);');
  });

  it('returns empty for whole-file pg-only on sqlite and keeps it for postgres', () => {
    expect(renderMigrationSql('-- @pg-only\nSELECT 1;', 'sqlite')).toBe('');
    expect(renderMigrationSql('-- @pg-only\nSELECT 1;', 'postgres')).toContain('SELECT 1;');
  });

  it('rejects unterminated blocks', () => {
    expect(() => renderMigrationSql('-- @begin:postgres\nSELECT 1;', 'postgres')).toThrow(/unterminated/i);
  });
});

describe('log file sink retention', () => {
  it('prunes files older than 7 days and keeps recent ones', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-log-test-'));
    __resetLogSinkForTests(dir, true);
    const oldDay = '2026-11-01';
    const recentDay = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(path.join(dir, `api-${oldDay}.jsonl`), '{"ts":"2026-11-01T00:00:00Z"}\n');
    fs.writeFileSync(path.join(dir, `api-${recentDay}.jsonl`), '{"ts":"now"}\n');
    fs.writeFileSync(path.join(dir, 'not-a-log.txt'), 'ignore');

    const result = pruneLogFiles(7);
    expect(result.removed).toContain(`api-${oldDay}.jsonl`);
    expect(fs.existsSync(path.join(dir, `api-${oldDay}.jsonl`))).toBe(false);
    expect(fs.existsSync(path.join(dir, `api-${recentDay}.jsonl`))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'not-a-log.txt'))).toBe(true);

    const days = listLogArchiveDays();
    expect(days.some((d) => d.day === recentDay)).toBe(true);
    expect(days.some((d) => d.day === oldDay)).toBe(false);
  });
});
