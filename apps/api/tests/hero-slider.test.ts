import { describe, expect, it } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';
import { adminSession, app, customerSession } from './helpers.js';

describe('landing hero slider', () => {
  it('validates and persists an ordered slider through the existing settings API', async () => {
    const server = await app(); const admin = await adminSession(); const customer = await customerSession();
    const slides = [{ downloadLabel: 'نصب اپ', imageMode: 'layers', layers: [{ id: 'layer', imageUrl: '/images/hero-glass-shield.png', x: 20, y: 30, size: 18, rotation: -5, effect: 'float', style: 'glass' }], id: 'a', imageUrl: '/images/landing-hero-building.webp', title: 'معرفی', description: 'متن', enabled: true, buttons: [{ label: 'خدمات', kind: 'url', url: '/services', enabled: true }] }, { id: 'b', imageUrl: '/images/hero-app-slide.webp', title: 'اپ', description: 'اپلیکیشن', enabled: false, buttons: [{ label: 'بازار', kind: 'bazaar', url: '', enabled: true }] }];
    const values = { 'landing.hero_slides': JSON.stringify(slides), 'landing.hero_slide_interval': 9 };
    await request(server).put('/api/settings/admin').set('Cookie', customer.cookie).send({ values }).expect(403);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values }).expect(200);
    const res = await request(server).get('/api/public/bootstrap').expect(200);
    expect(JSON.parse(res.body.data.settings['landing.hero_slides'])).toEqual(slides);
    expect(res.body.data.settings['landing.hero_slide_interval']).toBe(9);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'landing.hero_slides': JSON.stringify([{ ...slides[0], layers: [{ ...slides[0]!.layers![0], x: 101 }] }]) } }).expect(400);
    const invalid = [{ ...slides[0], buttons: [{ label: 'بد', kind: 'url', url: 'javascript:alert(1)', enabled: true }] }];
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'landing.hero_slides': JSON.stringify(invalid) } }).expect(400);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'landing.hero_slide_interval': 2 } }).expect(400);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'landing.hero_slides': '[]' } }).expect(200);
    expect((await request(server).get('/api/public/bootstrap')).body.data.settings['landing.hero_slides']).toBe('[]');
  });

  it('validates large slide lists before import without persisting them', async () => {
    const server = await app(); const admin = await adminSession(); const customer = await customerSession();
    const slides = Array.from({ length: 100 }, (_, i) => ({ id: `item-${i}`, imageUrl: '', title: `اسلاید ${i}`, description: 'م'.repeat(200), enabled: true, buttons: [] }));
    const before = (await request(server).get('/api/public/bootstrap').expect(200)).body.data.settings['landing.hero_slides'];
    const raw = JSON.stringify(slides);
    expect(raw.length).toBeGreaterThan(20_000);
    await request(server).post('/api/settings/admin/validate-hero-slides').set('Cookie', customer.cookie).send({ value: raw }).expect(403);
    const validated = await request(server).post('/api/settings/admin/validate-hero-slides').set('Cookie', admin.cookie).send({ value: raw }).expect(200);
    expect(JSON.parse(validated.body.data.value)).toHaveLength(100);
    expect((await request(server).get('/api/public/bootstrap').expect(200)).body.data.settings['landing.hero_slides']).toBe(before);
    await request(server).post('/api/settings/admin/validate-hero-slides').set('Cookie', admin.cookie).send({ value: '[' }).expect(400);
    await request(server).post('/api/settings/admin/validate-hero-slides').set('Cookie', admin.cookie).send({ value: JSON.stringify([slides[0], slides[0]]) }).expect(400);
    await request(server).put('/api/settings/admin').set('Cookie', admin.cookie).send({ values: { 'landing.hero_slides': raw } }).expect(200);
    const result = await request(server).get('/api/public/bootstrap').expect(200);
    expect(JSON.parse(result.body.data.settings['landing.hero_slides'])).toHaveLength(100);
  });

  it('only lets settings editors upload public hero images', async () => {
    const server = await app(); const admin = await adminSession(); const customer = await customerSession();
    const image = await sharp({ create: { width: 100, height: 100, channels: 4, background: { r: 173, g: 205, b: 239, alpha: 0 } } }).png().toBuffer();
    await request(server).post('/api/files/upload?purpose=landing_hero&public=true').set('Cookie', customer.cookie).attach('file', image, 'hero.png').expect(403);
    const res = await request(server).post('/api/files/upload?purpose=landing_hero&public=true').set('Cookie', admin.cookie).attach('file', image, 'hero.png').expect(201);
    expect(res.body.data.isPublic).toBe(true);
    expect(res.body.data.url).toMatch(/^\/uploads\/public\//);
    const uploaded = await request(server).get(res.body.data.url).expect(200);
    expect(await sharp(uploaded.body).metadata()).toMatchObject({ hasAlpha: true });
    expect(uploaded.body.equals(image)).toBe(true);
    await request(server).post('/api/files/upload?purpose=landing_hero&public=true').set('Cookie', admin.cookie).attach('file', Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF'), 'file.pdf').expect(400);
  });
});
