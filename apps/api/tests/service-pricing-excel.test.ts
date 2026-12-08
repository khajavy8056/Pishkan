import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { adminSession, app, customerSession } from './helpers.js';
import { buildServicesWorkbook } from '../src/modules/catalog/pricing-excel.js';
import { one } from '../src/db/index.js';
import { env } from '../src/env.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * اکسل قیمت و زمان خدمات — قرارداد ورود/خروج
 *
 * The export carries only pricing / duration / urgent parameters; the import
 * applies exactly those and nothing else. Every check below round-trips
 * through the real HTTP API the way the admin panel does.
 */

let server: Awaited<ReturnType<typeof app>>;
let admin: { cookie: string[] };
let customer: { cookie: string[] };
let testServiceId: string;
let testSlug: string;

async function editWorkbook(mutate: (sheet: ExcelJS.Worksheet, rowBySlug: Map<string, number>) => void): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await buildServicesWorkbook()) as any);
  const sheet = workbook.getWorksheet('خدمات')!;
  const rowBySlug = new Map<string, number>();
  for (let r = 4; r <= sheet.rowCount; r += 1) {
    const slug = String(sheet.getRow(r).getCell(1).value ?? '').trim();
    if (slug) rowBySlug.set(slug, r);
  }
  mutate(sheet, rowBySlug);
  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
  customer = await customerSession();
  testSlug = `pricing-excel-${Date.now().toString(36)}`;
  const created = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
    title: 'خدمت آزمون اکسل قیمت',
    slug: testSlug,
    baseFee: 5_000_000,
    discountPercent: 10,
    estimatedMinutes: 120,
    paymentMethods: ['online'],
    form: [], documents: [], workflow: [{ title: 'ثبت درخواست', kind: 'action' }],
  });
  expect(created.status).toBe(201);
  testServiceId = created.body.data.id as string;
});

afterAll(async () => {
  // Keep the shared seeded catalogue at its original size for other suites.
  await request(server).delete(`/api/catalog/services/${testServiceId}`).set('Cookie', admin.cookie);
});

describe('services pricing excel', () => {
  it('serves the export to editors only, as a real workbook', async () => {
    const forbidden = await request(server).get('/api/catalog/admin/services/export').set('Cookie', customer.cookie);
    expect([401, 403]).toContain(forbidden.status);

    const res = await request(server).get('/api/catalog/admin/services/export').set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toContain('.xlsx');
  });

  it('reports a clean dry-run for an untouched export, and applies nothing', async () => {
    const file = await buildServicesWorkbook();
    const dry = await request(server).post('/api/catalog/admin/services/import').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors).toEqual([]);
    expect(dry.body.data.changed).toBe(0);

    const applied = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied).toBe(0);
    expect(applied.body.data.backupId).toBeNull();
  });

  it('refuses to apply an import when the safety backup path is not writable', async () => {
    const before = await one<any>('SELECT base_fee FROM services WHERE id=?', [testServiceId]);
    const file = await editWorkbook((sheet, rows) => { sheet.getCell(rows.get(testSlug)!, 4).value = Number(before.base_fee) + 1000; });
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-backup-denied-'));
    const blocked = path.join(temp, 'not-a-directory');
    fs.writeFileSync(blocked, 'existing');
    const previous = env.backupDir;
    Object.assign(env, { backupDir: blocked });
    try {
      const response = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie).attach('file', file, 'services.xlsx');
      expect(response.status).toBe(400);
      expect(response.body.error.message).toContain('پشتیبان');
      expect((await one<any>('SELECT base_fee FROM services WHERE id=?', [testServiceId])).base_fee).toBe(before.base_fee);
    } finally {
      Object.assign(env, { backupDir: previous });
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('never exposes PostgreSQL connection secrets in a failed import', async () => {
    const before = await one<any>('SELECT base_fee FROM services WHERE id=?', [testServiceId]);
    const file = await editWorkbook((sheet, rows) => { sheet.getCell(rows.get(testSlug)!, 4).value = Number(before.base_fee) + 2000; });
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-failed-dump-'));
    const fake = path.join(temp, 'pg-dump');
    fs.writeFileSync(fake, "#!/usr/bin/env node\nconsole.error('Permission denied synthetic-private-secret'); process.exit(1);\n", { mode: 0o700 });
    const previous = { dbDriver: env.dbDriver, databaseUrl: env.databaseUrl, pgDumpBin: env.pgDumpBin, backupDir: env.backupDir };
    Object.assign(env, { dbDriver: 'postgres', databaseUrl: 'postgres://user:synthetic-private-secret@127.0.0.1/db', pgDumpBin: fake, backupDir: temp });
    try {
      const response = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie).attach('file', file, 'services.xlsx');
      expect(response.status).toBe(400);
      expect(response.body.error.message).toContain('اجازه نوشتن');
      expect(JSON.stringify(response.body)).not.toContain('synthetic-private-secret');
      expect(JSON.stringify(response.body)).not.toContain('postgres://');
      expect((await one<any>('SELECT base_fee FROM services WHERE id=?', [testServiceId])).base_fee).toBe(before.base_fee);
    } finally {
      Object.assign(env, previous);
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('round-trips pricing, duration and urgent parameters and leaves other sections untouched', async () => {
    const before = await one<any>('SELECT base_fee, discount_percent, estimated_minutes, urgent_enabled, urgent_percent, urgent_minutes, urgent_capacity, form_schema, workflow_steps, title FROM services WHERE id = ?', [testServiceId]);

    const file = await editWorkbook((sheet, rowBySlug) => {
      const row = rowBySlug.get(testSlug)!;
      expect(row).toBeTruthy();
      sheet.getCell(row, 4).value = 7_654_321;   // قیمت پایه
      sheet.getCell(row, 5).value = 20;          // تخفیف
      sheet.getCell(row, 7).value = 45;          // مدت انجام (دقیقه)
      sheet.getCell(row, 8).value = 'بله';       // حالت فوری
      sheet.getCell(row, 9).value = 30;          // افزایش فوری
      sheet.getCell(row, 10).value = 30;         // مدت فوری
      sheet.getCell(row, 11).value = 4;          // ظرفیت فوری
    });

    const dry = await request(server).post('/api/catalog/admin/services/import?mode=dry-run').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors).toEqual([]);
    expect(dry.body.data.changed).toBe(1);
    const change = dry.body.data.changes.find((c: any) => c.slug === testSlug);
    expect(change.fields.map((f: any) => f.field).sort()).toEqual(
      ['baseFee', 'discountPercent', 'estimatedMinutes', 'urgentCapacity', 'urgentEnabled', 'urgentMinutes', 'urgentPercent'].sort(),
    );

    const applied = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied).toBe(1);
    expect(applied.body.data.backupId).toBeTruthy();

    const after = await one<any>('SELECT base_fee, discount_percent, estimated_minutes, urgent_enabled, urgent_percent, urgent_minutes, urgent_capacity, form_schema, workflow_steps, title FROM services WHERE id = ?', [testServiceId]);
    expect(Number(after.base_fee)).toBe(7_654_321);
    expect(Number(after.discount_percent)).toBe(20);
    expect(Number(after.estimated_minutes)).toBe(45);
    expect(Number(after.urgent_enabled)).toBe(1);
    expect(Number(after.urgent_percent)).toBe(30);
    expect(Number(after.urgent_minutes)).toBe(30);
    expect(Number(after.urgent_capacity)).toBe(4);
    // untouched sections stay byte-identical
    expect(after.form_schema).toBe(before.form_schema);
    expect(after.workflow_steps).toBe(before.workflow_steps);
    expect(after.title).toBe(before.title);
  });

  it('treats a blank cell as «بدون تغییر»', async () => {
    const before = await one<any>('SELECT base_fee FROM services WHERE id = ?', [testServiceId]);
    const file = await editWorkbook((sheet, rowBySlug) => {
      const row = rowBySlug.get(testSlug)!;
      sheet.getCell(row, 4).value = '';          // قیمت پایه خالی → بدون تغییر
      sheet.getCell(row, 11).value = 9;          // فقط ظرفیت فوری تغییر می‌کند
    });
    const applied = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied).toBe(1);
    const after = await one<any>('SELECT base_fee, urgent_capacity FROM services WHERE id = ?', [testServiceId]);
    expect(Number(after.base_fee)).toBe(Number(before.base_fee));
    expect(Number(after.urgent_capacity)).toBe(9);
  });

  it('aborts the whole apply atomically when any row is broken', async () => {
    const before = await one<any>('SELECT base_fee, urgent_capacity FROM services WHERE id = ?', [testServiceId]);
    const file = await editWorkbook((sheet, rowBySlug) => {
      const row = rowBySlug.get(testSlug)!;
      sheet.getCell(row, 4).value = 9_999_999;              // تغییر معتبر
      const insertAt = sheet.rowCount + 1;
      sheet.getRow(insertAt).getCell(1).value = 'slug-that-does-not-exist';
      sheet.getRow(insertAt).getCell(4).value = 1_000;
    });

    const dry = await request(server).post('/api/catalog/admin/services/import').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors.length).toBeGreaterThan(0);

    const applied = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(applied.status).toBe(400);

    const after = await one<any>('SELECT base_fee, urgent_capacity FROM services WHERE id = ?', [testServiceId]);
    expect(Number(after.base_fee)).toBe(Number(before.base_fee));
    expect(Number(after.urgent_capacity)).toBe(Number(before.urgent_capacity));
  });

  it('rejects out-of-range values and blocks the apply', async () => {
    const before = await one<any>('SELECT discount_percent FROM services WHERE id = ?', [testServiceId]);
    const file = await editWorkbook((sheet, rowBySlug) => {
      const row = rowBySlug.get(testSlug)!;
      sheet.getCell(row, 5).value = 150; // تخفیف > ۱۰۰
    });
    const dry = await request(server).post('/api/catalog/admin/services/import').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(dry.body.data.errors.length).toBeGreaterThan(0);
    const applied = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(applied.status).toBe(400);
    const after = await one<any>('SELECT discount_percent FROM services WHERE id = ?', [testServiceId]);
    expect(Number(after.discount_percent)).toBe(Number(before.discount_percent));
  });

  it('accepts Persian digits and thousand separators', async () => {
    const file = await editWorkbook((sheet, rowBySlug) => {
      const row = rowBySlug.get(testSlug)!;
      sheet.getCell(row, 4).value = '۱٬۲۳۴٬۵۶۷';
      sheet.getCell(row, 8).value = '۱';
    });
    const applied = await request(server).post('/api/catalog/admin/services/import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'services.xlsx');
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied).toBe(1);
    const after = await one<any>('SELECT base_fee, urgent_enabled FROM services WHERE id = ?', [testServiceId]);
    expect(Number(after.base_fee)).toBe(1_234_567);
    expect(Number(after.urgent_enabled)).toBe(1);
  });
});
