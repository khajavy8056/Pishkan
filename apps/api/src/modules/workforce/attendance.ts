import { one, run } from '../../db/index.js';
import { tehranNow } from '../../lib/tehran-time.js';
import { writeAudit } from '../audit/service.js';

/**
 * Attendance is a pair of instants with a reason attached.
 *
 * The pair was already stored; the reason was not. That is why a four-hour day
 * and a day someone simply forgot to close looked identical in the report, and
 * why signing out left a shift open forever. Everything that closes a row goes
 * through here so the four exits — normal, early, automatic-on-sign-out, and the
 * office's correction — are recorded the same way and audited the same way.
 */

export type CheckoutSource = 'self' | 'early' | 'auto_logout' | 'admin';

export interface OpenAttendance {
  id: string;
  user_id: string;
  shift_id: string | null;
  check_in: string;
  check_out?: string | null;
  note: string | null;
}

/** Tehran wall-clock date of an instant, as `YYYY-MM-DD`. */
export function tehranDateOf(iso: string): string {
  return tehranNow(new Date(iso)).date;
}

/** The UTC instant a Tehran calendar day started — the start of the report range. */
export function tehranDayStartIso(date: string): string {
  return new Date(`${date}T00:00:00+03:30`).toISOString();
}

/** Minutes worked so far; an open row counts up to `now` so «چند ساعت» is live. */
export function attendanceTiming(row: any, nowMs = Date.now()) {
  const inMs = row?.check_in ? new Date(row.check_in).getTime() : NaN;
  if (Number.isNaN(inMs)) return { date: '', workedMinutes: 0, open: false };
  const open = !row.check_out;
  const outMs = open ? nowMs : new Date(row.check_out).getTime();
  const workedMinutes = Math.max(0, Math.round(((Number.isNaN(outMs) ? nowMs : outMs) - inMs) / 60000));
  return { date: tehranDateOf(row.check_in), workedMinutes, open };
}

/** The employee's one row that is still open — whichever day it started on. */
export function findOpenAttendance(userId: string) {
  return one<OpenAttendance>(
    'SELECT id, user_id, shift_id, check_in, note FROM attendance WHERE user_id = ? AND check_out IS NULL ORDER BY check_in DESC LIMIT 1',
    [userId],
  );
}

/** The shift that governs a Tehran day, if one was scheduled. */
export function shiftOnDay(userId: string, date: string) {
  return one<any>(
    "SELECT id, start_time, end_time FROM shifts WHERE user_id = ? AND shift_date = ? AND status NOT IN ('leave','absent') ORDER BY start_time ASC LIMIT 1",
    [userId, date],
  );
}

/** End of that day's shift as an instant, or null when nothing was scheduled. */
export function shiftEndAt(shift: { end_time?: string } | null | undefined, date: string): number | null {
  if (!shift?.end_time) return null;
  const end = new Date(`${date}T${shift.end_time}:00+03:30`).getTime();
  return Number.isNaN(end) ? null : end;
}

export interface CloseResult {
  closed: boolean;
  id?: string;
  checkOut?: string;
  minutes?: number;
  date?: string;
  early?: boolean;
}

/**
 * Close an open row with a real exit instant.
 *
 * Deliberately *not* driven by the browser: a closed tab, a dropped connection
 * or a backgrounded phone must never produce an exit, because that would invent
 * hours for someone who is still at work. Only an explicit action — pressing
 * «ثبت خروج», signing out, or the office correcting the row — calls this.
 */
export async function closeAttendance(params: {
  userId: string;
  rowId?: string;
  at?: Date;
  source: CheckoutSource;
  reason?: string | null;
  note?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  ip?: string;
}): Promise<CloseResult> {
  const open = params.rowId
    ? await one<OpenAttendance>('SELECT id, user_id, shift_id, check_in, check_out, note FROM attendance WHERE id = ? AND user_id = ?', [params.rowId, params.userId])
    : await findOpenAttendance(params.userId);
  if (!open || open.check_out) return { closed: false };

  const at = params.at ?? new Date();
  const date = tehranDateOf(open.check_in);
  const shift = await shiftOnDay(params.userId, date);
  const end = shiftEndAt(shift, date);
  const early = end !== null && at.getTime() < end;
  const minutes = Math.max(0, Math.round((at.getTime() - new Date(open.check_in).getTime()) / 60000));

  await run(
    `UPDATE attendance SET check_out = ?, note = COALESCE(?, note),
       checkout_source = ?, early_exit_reason = ?, early_exit_note = ?
     WHERE id = ?`,
    [
      at.toISOString(),
      params.note ?? null,
      early ? (params.source === 'auto_logout' ? 'auto_logout' : params.source) : params.source,
      early ? (params.reason ?? null) : null,
      early ? (params.note ?? null) : null,
      open.id,
    ],
  );

  await writeAudit({
    actorId: params.actorId ?? params.userId,
    actorName: params.actorName ?? null,
    action: `attendance.${params.source}`,
    entityType: 'attendance',
    entityId: open.id,
    after: {
      checkOut: at.toISOString(), minutes, early, source: params.source,
      reason: params.reason ?? null, shiftId: open.shift_id, date,
    },
    ip: params.ip,
  });

  return { closed: true, id: open.id, checkOut: at.toISOString(), minutes, date, early };
}
