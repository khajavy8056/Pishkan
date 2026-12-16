import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app } from './helpers.js';
import { q } from '../src/db/index.js';

describe('service expert execution SLAs', () => {
  it('migrates the whole existing service catalogue to bounded durations and fixed urgency defaults', async () => {
    await app();
    const rows = await q<any>('SELECT estimated_minutes, urgent_enabled, urgent_percent, urgent_minutes, urgent_capacity FROM services');
    expect(rows.length).toBeGreaterThan(200);
    expect(rows.every((row) => Number(row.estimated_minutes) >= 60 && Number(row.estimated_minutes) <= 200)).toBe(true);
    expect(rows.every((row) => Number(row.urgent_enabled) === 1 && Number(row.urgent_percent) === 30 && Number(row.urgent_capacity) === 5)).toBe(true);
    expect(rows.every((row) => Number(row.urgent_minutes) >= 15 && Number(row.urgent_minutes) <= 30)).toBe(true);
    expect(new Set(rows.map((row) => Number(row.estimated_minutes))).size).toBeGreaterThan(1);
  });

  it('applies bounded, workload-sensitive normal and urgent times with fixed urgency rules', async () => {
    const admin = await adminSession();
    const server = await app();
    const category = await request(server).post('/api/catalog/categories').set('Cookie', admin.cookie)
      .send({ title: 'خدمات SLA', description: 'تست بازه زمانی' }).expect(201);
    const simple = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
      title: 'خدمت کم‌حجم SLA', categoryId: category.body.data.id, baseFee: 100000,
      form: [{ key: 'name', label: 'نام', type: 'text', required: true }],
      documents: [], workflow: [{ title: 'بررسی' }],
    }).expect(201);
    const complex = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
      title: 'خدمت پُرحجم SLA', categoryId: category.body.data.id, baseFee: 100000,
      form: Array.from({ length: 12 }, (_, i) => ({ key: `field_${i}`, label: `فیلد ${i}`, type: 'text' })),
      documents: Array.from({ length: 5 }, (_, i) => ({ key: `doc_${i}`, title: `مدرک ${i}`, required: true })),
      workflow: Array.from({ length: 6 }, (_, i) => ({ title: `مرحله ${i}` })),
    }).expect(201);

    expect(simple.body.data.estimatedMinutes).toBeGreaterThanOrEqual(60);
    expect(complex.body.data.estimatedMinutes).toBeGreaterThan(simple.body.data.estimatedMinutes);
    for (const service of [simple.body.data, complex.body.data]) {
      expect(service.estimatedMinutes).toBeGreaterThanOrEqual(60);
      expect(service.estimatedMinutes).toBeLessThanOrEqual(200);
      expect(service.urgentEnabled).toBe(true);
      expect(service.urgentPercent).toBe(30);
      expect(service.urgentCapacity).toBe(5);
      expect(service.urgentMinutes).toBeGreaterThanOrEqual(15);
      expect(service.urgentMinutes).toBeLessThanOrEqual(30);
    }
  });

  it('rejects out-of-range manual SLA values and cannot disable urgency', async () => {
    const admin = await adminSession();
    const server = await app();
    const category = await request(server).post('/api/catalog/categories').set('Cookie', admin.cookie)
      .send({ title: 'خدمات SLA دوم', description: 'تست بازه زمانی' }).expect(201);
    const created = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
      title: 'خدمت SLA', categoryId: category.body.data.id, baseFee: 1000,
      estimatedMinutes: 120, urgentMinutes: 20,
    }).expect(201);
    await request(server).patch(`/api/catalog/services/${created.body.data.id}`).set('Cookie', admin.cookie)
      .send({ estimatedMinutes: 201 }).expect(400);
    await request(server).patch(`/api/catalog/services/${created.body.data.id}`).set('Cookie', admin.cookie)
      .send({ urgentMinutes: 31 }).expect(400);
    const updated = await request(server).patch(`/api/catalog/services/${created.body.data.id}`).set('Cookie', admin.cookie)
      .send({ urgentEnabled: false, urgentPercent: 1, urgentCapacity: 0, estimatedMinutes: 100, urgentMinutes: 18 }).expect(200);
    expect(updated.body.data).toMatchObject({ urgentEnabled: true, urgentPercent: 30, urgentCapacity: 5, urgentMinutes: 18, estimatedMinutes: 100 });
  });
});
