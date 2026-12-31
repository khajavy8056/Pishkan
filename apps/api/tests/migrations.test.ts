import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { listMigrations, renderMigrationSql, validateMigrationHistory } from '../src/db/migrate.js';

describe('migration registry', () => {
  it('accepts older history but rejects unknown or modified migrations before applying any changes', () => {
    const available = listMigrations();
    const older = available.slice(0, -1);
    expect(() => validateMigrationHistory(available, older)).not.toThrow();
    expect(() => validateMigrationHistory(available, [...older, { name: '999_future.sql', checksum: 'x' }])).toThrow('unknown migration');
    expect(() => validateMigrationHistory(available, [...older, { ...available.at(-1)!, checksum: 'wrong' }])).toThrow('checksum mismatch');
  });

  it('contains an ordered, unique, checksum-addressed migration for every current feature change', () => {
    const migrations = listMigrations();
    const names = migrations.map((migration) => migration.name);
    // The count is deliberately not hard-coded: this test exists to prove the
    // registry is well-formed, and pinning a number here meant every new
    // migration failed a test that had nothing to do with the new file. What
    // matters is that the registry matches the directory exactly.
    const onDisk = fs.readdirSync(path.resolve(__dirname, '../migrations')).filter((name) => name.endsWith('.sql'));
    expect(names).toHaveLength(onDisk.length);
    expect(names.at(-1)).toBe(onDisk.sort().at(-1));
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))).toBe(true);
    expect(migrations.every((migration) => /^[a-f0-9]{64}$/.test(migration.checksum))).toBe(true);
    expect(names).toEqual([...names].sort());
  });

  it('keeps the expert SLA migration portable across SQLite and PostgreSQL', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/082_service_expert_slas.sql'), 'utf8');
    const sqliteSql = renderMigrationSql(sql, 'sqlite');
    const postgresSql = renderMigrationSql(sql, 'postgres');
    expect(sqliteSql).toContain('json_set(');
    expect(sqliteSql).not.toContain('jsonb_set(');
    expect(postgresSql).toContain('jsonb_set(');
    expect(postgresSql).toContain('pg_input_is_valid(');
    expect(postgresSql).not.toContain('json_valid(');
    expect(postgresSql).not.toMatch(/\b(?:MIN|MAX)\s*\(/i);

    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE services (
        slug TEXT PRIMARY KEY, estimated_days INTEGER, estimated_minutes INTEGER,
        urgent_enabled INTEGER, urgent_percent INTEGER, urgent_minutes INTEGER,
        urgent_days INTEGER, urgent_capacity INTEGER, updated_at TEXT, guide_json TEXT
      )`);
      const insert = db.prepare(`INSERT INTO services
        (slug, estimated_days, estimated_minutes, urgent_enabled, urgent_percent, urgent_minutes, urgent_days, urgent_capacity, updated_at, guide_json)
        VALUES (?, ?, 0, 0, 0, 0, 1, 0, 'seeded', ?)`);
      insert.run('seven-days', 7, JSON.stringify({ durationNote: 'زمان تقریبی انجام این خدمت حدود ۷ روز کاری است.' }));
      insert.run('very-long', 100, '{}');
      insert.run('one-day', 1, '{}');
      insert.run('manual-guide', 3, JSON.stringify({ durationNote: 'راهنمای ثبت‌شده توسط مدیر' }));

      db.exec(sqliteSql);
      const row = (slug: string) => db.prepare('SELECT * FROM services WHERE slug = ?').get(slug) as any;
      expect(row('seven-days').estimated_minutes).toBe(90);
      expect(row('seven-days').estimated_days).toBe(1);
      expect(row('seven-days').urgent_minutes).toBe(18);
      expect(JSON.parse(row('seven-days').guide_json).durationNote).toContain('یک تا سه ساعت');
      expect(row('very-long').estimated_minutes).toBe(200);
      expect(row('very-long').urgent_minutes).toBe(30);
      expect(row('one-day').estimated_minutes).toBe(60);
      expect(row('one-day').urgent_minutes).toBe(15);
      expect(JSON.parse(row('manual-guide').guide_json).durationNote).toBe('راهنمای ثبت‌شده توسط مدیر');
    } finally {
      db.close();
    }
  });

  it('advances only the previous shipped Android version and preserves an explicit office choice', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/071_android_release_1252.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
      insert.run('app.latest_version', '1.0.1251', 'previous-default');
      insert.run('app.update_url', 'https://office.example/app.apk', 'custom');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1252');
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.update_url')?.value).toBe('https://office.example/app.apk');

      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('1.0.1250', 'app.latest_version');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1250');
    } finally {
      db.close();
    }
  });

  it('pins the stable server APK path and retires legacy external update URLs', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/072_android_fixed_apk_download.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
      insert.run('app.latest_version', '1.0.1252', 'previous-default');
      insert.run('landing.app_android_url', 'https://github.com/example/old.apk', 'old');
      insert.run('app.update_url', 'https://github.com/example/old.apk', 'old');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1253');
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('landing.app_android_url')?.value).toBe('/downloads/pishkan-android-latest.apk');
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.update_url')?.value).toBe('');

      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('1.0.1200', 'app.latest_version');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1200');
    } finally {
      db.close();
    }
  });

  it('backfills empty SEO defaults and adds the twitter card key without touching office choices', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/074_seo_defaults_and_twitter_card.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      // Same shape as the shipped settings table (001_core.sql); the migration
      // inserts the new twitter_card row with group_name/is_secret like 033.
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, group_name TEXT NOT NULL, is_secret INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, group_name, updated_at) VALUES (?, ?, ?, ?)');
      insert.run('seo.meta_title', '', 'seo', 'empty');
      insert.run('seo.meta_description', '', 'seo', 'empty');
      insert.run('seo.meta_keywords', '   ', 'seo', 'blank');
      insert.run('seo.og_image_url', 'https://office.example/og.png', 'seo', 'custom');
      db.exec(sql);
      const value = (key: string) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
      expect(value('seo.meta_title')).toBe('تک پیشخوان | خدمات اداری و دولتی آنلاین، ثبت درخواست و پیگیری پرونده');
      expect(value('seo.meta_description')).toContain('دفتر پیشخوان دولت');
      expect(value('seo.meta_keywords')).toContain('خدمات آنلاین');
      // An office that picked its own preview image keeps it.
      expect(value('seo.og_image_url')).toBe('https://office.example/og.png');
      expect(value('seo.twitter_card')).toBe('summary_large_image');

      // A second run is a no-op: the values no longer match the empty guard.
      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('عنوان دلخواه دفتر', 'seo.meta_title');
      db.exec(sql);
      expect(value('seo.meta_title')).toBe('عنوان دلخواه دفتر');
    } finally {
      db.close();
    }
  });

  it('shortens only the untouched 074 SEO title default into the 30–60 character audit range', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/083_seo_meta_title_short.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, group_name TEXT NOT NULL, is_secret INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, group_name, updated_at) VALUES (?, ?, ?, ?)');
      insert.run('seo.meta_title', 'تک پیشخوان | خدمات اداری و دولتی آنلاین، ثبت درخواست و پیگیری پرونده', 'seo', 'seeded-default');
      insert.run('seo.meta_description', 'kept', 'seo', 'custom');
      const value = (key: string) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
      db.exec(sql);
      expect(value('seo.meta_title')).toBe('تک پیشخوان | خدمات اداری و دولتی آنلاین، پیگیری پرونده');
      expect(String(value('seo.meta_title')).length).toBeLessThanOrEqual(60);
      expect(value('seo.meta_description')).toBe('kept');
      // A second run is a no-op: the value no longer matches the old default.
      db.exec(sql);
      expect(value('seo.meta_title')).toBe('تک پیشخوان | خدمات اداری و دولتی آنلاین، پیگیری پرونده');
      // An office that typed its own title keeps it.
      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('عنوان دلخواه دفتر', 'seo.meta_title');
      db.exec(sql);
      expect(value('seo.meta_title')).toBe('عنوان دلخواه دفتر');
    } finally {
      db.close();
    }
  });

  it('advances only the previous Android release default to 1.0.1254 and preserves an office override', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/073_android_release_1254.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
      insert.run('app.latest_version', '1.0.1253', 'previous-default');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1254');

      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('1.0.1200', 'app.latest_version');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1200');
    } finally {
      db.close();
    }
  });

  it('advances only the previous Android release default to 1.0.1256 and preserves an office override', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/076_android_release_1256.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
      insert.run('app.latest_version', '1.0.1254', 'previous-default');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1256');

      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('1.0.1200', 'app.latest_version');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1200');
    } finally {
      db.close();
    }
  });

  it('aligns only the nine Book3 fees that still hold the previous sample default', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/075_book3_fee_alignment.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE services (slug TEXT PRIMARY KEY, base_fee INTEGER NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO services (slug, base_fee, updated_at) VALUES (?, ?, ?)');
      insert.run('business-license-issue', 1500000, 'seeded');
      insert.run('vehicle-transfer-tax', 250000, 'seeded');
      insert.run('plate-history-inquiry', 200000, 'seeded');
      insert.run('traffic-fines-payment', 150000, 'seeded');
      insert.run('unemployment-insurance', 500000, 'custom');
      db.exec(sql);
      const fee = (slug: string) => db.prepare('SELECT base_fee FROM services WHERE slug = ?').get(slug)?.base_fee;
      expect(fee('business-license-issue')).toBe(2500000);
      expect(fee('vehicle-transfer-tax')).toBe(4200000);
      expect(fee('plate-history-inquiry')).toBe(1396000);
      expect(fee('traffic-fines-payment')).toBe(698000);
      // An office that priced unemployment-insurance itself keeps its number.
      expect(fee('unemployment-insurance')).toBe(500000);
      // A second run is a no-op on the already-updated rows.
      db.exec(sql);
      expect(fee('business-license-issue')).toBe(2500000);
    } finally {
      db.close();
    }
  });

  it('replaces only the wrong 24-point FAQ sentence in the seeded driving-licence SEO block', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/078_traffic_points_faq_fix.sql'), 'utf8');
    const wrong = 'جمع نمرات منفی برابر ۲۴ به ضبط گواهینامه منجر می‌شود.';
    const right = 'رسیدن به ۳۰ نمره منفی به ضبط سه‌ماهه گواهینامه، ۲۵ نمره بعدی به ضبط شش‌ماهه و ۲۰ نمره بعدی به ابطال گواهینامه منجر می‌شود.';
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE services (slug TEXT PRIMARY KEY, seo_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO services (slug, seo_json, updated_at) VALUES (?, ?, ?)');
      insert.run('driving-license-penalty-points-inquiry', JSON.stringify({ faq: [{ question: 'q', answer: wrong }] }), 'seeded');
      insert.run('driving-license-status-inquiry', JSON.stringify({ faq: [{ question: 'q', answer: wrong }] }), 'seeded');
      insert.run('driving-license-penalty-points-inquiry-custom', JSON.stringify({ faq: [{ question: 'q', answer: wrong }] }), 'seeded');
      db.exec(sql);
      const seo = (slug: string) => JSON.parse(String(db.prepare('SELECT seo_json FROM services WHERE slug = ?').get(slug)?.seo_json));
      // The target row gets the corrected thresholds from ماده ۷.
      const fixed = JSON.stringify(seo('driving-license-penalty-points-inquiry'));
      expect(fixed).toContain(right);
      expect(fixed).not.toContain(wrong);
      // Other rows are untouched, and a second run is a no-op.
      expect(JSON.stringify(seo('driving-license-status-inquiry'))).toContain(wrong);
      expect(JSON.stringify(seo('driving-license-penalty-points-inquiry-custom'))).toContain(wrong);
      db.exec(sql);
      expect(JSON.stringify(seo('driving-license-penalty-points-inquiry'))).toContain(right);
      // A row that never had the wrong sentence (e.g. edited in the panel) is left alone.
      const edited = JSON.stringify({ faq: [{ question: 'q', answer: 'پاسخ دستی مدیر' }] });
      db.prepare('UPDATE services SET seo_json = ? WHERE slug = ?').run(edited, 'driving-license-penalty-points-inquiry');
      db.exec(sql);
      expect(db.prepare('SELECT seo_json FROM services WHERE slug = ?').get('driving-license-penalty-points-inquiry')?.seo_json).toBe(edited);
    } finally {
      db.close();
    }
  });

  it('adds the guide column with an empty-object default and enables urgency only on untouched seeded rows', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/079_service_guide_and_urgent.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE services (
        slug TEXT PRIMARY KEY, urgent_enabled INTEGER NOT NULL DEFAULT 0, urgent_percent INTEGER NOT NULL DEFAULT 0,
        urgent_days INTEGER NOT NULL DEFAULT 1, urgent_minutes INTEGER NOT NULL DEFAULT 1440,
        urgent_capacity INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
      )`);
      const insert = db.prepare(`INSERT INTO services (slug, urgent_enabled, urgent_percent, urgent_days, urgent_minutes, urgent_capacity, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      // Seeded defaults: the migration should switch urgency on.
      insert.run('worker-complaint', 0, 0, 1, 1440, 0, 'seeded');
      insert.run('water-name-change', 0, 0, 1, 1440, 0, 'seeded');
      // Office-configured urgency: must keep its numbers.
      insert.run('labor-award-objection', 1, 50, 1, 120, 9, 'custom');
      insert.run('water-meter-replacement', 0, 20, 1, 60, 0, 'custom');
      db.exec(sql);

      const row = (slug: string) => db.prepare('SELECT urgent_enabled, urgent_percent, urgent_days, urgent_minutes, urgent_capacity, guide_json, updated_at FROM services WHERE slug = ?').get(slug) as any;
      // 7-day seeded service: 35% (clamped), half the duration in whole days (3) and capacity 5.
      expect(row('worker-complaint').urgent_enabled).toBe(1);
      expect(row('worker-complaint').urgent_percent).toBe(35);
      expect(row('worker-complaint').urgent_days).toBe(3);
      expect(row('worker-complaint').urgent_minutes).toBe(4320);
      expect(row('worker-complaint').urgent_capacity).toBe(5);
      expect(row('worker-complaint').guide_json).toBe('{}');
      // 5-day seeded service (water-name-change): 2 urgent days (2880 minutes) at 35%.
      expect(row('water-name-change').urgent_percent).toBe(35);
      expect(row('water-name-change').urgent_minutes).toBe(2880);
      // Office overrides are untouched.
      expect(row('labor-award-objection').urgent_percent).toBe(50);
      expect(row('labor-award-objection').urgent_capacity).toBe(9);
      expect(row('labor-award-objection').urgent_minutes).toBe(120);
      expect(row('water-meter-replacement').urgent_enabled).toBe(0);
      expect(row('water-meter-replacement').updated_at).toBe('custom');

      // The UPDATE statements alone are idempotent: re-running them leaves the
      // already-updated rows untouched (the runner never re-runs the file as a
      // whole, so the ADD COLUMN is only executed once on a real database).
      const updates = sql.slice(sql.indexOf('UPDATE services'));
      db.exec(updates);
      expect(row('worker-complaint').urgent_percent).toBe(35);
      expect(row('worker-complaint').updated_at).not.toBe('seeded');
    } finally {
      db.close();
    }
  });

  it('advances only the previous Android release default to 1.0.1257 and preserves an office override', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/080_android_release_1257.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
      insert.run('app.latest_version', '1.0.1256', 'previous-default');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1257');

      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('1.0.1200', 'app.latest_version');
      db.exec(sql);
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value).toBe('1.0.1200');
    } finally {
      db.close();
    }
  });

  it('advances the previous shipped Android version to 1.0.1269 and preserves an office override', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/100_android_release_1269.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
      const insert = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
      insert.run('app.latest_version', '1.0.1266', 'previous-default');
      db.exec(sql);
      const value = () => db.prepare('SELECT value FROM settings WHERE key = ?').get('app.latest_version')?.value;
      expect(value()).toBe('1.0.1269');

      // Reapplying and a later office-selected version both remain safe.
      db.exec(sql);
      expect(value()).toBe('1.0.1269');
      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('1.0.1268', 'app.latest_version');
      db.exec(sql);
      expect(value()).toBe('1.0.1268');
    } finally {
      db.close();
    }
  });

  // The notification fix ships in the APK, not only on the server: a phone that
  // never updates keeps the old registration behaviour, so the advertised
  // version is part of the fix.
  it('advertises Android 1.0.1272 without touching an office-selected version', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/107_android_release_1272.sql'), 'utf8');
    expect(sql).toContain("'1.0.1272'");
    expect(sql).toContain("value = '1.0.1269'");
    // Only the shipped default moves; an explicit office choice is left alone.
    expect(sql).toContain('WHERE key = ');
  });

  // The per-category sound only becomes audible once the app that reads it is on
  // the phone, so 1.0.1273 is advertised the same careful way.
  it('advertises Android 1.0.1273 only over the 1.0.1272 default', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/109_android_release_1273.sql'), 'utf8');
    expect(sql).toContain("SET value = '1.0.1273'");
    expect(sql).toContain("value = '1.0.1272'");
    expect(sql).toContain("WHERE key = 'app.latest_version'");
  });
  // The New Year card advertises a code, so the migration has to create that
  // code — on both dialects, and without ever overwriting a row the office
  // already made with the same code.
  it('seeds the New Year code portably and never overwrites an existing row', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../migrations/112_new_year_promo.sql'), 'utf8');
    expect(sql).not.toMatch(/INSERT\s+OR\s+IGNORE/i);
    expect(sql).toContain("'TAK2027'");
    expect(renderMigrationSql(sql, 'postgres')).toContain('TAK2027');

    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE discount_codes (
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        type TEXT NOT NULL, value INTEGER NOT NULL, max_discount INTEGER,
        min_amount INTEGER NOT NULL DEFAULT 0, usage_limit INTEGER,
        per_customer_limit INTEGER NOT NULL DEFAULT 1, used_count INTEGER NOT NULL DEFAULT 0,
        service_id TEXT, category_id TEXT, starts_at TEXT, expires_at TEXT,
        is_active INTEGER NOT NULL DEFAULT 1, audience TEXT NOT NULL DEFAULT 'code',
        created_by TEXT, created_at TEXT, updated_at TEXT)`);
      db.exec(`CREATE TABLE settings (
        key TEXT PRIMARY KEY, value TEXT, group_name TEXT, is_secret INTEGER DEFAULT 0, updated_at TEXT)`);

      db.exec(sql);
      const row = db.prepare("SELECT code, type, value, usage_limit, per_customer_limit, is_active, audience, starts_at, expires_at FROM discount_codes WHERE code = 'TAK2027'").get() as any;
      expect(row).toMatchObject({
        code: 'TAK2027', type: 'percent', value: 20, usage_limit: 200,
        per_customer_limit: 1, is_active: 1, audience: 'code',
      });
      expect(row.starts_at).toBe('2026-12-28T00:00:00.000Z');
      expect(row.expires_at).toBe('2027-01-10T23:59:59.000Z');
      expect((db.prepare("SELECT value FROM settings WHERE key = 'promo.new_year_code'").get() as any).value).toBe('TAK2027');
      expect((db.prepare("SELECT value FROM settings WHERE key = 'promo.new_year_card_enabled'").get() as any).value).toBe('true');

      // Re-running must not create a duplicate or resurrect an edited row.
      db.prepare("UPDATE discount_codes SET value = 15, is_active = 0 WHERE code = 'TAK2027'").run();
      db.exec(sql);
      expect((db.prepare("SELECT COUNT(*) AS c FROM discount_codes").get() as any).c).toBe(1);
      expect((db.prepare("SELECT value, is_active FROM discount_codes WHERE code = 'TAK2027'").get() as any)).toMatchObject({ value: 15, is_active: 0 });
    } finally {
      db.close();
    }
  });
});
