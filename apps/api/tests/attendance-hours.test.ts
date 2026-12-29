import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, createStaff } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { id } from '../src/lib/crypto.js';

/**
 * The attendance half of «شیفت»: a person could press «ورود» and then had no
 * «خروج» anywhere, so the day never closed and the hours it was supposed to
 * produce were never computed.
 *
 * These tests pin the three things that used to be missing:
 *  1. the open session is visible in the workload the app reads, even when it
 *     started on an earlier Tehran day,
 *  2. that session can be closed — by the employee, with a real exit time, and
 *     by the office with `attendance.edit`,
 *  3. the hours are computed from the pair of instants and are reported per day.
 */
describe('attendance: open sessions, exit times and per-day hours', () => {
  const shiftOf = async (userId: string) => {
    const row = await one<any>('SELECT id FROM shifts WHERE user_id = ? LIMIT 1', [userId]);
    return row?.id ?? null;
  };

  it('checks in, exposes the open session, and closes it with a computed duration', async () => {
    const server = await app();
    const staff = await createStaff('service_expert', {
      username: `att_one_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند حضور یک',
    });

    const checkIn = await request(server).post('/api/shifts/attendance/check-in').set('Cookie', staff.cookie).expect(200);
    const attendanceId = checkIn.body.data.id as string;
    expect(attendanceId).toBeTruthy();

    const workload = await request(server).get('/api/staff/me/workload').set('Cookie', staff.cookie).expect(200);
    expect(workload.body.data.attendance).toMatchObject({ id: attendanceId, open: true });
    expect(workload.body.data.attendance.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof workload.body.data.todayMinutes).toBe('number');

    const checkOut = await request(server).post('/api/shifts/attendance/check-out').set('Cookie', staff.cookie).expect(200);
    expect(checkOut.body.data.workedMinutes).toBeGreaterThanOrEqual(0);

    const again = await request(server).post('/api/shifts/attendance/check-out').set('Cookie', staff.cookie).expect(400);
    expect(String(again.body?.error?.message ?? '')).toContain('ورود باز');

    const daily = await request(server).get('/api/shifts/attendance/daily').set('Cookie', staff.cookie).expect(200);
    expect(daily.body.data.days.length).toBe(1);
    expect(daily.body.data.days[0].sessions).toBe(1);
    expect(daily.body.data.days[0].open).toBe(false);
  });

  it('never leaves a stale session stranded: yesterday\'s open shift blocks check-in by name and can be closed with its real exit time', async () => {
    const server = await app();
    const staff = await createStaff('service_expert', {
      username: `att_two_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند حضور دو',
    });
    const userId = (await request(server).get('/api/auth/me').set('Cookie', staff.cookie)).body.data.id as string;

    // A row left open two days ago — exactly what the office kept finding.
    const staleIn = new Date(Date.now() - 2 * 86_400_000);
    staleIn.setUTCHours(5, 0, 0, 0); // 08:30 Tehran
    const staleId = id('att');
    await run(
      `INSERT INTO attendance (id, user_id, shift_id, check_in, status, minutes_late, created_at)
       VALUES (?, ?, ?, ?, 'present', 0, ?)`,
      [staleId, userId, await shiftOf(userId), staleIn.toISOString(), new Date().toISOString()],
    );

    const workload = await request(server).get('/api/staff/me/workload').set('Cookie', staff.cookie).expect(200);
    expect(workload.body.data.attendance.id).toBe(staleId);
    expect(workload.body.data.attendance.open).toBe(true);

    const blocked = await request(server).post('/api/shifts/attendance/check-in').set('Cookie', staff.cookie).expect(409);
    expect(String(blocked.body?.error?.message ?? '')).toContain('باز مانده');

    // The employee closes the old day at its real exit time, not «now» — which
    // would have added two whole days of invented hours to the report.
    const exit = new Date(staleIn.getTime() + 8 * 3600 * 1000);
    const closed = await request(server).post('/api/shifts/attendance/check-out').set('Cookie', staff.cookie)
      .send({ id: staleId, checkOut: exit.toISOString() }).expect(200);
    expect(closed.body.data.workedMinutes).toBe(480);

    const future = await request(server).post('/api/shifts/attendance/check-out').set('Cookie', staff.cookie)
      .send({ id: staleId, checkOut: new Date(Date.now() + 3600_000).toISOString() }).expect(409);
    expect(String(future.body?.error?.message ?? '')).toContain('قبلاً');

    const today = await request(server).post('/api/shifts/attendance/check-in').set('Cookie', staff.cookie).expect(200);
    expect(today.body.data.id).toBeTruthy();
  });

  it('lets the office correct an attendee who forgot to check out', async () => {
    const server = await app();
    const admin = await adminSession();
    const staff = await createStaff('service_expert', {
      username: `att_three_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند حضور سه',
    });
    const userId = (await request(server).get('/api/auth/me').set('Cookie', staff.cookie)).body.data.id as string;
    const inAt = new Date(Date.now() - 6 * 3600_000);
    const attendanceId = id('att');
    await run(
      `INSERT INTO attendance (id, user_id, shift_id, check_in, status, minutes_late, created_at)
       VALUES (?, ?, NULL, ?, 'present', 0, ?)`,
      [attendanceId, userId, inAt.toISOString(), new Date().toISOString()],
    );

    const list = await request(server).get('/api/shifts/attendance/list').set('Cookie', admin.cookie).expect(200);
    const row = list.body.data.find((item: any) => item.id === attendanceId);
    expect(row.open).toBe(true);
    expect(row.workedMinutes).toBeGreaterThanOrEqual(360);

    const bad = await request(server).patch(`/api/shifts/attendance/${attendanceId}`).set('Cookie', admin.cookie)
      .send({ checkOut: new Date(inAt.getTime() - 60_000).toISOString() }).expect(400);
    expect(String(bad.body?.error?.message ?? '')).toContain('بعد از ساعت ورود');

    const fixed = await request(server).patch(`/api/shifts/attendance/${attendanceId}`).set('Cookie', admin.cookie)
      .send({ checkOut: new Date(inAt.getTime() + 5 * 3600_000).toISOString(), note: 'خروج فراموش شد' }).expect(200);
    expect(fixed.body.data.workedMinutes).toBe(300);

    const daily = await request(server).get(`/api/shifts/attendance/daily?userId=${userId}`).set('Cookie', admin.cookie).expect(200);
    expect(daily.body.data.days.length).toBe(1);
    expect(daily.body.data.days[0].minutes).toBe(300);
    expect(daily.body.data.days[0].userName).toContain('کارمند حضور سه');
  });

  it('creates a whole range of shifts in one request, one per matching weekday', async () => {
    const server = await app();
    const admin = await adminSession();
    const staff = await createStaff('service_expert', {
      username: `att_four_${Date.now()}`, password: 'Shift#12345', fullName: 'کارمند حضور چهار',
    });
    const userId = (await request(server).get('/api/auth/me').set('Cookie', staff.cookie)).body.data.id as string;

    const created = await request(server).post('/api/shifts').set('Cookie', admin.cookie).send({
      userId, date: '2032-03-01', startTime: '09:00', endTime: '17:00',
      repeat: { until: '2032-03-14', weekdays: [6, 0, 1, 2, 3] },
    }).expect(201);
    // 2032-03-01 is a Monday: two working weeks minus the Friday/Saturday off days.
    expect(created.body.data.count).toBeGreaterThanOrEqual(9);

    const rows = await request(server).get(`/api/shifts?userId=${userId}&from=2032-03-01&to=2032-03-14`)
      .set('Cookie', admin.cookie).expect(200);
    const dates = rows.body.data.map((row: any) => row.date).sort();
    expect(new Set(dates).size).toBe(dates.length);
    expect(dates[0]).toBe('2032-03-01');
    expect(dates.every((date: string) => {
      const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 1) % 7;
      return [6, 0, 1, 2, 3].includes(weekday);
    })).toBe(true);
  });
});
