/**
 * Anonymous chat from the maintenance holding page (migration 050).
 *
 * While the gate is armed there is no login, so visitors talk to the office
 * through a token-addressed anonymous channel. These tests pin the whole
 * loop: a visitor opens a conversation with no account, the office sees it and
 * answers (with the support.view grant), the visitor sees the reply, closing
 * the thread stops further visitor messages, and the staff endpoints refuse
 * anonymous callers.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, createStaff, EXPERT } from './helpers.js';

let server: Awaited<ReturnType<typeof app>>;
let staff: any;
let token = '';

beforeAll(async () => {
  server = await app();
  staff = await createStaff('service_expert', EXPERT);
});

describe('maintenance holding-page chat', () => {
  it('a visitor with no account can open a conversation', async () => {
    const created = await request(server).post('/api/maintenance-chat/chats').send({
      name: 'راهنمای مهمان', phone: '09123334455', message: 'سلام؛ پرونده‌ام را چگونه پیگیری کنم؟',
    });
    expect(created.status).toBe(201);
    expect(typeof created.body.data.token).toBe('string');
    expect(created.body.data.token.length).toBeGreaterThan(20);
    token = created.body.data.token;
  });

  it('rejects an empty message', async () => {
    const res = await request(server).post('/api/maintenance-chat/chats').send({ message: ' ' });
    expect(res.status).toBe(400);
  });

  it('the visitor can read the conversation with the token only', async () => {
    const res = await request(server).get(`/api/maintenance-chat/chats/${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.messages).toHaveLength(1);
    expect(res.body.data.messages[0].sender).toBe('customer');
    // no PII beyond what the visitor typed, and never the token itself
    expect(JSON.stringify(res.body)).not.toContain(token);
  });

  it('an unknown token cannot read anything', async () => {
    const res = await request(server).get('/api/maintenance-chat/chats/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(res.status).toBe(404);
  });

  it('staff endpoints refuse anonymous callers', async () => {
    const res = await request(server).get('/api/maintenance-chat/staff/chats');
    expect(res.status).toBe(401);
  });

  it('staff sees the conversation, replies, and the visitor sees the reply', async () => {
    const list = await request(server).get('/api/maintenance-chat/staff/chats').set('Cookie', staff.cookie);
    expect(list.status).toBe(200);
    const found = list.body.data.find((row: any) => row.phone === '09123334455');
    expect(found).toBeTruthy();
    expect(found.unreadForStaff).toBeGreaterThanOrEqual(1);
    const chatId = found.id;

    const detail = await request(server).get(`/api/maintenance-chat/staff/chats/${chatId}`).set('Cookie', staff.cookie);
    expect(detail.status).toBe(200);
    expect(detail.body.data.messages).toHaveLength(1);

    const reply = await request(server).post(`/api/maintenance-chat/staff/chats/${chatId}/messages`)
      .set('Cookie', staff.cookie)
      .send({ body: 'سلام؛ پس از باز شدن سامانه، از بخش پیگیری با کد پرونده مراجعه کنید.' });
    expect(reply.status).toBe(200);
    expect(reply.body.data.messages).toHaveLength(2);

    const visitorView = await request(server).get(`/api/maintenance-chat/chats/${token}`);
    expect(visitorView.body.data.messages).toHaveLength(2);
    expect(visitorView.body.data.messages[1].sender).toBe('staff');
  });

  it('a visitor follow-up bumps staff unread again', async () => {
    const res = await request(server).post(`/api/maintenance-chat/chats/${token}/messages`).send({ body: 'ممنون؛ پس فقط منتظر باز شدن می‌مانم.' });
    expect(res.status).toBe(200);
    expect(res.body.data.messages).toHaveLength(3);

    const list = await request(server).get('/api/maintenance-chat/staff/chats').set('Cookie', staff.cookie);
    const found = list.body.data.find((row: any) => row.phone === '09123334455');
    expect(found.unreadForStaff).toBeGreaterThanOrEqual(1);
  });

  it('closing the conversation stops visitor messages and staff can reopen', async () => {
    const list = await request(server).get('/api/maintenance-chat/staff/chats').set('Cookie', staff.cookie);
    const chatId = list.body.data.find((row: any) => row.phone === '09123334455').id;

    const closed = await request(server).post(`/api/maintenance-chat/staff/chats/${chatId}/status`)
      .set('Cookie', staff.cookie)
      .send({ status: 'closed' });
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe('closed');

    const blocked = await request(server).post(`/api/maintenance-chat/chats/${token}/messages`).send({ body: 'باز هم هستم' });
    expect(blocked.status).toBe(400);

    const reopened = await request(server).post(`/api/maintenance-chat/staff/chats/${chatId}/status`)
      .set('Cookie', staff.cookie)
      .send({ status: 'open' });
    expect(reopened.status).toBe(200);
    expect(reopened.body.data.status).toBe('open');
  });
});
