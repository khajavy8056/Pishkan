import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, createStaff } from './helpers.js';
import { one, q } from '../src/db/index.js';
import { tehranNow } from '../src/lib/tehran-time.js';

/**
 * The three ways a shift can end, and the one way it must never end by accident.
 *
 *  - normal  → at or after the shift's end time, no explanation needed
 *  - early   → before it, with a reason the employee must give
 *  - sign-out → the row closes itself, because signing out is leaving
 *  - a closed tab, a dead connection, an expired session → nothing happens
 */
async function shiftToday(userId: string, startTime: string, endTime: string) {
  const { date } = tehranNow();
  const row = await one<any>('SELECT id FROM shifts WHERE user_id = ? AND shift_date = ?', [userId, date]);
  if (row) return row.id;
  const created = await request(await app()).post('/api/shifts').set('Cookie', (await adminSession()).cookie)
    .send({ userId, date, startTime, endTime }).expect(201);
  return created.body.data.ids[0] as string;
}

describe('attendance exits: early, normal, on sign-out', () => {
  it('refuses an early exit until a reason is given, then records it everywhere', async () => {
    const server = await app();
    const staff = await createStaff('service_expert', {
      username: `exit_early_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند خروج زودهنگام',
    });
    const userId = (await request(server).get('/api/auth/me').set('Cookie', staff.cookie)).body.data.id as string;
    // A shift that ends far in the future, so «now» is always an early exit.
    await shiftToday(userId, '00:05', '23:55');

    const checkIn = await request(server).post('/api/shifts/attendance/check-in').set('Cookie', staff.cookie).expect(200);
    const attendanceId = checkIn.body.data.id as string;

    const workload = await request(server).get('/api/staff/me/workload').set('Cookie', staff.cookie).expect(200);
    expect(workload.body.data.earlyExitRequired).toBe(true);
    expect(workload.body.data.shift.endsAt).toMatch(/Z$/);

    // The rule holds on the server, not only in the dialog.
    const refused = await request(server).post('/api/shifts/attendance/check-out').set('Cookie', staff.cookie).expect(400);
    expect(String(refused.body?.error?.message ?? '')).toContain('دلیل خروج زودهنگام');
    expect((await one<any>('SELECT check_out FROM attendance WHERE id = ?', [attendanceId])).check_out).toBeNull();

    const accepted = await request(server).post('/api/shifts/attendance/check-out').set('Cookie', staff.cookie)
      .send({ reason: 'مشکل شخصی', note: 'مراجعه به پزشک با هماهنگی مدیر دفتر' }).expect(200);
    expect(accepted.body.data.early).toBe(true);
    expect(accepted.body.data.source).toBe('early');

    const row = await one<any>('SELECT * FROM attendance WHERE id = ?', [attendanceId]);
    expect(row.check_out).toBeTruthy();
    expect(row.checkout_source).toBe('early');
    expect(row.early_exit_reason).toBe('مشکل شخصی');
    expect(row.early_exit_note).toContain('پزشک');

    // Visible where the office looks: the list, the daily report, and the audit.
    const admin = await adminSession();
    const list = await request(server).get('/api/shifts/attendance/list').set('Cookie', admin.cookie).expect(200);
    const listed = list.body.data.find((item: any) => item.id === attendanceId);
    expect(listed.checkoutSource).toBe('early');
    expect(listed.earlyExitReason).toBe('مشکل شخصی');
    expect(listed.earlyExitNote).toContain('پزشک');

    const daily = await request(server).get(`/api/shifts/attendance/daily?userId=${userId}`).set('Cookie', admin.cookie).expect(200);
    expect(daily.body.data.days[0].earlyExits).toBe(1);
    expect(daily.body.data.days[0].earlyReasons).toContain('مشکل شخصی');

    const audit = await one<any>(
      "SELECT * FROM audit_logs WHERE action = 'attendance.early' AND entity_id = ?", [attendanceId],
    );
    expect(audit).toBeTruthy();
    expect(String(audit.after_data)).toContain('مشکل شخصی');
  });

  it('asks for nothing when the shift has already ended', async () => {
    const server = await app();
    const staff = await createStaff('service_expert', {
      username: `exit_normal_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند خروج عادی',
    });
    const userId = (await request(server).get('/api/auth/me').set('Cookie', staff.cookie)).body.data.id as string;
    // Ends at 00:01 Tehran — always in the past, so «now» is never early.
    await shiftToday(userId, '00:00', '00:01');

    await request(server).post('/api/shifts/attendance/check-in').set('Cookie', staff.cookie).expect(200);
    const workload = await request(server).get('/api/staff/me/workload').set('Cookie', staff.cookie).expect(200);
    expect(workload.body.data.earlyExitRequired).toBe(false);

    const out = await request(server).post('/api/shifts/attendance/check-out').set('Cookie', staff.cookie).expect(200);
    expect(out.body.data.early).toBe(false);
    const row = await one<any>('SELECT checkout_source, early_exit_reason FROM attendance WHERE user_id = ? AND check_out IS NOT NULL ORDER BY check_in DESC LIMIT 1', [userId]);
    expect(row.checkout_source).toBe('self');
    expect(row.early_exit_reason).toBeNull();
  });

  it('closes the open shift when the employee signs out — in the API, not the browser', async () => {
    const server = await app();
    const staff = await createStaff('service_expert', {
      username: `exit_logout_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند خروج از حساب',
    });
    const userId = (await request(server).get('/api/auth/me').set('Cookie', staff.cookie)).body.data.id as string;

    // No shift at all: signing out must not invent an attendance row.
    const before = await one<{ c: number }>('SELECT COUNT(*) AS c FROM attendance WHERE user_id = ?', [userId]);
    await request(server).post('/api/auth/logout').set('Cookie', staff.cookie).expect(200);
    const after = await one<{ c: number }>('SELECT COUNT(*) AS c FROM attendance WHERE user_id = ?', [userId]);
    expect(Number(after?.c ?? 0)).toBe(Number(before?.c ?? 0));

    // With an open shift: signing out is leaving, so the row closes and says why.
    const second = await createStaff('service_expert', {
      username: `exit_logout2_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند خروج از حساب دو',
    });
    const secondId = (await request(server).get('/api/auth/me').set('Cookie', second.cookie)).body.data.id as string;
    // A shift that has not ended yet: signing out now is an early exit, so the
    // reason is recorded as well as the source.
    await shiftToday(secondId, '00:05', '23:55');
    const checkIn = await request(server).post('/api/shifts/attendance/check-in').set('Cookie', second.cookie).expect(200);
    const attendanceId = checkIn.body.data.id as string;

    const logout = await request(server).post('/api/auth/logout').set('Cookie', second.cookie).expect(200);
    expect(logout.body.data.shiftClosed).toBe(true);

    const row = await one<any>('SELECT * FROM attendance WHERE id = ?', [attendanceId]);
    expect(row.check_out).toBeTruthy();
    expect(row.checkout_source).toBe('auto_logout');
    expect(row.early_exit_reason).toBe('خروج از حساب');

    const audit = await one<any>(
      "SELECT * FROM audit_logs WHERE action = 'attendance.auto_logout' AND entity_id = ?", [attendanceId],
    );
    expect(audit).toBeTruthy();
  });

  it('a finished shift is not closed again by a second sign-out, and a live session is never closed by idleness', async () => {
    const server = await app();
    const staff = await createStaff('service_expert', {
      username: `exit_idle_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند بی‌تحرک',
    });
    const userId = (await request(server).get('/api/auth/me').set('Cookie', staff.cookie)).body.data.id as string;
    const checkIn = await request(server).post('/api/shifts/attendance/check-in').set('Cookie', staff.cookie).expect(200);
    const attendanceId = checkIn.body.data.id as string;

    // Polling the app, opening screens, an expired session: none of these is a
    // sign-out, so none of them may close the row. A dropped network cannot
    // reach the server at all — this asserts the requests that *do* reach it.
    await request(server).get('/api/auth/me').set('Cookie', staff.cookie).expect(200);
    await request(server).get('/api/staff/me/workload').set('Cookie', staff.cookie).expect(200);
    await request(server).get('/api/notifications').set('Cookie', staff.cookie);
    const untouched = await one<any>('SELECT check_out FROM attendance WHERE id = ?', [attendanceId]);
    expect(untouched.check_out).toBeNull();

    await request(server).post('/api/auth/logout').set('Cookie', staff.cookie).expect(200);
    const closed = await one<any>('SELECT check_out, checkout_source FROM attendance WHERE id = ?', [attendanceId]);
    expect(closed.check_out).toBeTruthy();
    expect(closed.checkout_source).toBe('auto_logout');

    // Signing out twice must not rewrite the exit time.
    await request(server).post('/api/auth/logout').set('Cookie', staff.cookie).expect(200);
    const again = await one<any>('SELECT check_out FROM attendance WHERE id = ?', [attendanceId]);
    expect(again.check_out).toBe(closed.check_out);

    const rows = await q<any>('SELECT id FROM attendance WHERE user_id = ?', [userId]);
    expect(rows.length).toBe(1);
  });
});
