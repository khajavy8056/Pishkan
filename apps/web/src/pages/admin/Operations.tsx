import { useEffect, useRef, useState } from 'react';
import {
  Plus, CalendarClock, RefreshCw, Database, ServerCog, ShieldCheck, Download, Trash2, Play,
  AlertTriangle, CheckCircle2, XCircle, Clock, HardDrive, Users, KeyRound, Globe, Search, Wifi,
  Upload, FileArchive,
} from 'lucide-react';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import {
  Badge, Button, Card, EmptyState, ErrorState, Field, Input, Loading, Modal, Select, StatCard,
  StatusBadge, Switch, Textarea, useToast,
} from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { daysAgo, faDate, faDateTime, faNum, faTime, relative, rial } from '../../lib/format';
import { JalaliDateField } from '../../components/JalaliDateField';
import { JalaliDateTimeField } from '../../components/JalaliDateTimeField';

/* --------------------------------- shifts --------------------------------- */

const WEEKDAYS = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه', 'شنبه'];

/**
 * Weekdays for a *repeating* shift use the API's own numbering — هفتهٔ ایرانی
 * starts on شنبه — which is not the order `WEEKDAYS` above uses for templates.
 * Mixing the two silently scheduled Sundays instead of Saturdays.
 */
const REPEAT_WEEKDAYS = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];

/** «۳ ساعت و ۲۵ دقیقه» — hours as a human reads them, not a raw minute count. */
function spanText(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours <= 0) return `${faNum(rest)} دقیقه`;
  return rest ? `${faNum(hours)} ساعت و ${faNum(rest)} دقیقه` : `${faNum(hours)} ساعت`;
}

/** Local (not UTC) today: `toISOString()` is the previous day until 03:30 Tehran. */
function localToday(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function daysBetween(from: string, to: string, weekdays: number[]): number {
  if (!from || !to) return 0;
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return 0;
  let count = 0;
  for (let day = new Date(start); day <= end; day.setUTCDate(day.getUTCDate() + 1)) {
    if (weekdays.includes((day.getUTCDay() + 1) % 7)) count += 1;
  }
  return count;
}

export function AdminShifts() {
  const { can } = useAuth();
  const { notify } = useToast();
  const [shifts, setShifts] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [attendance, setAttendance] = useState<any[]>([]);
  const [changes, setChanges] = useState<any[]>([]);
  const [staff, setStaff] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [shiftModal, setShiftModal] = useState(false);
  const [templateModal, setTemplateModal] = useState(false);
  const [form, setForm] = useState<any>({ userId: '', date: localToday(), startTime: '08:00', endTime: '16:00', note: '' });
  // A week of shifts used to be seven identical trips through this modal. The
  // API has accepted `repeat` since the beginning; the form simply never offered it.
  const [repeatUntil, setRepeatUntil] = useState('');
  const [repeatDays, setRepeatDays] = useState<number[]>([6, 0, 1, 2, 3]);
  const [closeRow, setCloseRow] = useState<any | null>(null);
  const [closeAt, setCloseAt] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [closeReason, setCloseReason] = useState('');
  const [range, setRange] = useState({ from: daysAgo(6), to: localToday() });
  const [daily, setDaily] = useState<any[]>([]);
  const [dailyBusy, setDailyBusy] = useState(false);
  const [templateForm, setTemplateForm] = useState<any>({ title: '', startTime: '08:00', endTime: '16:00', weekdays: [6, 0, 1, 2, 3], capacity: 3 });

  const load = () => {
    setLoading(true);
    Promise.all([
      api.list<any>('/api/shifts'),
      api.list<any>('/api/shifts/templates').catch(() => ({ data: [] } as any)),
      api.list<any>('/api/shifts/attendance/list').catch(() => ({ data: [] } as any)),
      api.list<any>('/api/shifts/change-requests'),
      api.list<any>('/api/staff').catch(() => ({ data: [] } as any)),
    ]).then(([sh, tp, at, ch, st]) => {
      setShifts(sh.data); setTemplates(tp.data); setAttendance(at.data); setChanges(ch.data); setStaff(st.data);
    }).finally(() => setLoading(false));
  };
  useEffect(load, []);

  const plannedCount = repeatUntil ? daysBetween(form.date, repeatUntil, repeatDays) : 1;

  const createShift = async () => {
    try {
      const payload = repeatUntil
        ? { ...form, repeat: { until: repeatUntil, weekdays: repeatDays } }
        : form;
      const res = await api.post<{ data: { count: number } }>('/api/shifts', payload);
      const count = res?.data?.count ?? 1;
      notify(count > 1 ? `${faNum(count)} شیفت ثبت شد.` : 'شیفت ثبت شد.', 'success');
      setShiftModal(false);
      setRepeatUntil('');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const loadDaily = async () => {
    setDailyBusy(true);
    try {
      const res = await api.get<{ data: { days: any[] } }>(`/api/shifts/attendance/daily?from=${range.from}&to=${range.to}`);
      setDaily(res.data.days ?? []);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'گزارش حضور خوانده نشد.', 'error');
    } finally {
      setDailyBusy(false);
    }
  };
  useEffect(() => { void loadDaily(); }, []);

  const openClose = (row: any) => {
    setCloseRow(row);
    // Default to the end of that day's shift when the row is stale — «الان»
    // would turn a forgotten exit into sixteen invented hours.
    setCloseAt(row.checkIn ? new Date(row.checkIn).toISOString().slice(0, 16) : '');
    setCloseNote('');
  };

  const submitClose = async () => {
    if (!closeRow) return;
    try {
      await api.patch(`/api/shifts/attendance/${closeRow.id}`, {
        checkOut: closeAt ? new Date(closeAt).toISOString() : null,
        note: closeNote || undefined,
        earlyExitReason: closeReason || undefined,
      });
      notify('خروج ثبت شد و ساعت حضور محاسبه شد.', 'success');
      setCloseRow(null);
      load();
      void loadDaily();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const createTemplate = async () => {
    try {
      await api.post('/api/shifts/templates', { ...templateForm, capacity: Number(templateForm.capacity) });
      notify('الگوی شیفت ایجاد شد.', 'success');
      setTemplateModal(false);
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const decide = async (id: string, decision: 'approved' | 'rejected') => {
    try {
      await api.patch(`/api/shifts/change-requests/${id}`, { decision });
      notify('درخواست بررسی شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const removeShift = async (shift: any) => {
    if (!window.confirm('این شیفت حذف شود؟')) return;
    try {
      await api.delete(`/api/shifts/${shift.id}`);
      notify('شیفت حذف شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  return (
    <AppShell variant="admin">
      <PageHeader title="شیفت و حضور" description="برنامه‌ریزی شیفت کارکنان، الگوهای تکرارشونده، حضور و غیاب و درخواست‌های تغییر."
        actions={
          <div className="flex gap-2">
            {can('shifts.create') && <Button size="sm" onClick={() => setShiftModal(true)}><Plus className="size-4" /> شیفت جدید</Button>}
            {can('shifts.create') && <Button size="sm" variant="ghost" onClick={() => setTemplateModal(true)}>الگوی شیفت</Button>}
          </div>
        } />

      {loading && <Loading />}

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="شیفت‌های ثبت‌شده" value={faNum(shifts.length)} icon={<CalendarClock className="size-5" />} />
        <StatCard label="ثبت‌های حضور" value={faNum(attendance.length)} tone="emerald" icon={<Clock className="size-5" />} />
        <StatCard label="درخواست‌های در انتظار" value={faNum(changes.filter((c) => c.status === 'pending').length)} tone="amber" icon={<RefreshCw className="size-5" />} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-bold text-navy-900">شیفت‌های پیش‌رو</h2>
          {shifts.length === 0 && <EmptyState title="شیفتی ثبت نشده" />}
          <div className="max-h-96 space-y-2 overflow-y-auto scrollbar-thin">
            {shifts.slice(0, 40).map((shift) => (
              <div key={shift.id} className="flex items-center justify-between gap-2 rounded-xl bg-surface-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-navy-900">{shift.userName ?? '—'}</p>
                  <p className="text-[11px] text-navy-500">{faDate(shift.date)} • {shift.startTime}–{shift.endTime} {shift.templateTitle ? `• ${shift.templateTitle}` : ''}</p>
                </div>
                <div className="flex items-center gap-1">
                  <StatusBadge status={shift.status} />
                  {can('shifts.delete') && <Button size="sm" variant="ghost" onClick={() => removeShift(shift)} aria-label="حذف"><Trash2 className="size-3.5" /></Button>}
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 font-bold text-navy-900">الگوهای شیفت</h2>
          {templates.length === 0 && <p className="text-sm text-navy-400">الگویی تعریف نشده است.</p>}
          <div className="space-y-2">
            {templates.map((template) => (
              <div key={template.id} className="flex items-center justify-between gap-2 rounded-xl bg-surface-3 px-3 py-2">
                <div>
                  <p className="text-xs font-medium text-navy-900">{template.title}</p>
                  <p className="text-[11px] text-navy-500">
                    {template.startTime}–{template.endTime} • ظرفیت {faNum(template.capacity)}
                    {Array.isArray(template.weekdays) && template.weekdays.length > 0 ? ` • ${template.weekdays.map((d: number) => WEEKDAYS[d]).join('، ')}` : ''}
                  </p>
                </div>
                {can('shifts.delete') && (
                  <Button size="sm" variant="ghost" onClick={async () => {
                    if (!window.confirm('الگو حذف شود؟')) return;
                    await api.delete(`/api/shifts/templates/${template.id}`).catch(() => undefined);
                    load();
                  }} aria-label="حذف"><Trash2 className="size-3.5" /></Button>
                )}
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <h2 className="mb-3 font-bold text-navy-900">درخواست‌های تغییر شیفت</h2>
          {changes.length === 0 && <p className="text-sm text-navy-400">درخواستی وجود ندارد.</p>}
          <div className="space-y-2">
            {changes.map((change) => (
              <div key={change.id} className="rounded-xl bg-surface-3 px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-navy-900">
                      {change.userName} • {change.kind === 'leave' ? 'مرخصی' : change.kind === 'swap' ? 'جابه‌جایی' : 'افزودن شیفت'}
                    </p>
                    <p className="text-[11px] text-navy-500">{change.reason}</p>
                    {change.shift && <p className="text-[10px] text-navy-400">{faDate(change.shift.date)} • {change.shift.startTime}–{change.shift.endTime}</p>}
                  </div>
                  <StatusBadge status={change.status} />
                </div>
                {change.status === 'pending' && can('shifts.approve') && (
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" onClick={() => decide(change.id, 'approved')}>تأیید</Button>
                    <Button size="sm" variant="ghost" onClick={() => decide(change.id, 'rejected')}>رد</Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <h2 className="mb-1 font-bold text-navy-900">ثبت‌های حضور و ساعت کاری</h2>
          <p className="mb-3 text-[11px] leading-5 text-navy-500">
            هر ردیف یک شیفت است: ساعت ورود، ساعت خروج و مدت حضوری که از همین دو لحظه محاسبه می‌شود.
            اگر کارمندی فراموش کرد «ثبت خروج» را بزند، ردیف با برچسب «باز» می‌ماند و همین‌جا می‌توانید خروجش را ثبت کنید.
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>کارمند</th><th>تاریخ</th><th>ورود</th><th>خروج</th><th>مدت حضور</th><th>نحوهٔ خروج و دلیل</th><th>وضعیت</th><th>اقدام</th></tr></thead>
              <tbody>
                {attendance.slice(0, 25).map((row) => (
                  <tr key={row.id}>
                    <td className="text-xs">{row.userName}</td>
                    <td className="text-[11px]">{row.date ? faDate(row.date) : '—'}</td>
                    <td className="text-[11px]" dir="ltr">{faTime(row.checkIn)}</td>
                    <td className="text-[11px]" dir="ltr">{row.checkOut ? faTime(row.checkOut) : '—'}</td>
                    <td className="text-[11px] font-bold text-navy-900">
                      {row.workedMinutes ? spanText(row.workedMinutes) : '—'}
                      {row.open && <span className="ms-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">باز</span>}
                    </td>
                    <td className="text-[11px]">
                      {/* Every exit is traceable here: normal, early (with the
                          reason the employee gave), automatic on sign-out, or
                          corrected by the office. */}
                      {row.checkoutSource === 'auto_logout' && (
                        <span className="rounded-md bg-navy-900/5 px-1.5 py-0.5 text-[10px] font-bold text-navy-700">خروج از حساب</span>
                      )}
                      {row.checkoutSource === 'early' && (
                        <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800"
                          title={row.earlyExitNote ?? ''}>زودهنگام • {row.earlyExitReason ?? '—'}</span>
                      )}
                      {row.checkoutSource === 'admin' && (
                        <span className="rounded-md bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">اصلاح دفتر</span>
                      )}
                      {!row.checkoutSource && row.checkOut && <span className="text-navy-400">عادی</span>}
                      {row.earlyExitNote && (
                        <p className="mt-1 text-[10px] leading-5 text-navy-500">{row.earlyExitNote}</p>
                      )}
                    </td>
                    <td><StatusBadge status={row.status} /></td>
                    <td>
                      {can('attendance.edit') && (
                        <Button size="sm" variant={row.open ? 'ghost' : 'ghost'} onClick={() => openClose(row)}>
                          {row.open ? 'ثبت خروج' : 'اصلاح ساعت'}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {attendance.length === 0 && <p className="text-sm text-navy-400">ثبتی وجود ندارد.</p>}
        </Card>

        <Card>
          <h2 className="mb-1 font-bold text-navy-900">ساعت حضور روزانه</h2>
          <p className="mb-3 text-[11px] leading-5 text-navy-500">
            این کارمند در هر روز چند ساعت حضور داشته — جمع همهٔ شیفت‌های همان روز، به تاریخ شمسی.
          </p>
          <div className="mb-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Field label="از تاریخ"><JalaliDateField value={range.from} onChange={(value) => setRange({ ...range, from: value })} /></Field>
            <Field label="تا تاریخ"><JalaliDateField value={range.to} onChange={(value) => setRange({ ...range, to: value })} /></Field>
            <div className="flex items-end"><Button size="sm" onClick={() => void loadDaily()} loading={dailyBusy}>نمایش</Button></div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>تاریخ</th><th>کارمند</th><th>تعداد شیفت</th><th>ساعت حضور</th></tr></thead>
              <tbody>
                {daily.slice(0, 30).map((row) => (
                  <tr key={`${row.userId}-${row.date}`}>
                    <td className="text-[11px]">{faDate(row.date)}</td>
                    <td className="text-xs">{row.userName}</td>
                    <td className="text-[11px]">{faNum(row.sessions)}</td>
                    <td className="text-[11px] font-bold text-navy-900">
                      {spanText(row.minutes)}
                      {row.open && <span className="ms-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">باز</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {daily.length === 0 && <p className="text-sm text-navy-400">در این بازه ثبتی نیست.</p>}
        </Card>
      </div>

      <Modal open={shiftModal} onClose={() => setShiftModal(false)} title="ثبت شیفت"
        footer={<><Button variant="ghost" onClick={() => setShiftModal(false)}>انصراف</Button>
          <Button onClick={createShift} disabled={!form.userId || (Boolean(repeatUntil) && plannedCount === 0)}>
            {repeatUntil ? `ثبت ${faNum(plannedCount)} شیفت` : 'ثبت'}
          </Button></>}>
        <div className="space-y-3">
          <Field label="کارمند" required>
            <Select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })} placeholder="انتخاب کارمند"
              options={staff.map((s) => ({ value: s.id, label: `${s.fullName} (${s.roleName ?? s.roleCode})` }))} />
          </Field>
          <Field label={repeatUntil ? 'از تاریخ' : 'تاریخ'} required>
            <JalaliDateField value={form.date} onChange={(e) => setForm({ ...form, date: e })} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="ساعت شروع"><Input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} dir="ltr" /></Field>
            <Field label="ساعت پایان"><Input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} dir="ltr" /></Field>
          </div>

          <div className="rounded-xl border border-navy-900/8 bg-surface-3 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-bold text-navy-900">این شیفت تک‌روز است یا یک بازه؟</p>
                <p className="text-[11px] leading-5 text-navy-500">
                  برای یک هفته یا یک ماه، بازه را بدهید؛ هر روزِ انتخابی یک شیفت مستقل می‌شود.
                </p>
              </div>
              <div className="flex overflow-hidden rounded-lg border border-navy-900/10">
                <button type="button" onClick={() => setRepeatUntil('')}
                  className={`px-3 py-1.5 text-[11px] font-bold ${repeatUntil ? 'bg-surface text-navy-600' : 'bg-brand-600 text-white'}`}>
                  یک روز
                </button>
                <button type="button" onClick={() => setRepeatUntil(repeatUntil || form.date || localToday())}
                  className={`px-3 py-1.5 text-[11px] font-bold ${repeatUntil ? 'bg-brand-600 text-white' : 'bg-surface text-navy-600'}`}>
                  بازهٔ چندروزه
                </button>
              </div>
            </div>

            {Boolean(repeatUntil) && (
              <div className="mt-3 space-y-3">
                <Field label="تا تاریخ" required hint="شامل همین روز.">
                  <JalaliDateField value={repeatUntil} min={form.date || undefined} onChange={(value) => setRepeatUntil(value)} clearable={false} />
                </Field>
                <div>
                  <p className="label mb-1.5">روزهای هفته</p>
                  <div className="flex flex-wrap gap-1.5">
                    {REPEAT_WEEKDAYS.map((label, index) => {
                      const active = repeatDays.includes(index);
                      return (
                        <button key={label} type="button"
                          aria-pressed={active}
                          onClick={() => setRepeatDays(active ? repeatDays.filter((d) => d !== index) : [...repeatDays, index])}
                          className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition ${active ? 'bg-brand-600 text-white shadow-sm' : 'bg-surface text-navy-600 ring-1 ring-inset ring-navy-900/10'}`}>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <p className={`mt-2 text-[11px] font-bold ${plannedCount === 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                    {plannedCount === 0
                      ? 'در این بازه و با این روزها هیچ شیفتی ساخته نمی‌شود.'
                      : `${faNum(plannedCount)} شیفت در این بازه ساخته می‌شود.`}
                  </p>
                  <p className="mt-1 text-[10px] leading-5 text-navy-400">
                    روزهایی که از قبل شیفتِ همان ساعت دارند دوباره ساخته نمی‌شوند؛ هم‌پوشانی هم رد می‌شود.
                  </p>
                </div>
              </div>
            )}
          </div>

          <Field label="یادداشت"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={Boolean(closeRow)} onClose={() => setCloseRow(null)} title="ثبت خروج و اصلاح ساعت حضور"
        footer={<><Button variant="ghost" onClick={() => setCloseRow(null)}>انصراف</Button><Button onClick={submitClose}>ثبت</Button></>}>
        {closeRow && (
          <div className="space-y-3">
            <p className="rounded-xl bg-surface-3 p-3 text-[12px] leading-6 text-navy-700">
              {closeRow.userName} • {closeRow.date ? faDate(closeRow.date) : ''} • ورود {faTime(closeRow.checkIn)}
              {closeRow.checkOut ? ` • خروج ${faTime(closeRow.checkOut)}` : ' • بدون خروج ثبت‌شده'}
            </p>
            <Field label="ساعت ورود" hint="اگر اشتباه ثبت شده، اصلاحش کنید.">
              <JalaliDateTimeField value={closeRow.checkIn ? new Date(closeRow.checkIn).toISOString().slice(0, 16) : ''}
                onChange={(value) => setCloseRow({ ...closeRow, checkIn: value ? new Date(value).toISOString() : closeRow.checkIn })} />
            </Field>
            <Field label="ساعت خروج" hint="خالی بگذارید تا ردیف باز بماند.">
              <JalaliDateTimeField value={closeAt} clearable onChange={(value) => setCloseAt(value)} />
            </Field>
            <Field label="دلیل خروج زودهنگام (در صورت وجود)">
              <Select value={closeReason} onChange={(e) => setCloseReason(e.target.value)} placeholder="بدون دلیل خاص"
                options={[
                  { value: 'انجام کار ضروری', label: 'انجام کار ضروری' },
                  { value: 'مشکل شخصی', label: 'مشکل شخصی' },
                  { value: 'هماهنگی با مدیر دفتر', label: 'هماهنگی با مدیر دفتر' },
                  { value: 'خروج از حساب', label: 'خروج از حساب' },
                  { value: 'سایر موارد', label: 'سایر موارد' },
                ]} />
            </Field>
            <Field label="یادداشت"><Input value={closeNote} onChange={(e) => setCloseNote(e.target.value)} placeholder="مثلاً: خروج فراموش شد، طبق اعلام کارمند" /></Field>
            <p className="text-[11px] leading-5 text-navy-500">
              مدت حضور از همین دو زمان محاسبه و در گزارش روزانه ثبت می‌شود. همهٔ تغییرات در گزارش رویدادها (Audit) می‌مانند.
            </p>
          </div>
        )}
      </Modal>

      <Modal open={templateModal} onClose={() => setTemplateModal(false)} title="الگوی شیفت"
        footer={<><Button variant="ghost" onClick={() => setTemplateModal(false)}>انصراف</Button><Button onClick={createTemplate} disabled={templateForm.title.length < 2}>ایجاد</Button></>}>
        <div className="space-y-3">
          <Field label="عنوان" required><Input value={templateForm.title} onChange={(e) => setTemplateForm({ ...templateForm, title: e.target.value })} placeholder="شیفت صبح" /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="شروع"><Input type="time" value={templateForm.startTime} onChange={(e) => setTemplateForm({ ...templateForm, startTime: e.target.value })} dir="ltr" /></Field>
            <Field label="پایان"><Input type="time" value={templateForm.endTime} onChange={(e) => setTemplateForm({ ...templateForm, endTime: e.target.value })} dir="ltr" /></Field>
          </div>
          <Field label="ظرفیت"><Input type="number" value={templateForm.capacity} onChange={(e) => setTemplateForm({ ...templateForm, capacity: Number(e.target.value) })} /></Field>
          <div>
            <p className="label">روزهای هفته</p>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((day, index) => (
                <button key={day} type="button"
                  onClick={() => setTemplateForm({
                    ...templateForm,
                    weekdays: templateForm.weekdays.includes(index)
                      ? templateForm.weekdays.filter((d: number) => d !== index)
                      : [...templateForm.weekdays, index],
                  })}
                  className={clsx('rounded-lg px-2.5 py-1 text-xs ring-1 transition',
                    templateForm.weekdays.includes(index) ? 'bg-brand-700 text-white ring-brand-700' : 'bg-surface text-navy-600 ring-line')}>
                  {day}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Modal>
    </AppShell>
  );
}

/* --------------------------------- system --------------------------------- */

/** Upload a backup package with real progress (fetch has no upload progress). */
function uploadRestorePackage(file: File, onProgress: (pct: number) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/system/backups/restore-upload');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && json.ok) resolve(json.data);
        else reject(new ApiFailure(xhr.status, json.error ?? { code: 'error', message: 'خطا در بارگذاری فایل' }));
      } catch {
        reject(new ApiFailure(xhr.status, { code: 'error', message: 'پاسخ سرور قابل خواندن نبود.' }));
      }
    };
    xhr.onerror = () => reject(new ApiFailure(0, { code: 'network', message: 'خطای شبکه هنگام بارگذاری فایل.' }));
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

const RESTORE_STAGES: Record<string, number> = {
  staged: 5, verifying: 15, safety_backup: 35, swapping: 60, migrating: 80, finalizing: 92, done: 100, failed: 100,
};

export function AdminSystem() {
  const { can, logout } = useAuth();
  const { notify } = useToast();
  const [status, setStatus] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [backups, setBackups] = useState<{ items: any[]; status?: any }>({ items: [] });
  const [backupJob, setBackupJob] = useState<{ status: string; progress: number; message: string; error?: string | null; result?: any } | null>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [domain, setDomain] = useState<any>(null);
  const [media, setMedia] = useState<any>(null);
  const [mediaDiagnostics, setMediaDiagnostics] = useState<any>(null);
  const [lan, setLan] = useState<any>(null);
  const [pruneResult, setPruneResult] = useState<any>(null);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [restoreModal, setRestoreModal] = useState<any>(null);
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [restorePassword, setRestorePassword] = useState('');
  const [portableBackup, setPortableBackup] = useState<any>(null);
  const [portablePhrase, setPortablePhrase] = useState('');
  const [portableRepeat, setPortableRepeat] = useState('');
  const [portablePassword, setPortablePassword] = useState('');
  const [portableBusy, setPortableBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  // off-server transfers
  const [transfers, setTransfers] = useState<any[]>([]);
  const [transferBusy, setTransferBusy] = useState<string | null>(null);
  const [lastTransfer, setLastTransfer] = useState<{ backupId: string; targets: { target: string; uploaded: number; failed: number; errors: string[] }[]; pruned?: number; retentionError?: string } | null>(null);
  const [externalTest, setExternalTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [externalTesting, setExternalTesting] = useState(false);
  const [retentionIncidents, setRetentionIncidents] = useState<{ id: string; backup_id: string; status: string; parts: { target: string; remote_path: string; status: string }[] }[]>([]);
  const [retentionUnavailable, setRetentionUnavailable] = useState(false);
  const [reviewIncident, setReviewIncident] = useState<string | null>(null);
  const [reviewPassword, setReviewPassword] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  // one-file restore from an uploaded package
  const [pkgFile, setPkgFile] = useState<File | null>(null);
  const [pkgProgress, setPkgProgress] = useState<number | null>(null);
  const [pkgJob, setPkgJob] = useState<any>(null);
  const [pkgConfirm, setPkgConfirm] = useState('');
  const [pkgPassword, setPkgPassword] = useState('');
  const [pkgBusy, setPkgBusy] = useState(false);
  const [pkgDone, setPkgDone] = useState(false);
  const pkgPollRef = useRef<number | null>(null);
  const pkgStageRef = useRef<string>('');
  const pkgInputRef = useRef<HTMLInputElement | null>(null);

  const load = () => {
    setLoading(true);
    setError('');
    Promise.all([
      api.get<{ data: any }>('/api/system/status'),
      api.get<{ data: any }>('/api/settings/system-health').catch(() => null),
      api.list<any>('/api/system/backups').catch(() => ({ data: [] } as any)),
      api.list<any>('/api/system/sessions').catch(() => ({ data: [] } as any)),
      api.get<{ data: any }>('/api/settings/domain-check').catch(() => null),
      api.get<{ data: any }>('/api/files/media/stats').catch(() => null),
      api.get<{ data: any }>('/api/files/media/diagnostics').catch(() => null),
      api.get<{ data: any }>('/api/system/lan').catch(() => null),
      api.get<{ data: any[] }>('/api/system/backups/transfers').catch(() => ({ data: [] as any[] })),
      api.get<{ data: typeof retentionIncidents }>('/api/system/backups/retention/incidents').catch(() => null),
    ]).then(([st, hl, bk, ss, dm, md, mdg, lanInfo, tr, incidents]) => {
      setStatus(st.data); setHealth(hl?.data ?? null);
      setBackups({ items: bk.data, status: (bk as any).meta ?? null });
      setSessions(ss.data); setDomain(dm?.data ?? null);
      setMedia(md?.data ?? null); setMediaDiagnostics(mdg?.data ?? null);
      setLan(lanInfo?.data ?? null);
      setTransfers(tr.data);
      setRetentionIncidents(incidents?.data ?? []);
      setRetentionUnavailable(!incidents);
    }).catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت وضعیت'))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const createBackup = async () => {
    setBusy(true);
    setLastTransfer(null);
    try {
      const started = await api.post<{ data: { id: string } }>('/api/system/backups/jobs', { note: 'پشتیبان دستی از پنل مدیریت' });
      setBackupJob({ status: 'running', progress: 0, message: 'در انتظار شروع پشتیبان‌گیری' });
      for (;;) {
        const res = await api.get<{ data: { status: string; progress: number; message: string; error?: string | null; result?: any } }>(`/api/system/backups/jobs/${encodeURIComponent(started.data.id)}`);
        const job = res.data;
        setBackupJob(job);
        if (job.status !== 'running') {
          const transfer = job.result?.transfer;
          if (transfer?.targets) setLastTransfer({ backupId: transfer.backupId, targets: transfer.targets, pruned: transfer.pruned, retentionError: transfer.retentionError });
          notify(job.message, job.status === 'done' ? 'success' : 'error');
          load();
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    } finally { setBusy(false); }
  };

  const reviewRetention = async () => {
    if (!reviewIncident) return;
    setReviewBusy(true);
    try {
      await api.post(`/api/system/backups/retention/incidents/${encodeURIComponent(reviewIncident)}/review`, { confirmation: 'REVIEWED', password: reviewPassword });
      setReviewIncident(null); setReviewPassword('');
      notify('بررسی ثبت شد؛ فایلی حذف یا بازیابی نشد.', 'success');
      load();
    } catch (err) { notify(err instanceof ApiFailure ? err.message : 'ثبت بررسی ناموفق بود.', 'error'); }
    finally { setReviewBusy(false); }
  };

  const testExternal = async () => {
    setExternalTesting(true);
    setExternalTest(null);
    try {
      const res = await api.post<{ data: { ok: boolean; message: string } }>('/api/system/backups/external/test');
      setExternalTest(res.data);
      notify(res.data.message, res.data.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در آزمایش مقصد خارجی', 'error');
    } finally { setExternalTesting(false); }
  };

  const transferBackupNow = async (backup: any) => {
    setTransferBusy(backup.id);
    setLastTransfer(null);
    try {
      const res = await api.post<{ data: any }>(`/api/system/backups/${backup.id}/transfer`);
      const s = res.data;
      if (Array.isArray(s.targets)) setLastTransfer({ backupId: s.backupId, targets: s.targets, pruned: s.pruned, retentionError: s.retentionError });
      if (s.failed > 0) notify(`انتقال ناقص: ${faNum(s.uploaded)} موفق، ${faNum(s.failed)} ناموفق — ${s.errors?.[0] ?? ''}`, 'error');
      else if (s.retentionError) notify(s.retentionError, 'error');
      else notify(`${faNum(s.uploaded)} فایل در مقصدهای انتخاب‌شده بازخوانی و تأیید شد.`, 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در انتقال', 'error');
    } finally { setTransferBusy(null); }
  };

  const closePortable = () => { setPortableBackup(null); setPortablePhrase(''); setPortableRepeat(''); setPortablePassword(''); };
  const exportPortable = async () => {
    if (!portableBackup || portableBusy || Array.from(portablePhrase).length < 32 || portablePhrase !== portableRepeat || !portablePassword) return;
    setPortableBusy(true);
    try {
      const blob = await api.post<Blob>(`/api/system/backups/${encodeURIComponent(portableBackup.id)}/portable-export`, { recoveryPhrase: portablePhrase, password: portablePassword, confirm: true });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `pishkan-portable-${new Date().toISOString().slice(0, 10)}.pishkan.enc`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      closePortable();
      notify('بسته رمزگذاری‌شده دانلود شد؛ عبارت بازیابی را جداگانه و امن نگهداری کنید.', 'success');
    } catch (err) {
      setPortablePassword('');
      notify(err instanceof ApiFailure ? err.message : 'ساخت بسته رمزگذاری‌شده ناموفق بود.', 'error');
    } finally { setPortableBusy(false); }
  };

  const verifyBackup = async (backup: any) => {
    try {
      const res = await api.post<{ data: any }>(`/api/system/backups/${backup.id}/verify`);
      notify(res.data.message ?? (res.data.ok ? 'صحت نسخه پشتیبان تأیید شد.' : 'نسخه پشتیبان معتبر نیست.'), res.data.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const deleteBackup = async (backup: any) => {
    if (!window.confirm(`نسخه پشتیبان «${backup.filename}» و آرشیو مدارک آن برای همیشه حذف شود؟`)) return;
    setBusy(true);
    try {
      await api.delete(`/api/system/backups/${backup.id}`, { confirmation: 'DELETE' });
      notify('نسخه پشتیبان حذف شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در حذف', 'error');
    } finally { setBusy(false); }
  };

  const restore = async () => {
    if (!restoreModal) return;
    setBusy(true);
    try {
      await api.post('/api/system/backups/restore', {
        backupId: restoreModal.id, confirmation: restoreConfirm, password: restorePassword,
      });
      notify('بازیابی انجام شد. سامانه را دوباره بررسی کنید.', 'success');
      setRestoreModal(null);
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بازیابی', 'error');
    } finally { setBusy(false); }
  };

  const stopPkgPoll = () => {
    if (pkgPollRef.current) { window.clearInterval(pkgPollRef.current); pkgPollRef.current = null; }
  };
  useEffect(() => stopPkgPoll, []);

  const startPkgPoll = (jobId: string) => {
    stopPkgPoll();
    const tick = async () => {
      try {
        const res = await api.get<{ data: any }>(`/api/system/backups/restore-upload/${jobId}`);
        pkgStageRef.current = res.data.stage;
        setPkgJob(res.data);
        if (res.data.stage === 'done' || res.data.stage === 'failed') {
          stopPkgPoll();
          if (res.data.stage === 'done') setPkgDone(true);
        }
      } catch (err) {
        // A successful restore wipes every session right before finishing, so
        // a 401 after the swap stages is the expected "we are back" signal.
        if (err instanceof ApiFailure && err.status === 401
          && ['swapping', 'migrating', 'finalizing'].includes(pkgStageRef.current)) {
          stopPkgPoll();
          setPkgDone(true);
        }
      }
    };
    void tick();
    pkgPollRef.current = window.setInterval(tick, 1200);
  };

  const uploadPkg = async (file: File) => {
    setPkgFile(file);
    setPkgJob(null); setPkgDone(false); setPkgConfirm(''); setPkgPassword('');
    setPkgProgress(0); setPkgBusy(true);
    try {
      const staged = await uploadRestorePackage(file, setPkgProgress);
      setPkgJob({ jobId: staged.jobId, stage: 'staged', message: 'فایل دریافت و بررسی شد؛ در انتظار تأیید بازیابی.', inspection: staged.inspection });
      pkgStageRef.current = 'staged';
      notify('فایل پشتیبان بررسی شد. پیش از بازیابی، خلاصه زیر را بخوانید.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بارگذاری فایل پشتیبان', 'error');
      setPkgFile(null);
      if (pkgInputRef.current) pkgInputRef.current.value = '';
    } finally { setPkgProgress(null); setPkgBusy(false); }
  };

  const discardPkg = async () => {
    stopPkgPoll();
    if (pkgJob?.jobId) {
      try { await api.delete(`/api/system/backups/restore-upload/${pkgJob.jobId}`); } catch { /* job may already be gone */ }
    }
    setPkgJob(null); setPkgFile(null); setPkgConfirm(''); setPkgPassword(''); setPkgDone(false);
    if (pkgInputRef.current) pkgInputRef.current.value = '';
  };

  const executePkg = async () => {
    if (!pkgJob?.jobId) return;
    setPkgBusy(true);
    try {
      const res = await api.post<{ data: any }>(`/api/system/backups/restore-upload/${pkgJob.jobId}/execute`, { confirmation: pkgConfirm, password: pkgPassword });
      setPkgJob(res.data);
      pkgStageRef.current = res.data.stage;
      startPkgPoll(pkgJob.jobId);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در شروع بازیابی', 'error');
    } finally { setPkgBusy(false); }
  };

  const downloadPkg = async () => {
    setPkgBusy(true);
    try {
      const blob = await api.post<Blob>('/api/system/backups/package');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pishkan-package-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      notify('بسته پشتیبان تک‌فایل از وضعیت فعلی ساخته و دانلود شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ساخت بسته پشتیبان', 'error');
    } finally { setPkgBusy(false); }
  };

  const goLoginAfterRestore = async () => {
    await logout();
    window.location.assign('/login-admin');
  };

  const previewPrune = async () => {
    setMediaBusy(true);
    try {
      const res = await api.post<{ data: any }>('/api/files/media/prune-originals', { dryRun: true });
      setPruneResult(res.data);
      notify(res.data.candidates ? `${faNum(res.data.candidates)} نسخه اصلی قدیمی و قابل حذف شناسایی شد (بدون حذف).` : 'نسخه اصلی قدیمی برای حذف وجود ندارد.', 'info');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بررسی نسخه‌های اصلی', 'error');
    } finally { setMediaBusy(false); }
  };

  const revokeSession = async (session: any) => {
    try {
      await api.delete(`/api/system/sessions/${session.id}`);
      notify('نشست بسته شد.', 'success');
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  return (
    <AppShell variant="admin">
      <PageHeader title="زیرساخت و پشتیبان‌گیری" description="وضعیت سرویس، نسخه‌های پشتیبان، نشست‌های فعال و بررسی دامنه."
        actions={<Button size="sm" variant="ghost" onClick={load}><RefreshCw className="size-4" /> بازبینی</Button>} />

      {loading && <Loading />}
      {error && <ErrorState message={error} onRetry={load} />}

      {status && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="نسخه سامانه" value={status.version} icon={<ServerCog className="size-5" />} hint={`Node ${status.node}`} />
            <StatCard label="زمان فعالیت" value={`${faNum(Math.floor(status.uptimeSeconds / 3600))} ساعت`} icon={<Clock className="size-5" />} />
            <StatCard label="حافظه مصرفی" value={`${faNum(status.memoryMb)} MB`} icon={<HardDrive className="size-5" />} hint={status.disk ? `دیسک آزاد ${faNum(status.disk.freeGb)} GB` : undefined} />
            <StatCard label="مایگریشن‌ها" value={faNum(status.migrations.count)} tone="emerald" icon={<Database className="size-5" />} hint={status.migrations.last?.name} />
          </div>

          <Card className="mt-6">
            <h2 className="mb-2 flex items-center gap-2 font-bold text-navy-900"><Wifi className="size-4 text-accent" /> دسترسی شبکه محلی و موبایل</h2>
            <p className="text-xs leading-6 text-navy-600">{lan?.note ?? 'اطلاعات شبکه محلی در دسترس نیست.'}</p>
            {lan?.lanEnabled && lan.urls?.length > 0 ? (
              <div className="mt-2 space-y-1.5">
                {lan.urls.map((url: string) => (
                  <div key={url} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-3 px-3 py-2">
                    <code dir="ltr" className="text-xs text-navy-800">{url}</code>
                    <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(url); notify('آدرس کپی شد.', 'success'); }}>
                      کپی آدرس
                    </Button>
                  </div>
                ))}
                <p className="text-[11px] text-navy-500">
                  QR این آدرس در «مدیریت Pishkan» (ویندوز) قابل نمایش و اسکن است. ورود با نام کاربری و گذرواژه روی همه دستگاه‌ها الزامی است؛
                  هیچ گذرواژه یا توکنی در آدرس یا QR قرار نمی‌گیرد.
                </p>
              </div>
            ) : (
              <p className="mt-1 rounded-xl bg-amber-50 p-3 text-[11px] leading-6 text-amber-900">
                سرویس روی آدرس محلی ({lan?.host ?? '127.0.0.1'}:{lan?.port ?? '—'}) گوش می‌دهد. برای دسترسی گوشی در Wi‑Fi همان مکان،
                LAN را از نصب‌کننده/مدیر ویندوز فعال کنید (فایروال فقط برای شبکهٔ خصوصی).
              </p>
            )}
          </Card>

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card>
              <h2 className="mb-3 flex items-center gap-2 font-bold text-navy-900"><Database className="size-4 text-accent" /> پشتیبان‌گیری</h2>

              {backups.status?.overdue && (
                <p role="alert" className="mb-3 flex items-start gap-1.5 rounded-lg bg-rose-50 p-2 text-[11px] leading-5 text-rose-800 ring-1 ring-rose-200">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  {backups.status.lastOkAt
                    ? `بیش از ${faNum(backups.status.lastOkAgeHours)} ساعت از آخرین نسخهٔ سالم می‌گذرد؛ همین حالا یک نسخهٔ دستی بسازید و زمان‌بندی خودکار را بررسی کنید.`
                    : 'هنوز هیچ نسخهٔ پشتیبان سالمی ساخته نشده است؛ داده‌های دفتر در برابر خرابی بدون محافظ‌اند.'}
                </p>
              )}

              <div className="mb-3 grid gap-2 rounded-xl bg-surface-3 p-3 text-[11px] leading-6 text-navy-600 sm:grid-cols-2">
                <span>آخرین نسخهٔ سالم: <b className="text-navy-900">{backups.status?.lastOkAt ? relative(backups.status.lastOkAt) : '—'}</b></span>
                <span>نسخه‌های سالم: <b className="text-navy-900">{faNum(backups.status?.healthyCount ?? 0)} از {faNum(backups.status?.total ?? 0)}</b></span>
                <span>پشتیبان‌گیری خودکار: <b className={backups.status?.scheduler?.enabled ? 'text-emerald-700' : 'text-rose-700'}>{backups.status?.scheduler?.enabled ? 'فعال' : 'غیرفعال'}</b>
                  {backups.status?.scheduler?.schedule && <span dir="ltr" className="mr-1 text-navy-400">({backups.status.scheduler.schedule})</span>}
                </span>
                <span>اجرای خودکار بعدی: <b className="text-navy-900">{backups.status?.scheduler?.nextRunAt ? faDateTime(backups.status.scheduler.nextRunAt) : '—'}</b></span>
                {backups.status?.scheduler?.lastError && (
                  <span className="text-rose-700 sm:col-span-2">آخرین خطای خودکار: {backups.status.scheduler.lastError}</span>
                )}
                <span>نگهداری محلی: {faNum(backups.status?.retentionMinCount ?? 3)} نسخهٔ کامل مدیریت‌شده؛ نسخه‌های ایمنی و فایل‌های ناشناس حذف نمی‌شوند.</span>
                <span>حجم کل نسخه‌ها: <b className="text-navy-900">{faNum(Math.round((backups.status?.totalSize ?? 0) / 1048576))} MB</b></span>
              </div>

              {backupJob && <div className="mb-3 rounded-xl bg-surface-3 p-3" role="status">
                <div className="flex items-center justify-between gap-2 text-xs text-navy-700"><span>{backupJob.message}</span><span>{faNum(backupJob.progress)}٪</span></div>
                <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-surface-2"><div className={clsx('h-full rounded-full transition-all', ['failed', 'warning', 'interrupted'].includes(backupJob.status) ? 'bg-rose-500' : 'bg-accent')} style={{ width: `${backupJob.progress}%` }} /></div>
                <p className="mt-1 text-[10px] text-navy-500">درصد مرحله‌ای تقریبی است و سرعت یا زمان باقی‌مانده را نشان نمی‌دهد.</p>
              </div>}
              <div className="mb-3 flex flex-wrap gap-2">
                <Button size="sm" loading={busy} onClick={createBackup} disabled={!can('backup.create')}>ایجاد نسخه پشتیبان</Button>
                <Button size="sm" variant="ghost" loading={externalTesting} onClick={testExternal} disabled={!can('backup.create')}>آزمایش مقصد تکی پیش‌فرض</Button>
                <span className="self-center text-[11px] text-navy-500">
                  {backups.status?.lastBackupAt ? `آخرین نسخه: ${relative(backups.status.lastBackupAt)}` : 'هنوز نسخه‌ای ایجاد نشده است.'}
                </span>
              </div>
              {externalTest && (
                <p className={clsx('mb-3 rounded-lg p-2 text-[11px] leading-5 ring-1', externalTest.ok ? 'bg-emerald-50 text-emerald-900 ring-emerald-200' : 'bg-rose-50 text-rose-900 ring-rose-200')}>
                  {externalTest.message}
                </p>
              )}
              {retentionUnavailable && <p role="alert" className="mb-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">وضعیت حذف‌های نیازمند بررسی دریافت نشد؛ سلامت اتصال و مجوز را بررسی کنید.</p>}
              {retentionIncidents.length > 0 && <div className="mb-3 space-y-2 rounded-lg bg-amber-50 p-3 text-xs leading-6 text-amber-900" role="alert">
                <p>حذف خودکار متوقف یا ناتمام مانده است. هر فایل و مقصد را دستی بررسی کنید؛ بازخوانی مجدد یا حذف خودکار این مجموعه انجام نمی‌شود.</p>
                {retentionIncidents.map((incident) => <div key={incident.id} className="border-t border-amber-200 pt-2">
                  <p>نسخه: <span dir="ltr">{incident.backup_id}</span></p>
                  {incident.parts.map((part, index) => <p key={`${part.target}-${index}`} dir="ltr" className="break-all">{part.target}: {part.remote_path} — {part.status}</p>)}
                  {can('backup.delete') && <Button size="sm" variant="ghost" onClick={() => { setReviewPassword(''); setReviewIncident(incident.id); }}>ثبت بررسی دستی</Button>}
                </div>)}
              </div>}
              {lastTransfer && (
                <div role="status" className="mb-3 rounded-lg bg-surface-3 p-2 text-[11px] leading-6">
                  <p>نتیجهٔ آخرین انتقال برای نسخهٔ <span dir="ltr">{lastTransfer.backupId}</span>:</p>
                  {lastTransfer.targets.map((result) => <p key={result.target} className={result.failed ? 'text-rose-700' : 'text-emerald-700'}>
                    <span dir="ltr">{result.target}</span> — {faNum(result.uploaded)} بازخوانی‌شده، {faNum(result.failed)} ناموفق یا نامشخص
                    {result.failed > 0 && result.errors[0] ? ` — ${result.errors[0]}` : ''}
                  </p>)}
                  {Boolean(lastTransfer.pruned) && <p>{faNum(lastTransfer.pruned!)} فایل قدیمی از مقصدها حذف شد.</p>}
                  {lastTransfer.retentionError && <p className="text-rose-700">{lastTransfer.retentionError}</p>}
                </div>
              )}
              {can('backup.restore') && (
                <div className="mb-4 rounded-2xl border-2 border-dashed border-navy-200 bg-surface/75 p-3"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void uploadPkg(f); }}>
                  <h3 className="flex items-center gap-2 text-sm font-bold text-navy-900"><FileArchive className="size-4 text-accent" /> بازیابی از فایل پشتیبان (تک‌فایل)</h3>
                  <p className="mt-1 text-[11px] leading-6 text-navy-500">
                    تنها یک فایل انتخاب کنید: بسته پشتیبان <span dir="ltr">.zip</span> (پایگاه داده + مدارک) یا فایل پایگاه داده <span dir="ltr">.sqlite</span>.
                    سامانه فایل را بررسی می‌کند، پیش از بازیابی از وضعیت فعلی نسخه ایمنی می‌گیرد و همه‌چیز را بازیابی می‌کند؛
                    نیازی به مدیر ویندوز یا باز کردن دستی فایل نیست. پس از بازیابی همه کاربران باید دوباره وارد شوند.
                  </p>
                  <input ref={pkgInputRef} type="file" accept=".zip,.sqlite,.db" className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadPkg(f); }} />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" loading={pkgProgress !== null} disabled={pkgBusy || pkgDone} onClick={() => pkgInputRef.current?.click()}>
                      <Upload className="size-3.5" /> انتخاب فایل پشتیبان
                    </Button>
                    {can('backup.export') && (
                      <Button size="sm" variant="ghost" loading={pkgBusy && pkgProgress === null && !pkgJob} onClick={downloadPkg}>
                        <Download className="size-3.5" /> دانلود بسته تک‌فایل از وضعیت فعلی
                      </Button>
                    )}
                    {pkgFile && <span dir="ltr" className="max-w-full truncate self-center text-[11px] text-navy-600">{pkgFile.name} • {faNum(Math.round(pkgFile.size / 1024))} KB</span>}
                  </div>

                  {pkgProgress !== null && (
                    <div className="mt-3">
                      <div className="flex items-center justify-between text-[11px] text-navy-600"><span>در حال بارگذاری فایل…</span><span>{faNum(pkgProgress)}٪</span></div>
                      <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pkgProgress}%` }} /></div>
                    </div>
                  )}

                  {pkgJob && !pkgDone && (
                    <div className="mt-3 space-y-2">
                      {pkgJob.inspection && (
                        <div className="grid gap-2 rounded-xl bg-surface-3 p-3 text-[11px] leading-6 text-navy-600 sm:grid-cols-2">
                          <span>نوع فایل: <b className="text-navy-900">{pkgJob.inspection.type === 'package' ? 'بسته تک‌فایل (پایگاه داده + مدارک)' : 'فقط پایگاه داده'}</b></span>
                          <span>تاریخ ساخت: <b className="text-navy-900">{pkgJob.inspection.createdAt ? faDateTime(pkgJob.inspection.createdAt) : '—'}</b></span>
                          <span>نسخه برنامه هنگام ساخت: <b className="text-navy-900" dir="ltr">{pkgJob.inspection.appVersion ?? '—'}</b></span>
                          <span>کاربران داخل نسخه: <b className="text-navy-900">{faNum(pkgJob.inspection.users ?? 0)}</b></span>
                          <span>مدارک: <b className="text-navy-900">{pkgJob.inspection.includesUploads ? `شامل ${faNum(pkgJob.inspection.uploadsFiles ?? 0)} فایل` : 'ندارد (مدارک فعلی می‌مانند)'}</b></span>
                          <span>حجم فایل: <b className="text-navy-900">{faNum(Math.round((pkgJob.inspection.size ?? 0) / 1048576))} MB</b></span>
                        </div>
                      )}
                      {(pkgJob.inspection?.warnings ?? []).map((w: string) => (
                        <p key={w} className="flex items-start gap-1.5 rounded-lg bg-amber-50 p-2 text-[11px] leading-5 text-amber-900"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{w}</p>
                      ))}

                      {pkgJob.stage === 'staged' && (
                        <div className="rounded-xl bg-rose-50 p-3 ring-1 ring-rose-200">
                          <p className="text-[11px] leading-6 text-rose-900">
                            با شروع بازیابی، تمام داده‌های فعلی با محتوای این فایل جایگزین می‌شود و همه نشست‌ها بسته خواهد شد.
                            یک نسخه ایمنی از وضعیت فعلی به‌صورت خودکار ساخته می‌شود. برای ادامه عبارت <code dir="ltr" className="font-bold">RESTORE</code> و رمز عبور خود را وارد کنید.
                          </p>
                          <div className="mt-2 grid gap-2 sm:grid-cols-2">
                            <Field label="عبارت تأیید"><Input value={pkgConfirm} onChange={(e) => setPkgConfirm(e.target.value)} dir="ltr" className="text-left" placeholder="RESTORE" /></Field>
                            <Field label="رمز عبور شما"><Input type="password" value={pkgPassword} onChange={(e) => setPkgPassword(e.target.value)} dir="ltr" className="text-left" /></Field>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <Button size="sm" variant="danger" loading={pkgBusy} disabled={pkgConfirm !== 'RESTORE' || pkgPassword.length < 1} onClick={executePkg}>شروع بازیابی کامل</Button>
                            <Button size="sm" variant="ghost" onClick={discardPkg}>کنار گذاشتن فایل</Button>
                          </div>
                        </div>
                      )}

                      {pkgJob.stage !== 'staged' && (
                        <div>
                          <div className="flex items-center justify-between text-[11px] text-navy-700">
                            <span>{pkgJob.stage === 'failed' ? 'بازیابی ناموفق بود و داده‌های فعلی دست‌نخورده ماندند.' : pkgJob.message}</span>
                            <span>{faNum(RESTORE_STAGES[pkgJob.stage] ?? 0)}٪</span>
                          </div>
                          <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-surface-3">
                            <div className={clsx('h-full rounded-full transition-all', pkgJob.stage === 'failed' ? 'bg-rose-500' : 'bg-accent')} style={{ width: `${RESTORE_STAGES[pkgJob.stage] ?? 0}%` }} />
                          </div>
                          {pkgJob.error && <p className="mt-2 rounded-lg bg-rose-50 p-2 text-[11px] leading-5 text-rose-800">{pkgJob.error}</p>}
                          {pkgJob.stage === 'failed' && (
                            <div className="mt-2"><Button size="sm" variant="ghost" onClick={discardPkg}>بستن و تلاش دوباره</Button></div>
                          )}
                          {!['failed', 'done'].includes(pkgJob.stage) && (
                            <p className="mt-1 text-[11px] text-navy-500">این صفحه را نبندید؛ پیشرفت به‌صورت خودکار به‌روز می‌شود.</p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {pkgDone && (
                    <div className="mt-3 rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
                      <p className="flex items-start gap-1.5 text-[12px] font-bold leading-6 text-emerald-900"><CheckCircle2 className="mt-0.5 size-4 shrink-0" /> بازیابی کامل شد؛ سامانه با داده‌های فایل پشتیبان بالا آمده است.</p>
                      <p className="mt-1 text-[11px] leading-6 text-emerald-800">
                        همه نشست‌ها بسته شده‌اند. با حساب‌های داخل نسخه بازیابی‌شده دوباره وارد شوید.
                        {pkgJob?.safetyNote ? ` ${pkgJob.safetyNote}` : ' نسخه ایمنیِ پیش از بازیابی در فهرست پشتیبان‌ها (پس از ورود دوباره) قابل مشاهده است.'}
                      </p>
                      <div className="mt-2"><Button size="sm" onClick={goLoginAfterRestore}>رفتن به صفحه ورود کارکنان</Button></div>
                    </div>
                  )}
                </div>
              )}

              {backups.items.length === 0 && <p className="text-sm text-navy-400">نسخه پشتیبانی وجود ندارد.</p>}
              <div className="space-y-2">
                {backups.items.map((backup) => (
                  <div key={backup.id} className="rounded-xl bg-surface-3 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p dir="ltr" className="truncate text-right text-xs font-medium text-navy-900">{backup.filename}</p>
                        <p className="text-[10px] text-navy-500">
                          {faDateTime(backup.createdAt)} • پایگاه داده {faNum(Math.round((backup.size ?? 0) / 1024))} KB
                          {backup.uploadsFilename ? ` • مدارک ${faNum(Math.round((backup.uploadsSize ?? 0) / 1024))} KB` : ' • بدون آرشیو مدارک'}
                          {backup.note ? ` • ${backup.note}` : ''}
                        </p>
                      </div>
                      <Badge tone={backup.status === 'ok' ? 'success' : backup.status === 'invalid' || backup.status === 'failed' ? 'danger' : 'warning'}>
                        {backup.status === 'ok' ? 'بررسی ساختار موفق' : backup.status === 'verifying' ? 'در حال بررسی' : backup.status === 'invalid' ? 'نامعتبر' : backup.status === 'failed' ? 'ناموفق' : backup.status}
                      </Badge>
                    </div>
                    {backup.uploadsCompared != null && <p className="mt-1 text-[11px] text-navy-600">فایل‌های بدون تغییر مقایسه‌شده: {faNum(backup.uploadsCompared)}؛ فایل‌های تغییرکرده یا اضافه‌شده حین برداشت که مقایسه نشدند: {faNum(backup.uploadsChanged ?? 0)}. این بررسی جایگزین بازیابی آزمایشی نیست.</p>}
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" onClick={() => verifyBackup(backup)}>بررسی صحت</Button>
                      {can('backup.export') && (
                        <>
                          <a className="btn-ghost btn-sm" href={`/api/system/backups/${backup.id}/download?part=db`}><Download className="size-3.5" /> پایگاه داده</a>
                          {backup.uploadsFilename && <a className="btn-ghost btn-sm" href={`/api/system/backups/${backup.id}/download?part=uploads`}><Download className="size-3.5" /> آرشیو مدارک</a>}
                          {backup.uploadsFilename && backup.status === 'ok' && <Button size="sm" variant="ghost" onClick={() => { closePortable(); setPortableBackup(backup); }}><Download className="size-3.5" /> خروجی رمزگذاری‌شده قابل بازیابی</Button>}
                        </>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => { setRestoreModal(backup); setRestoreConfirm(''); setRestorePassword(''); }}>بازیابی</Button>
                      {can('backup.create') && backup.status === 'ok' && (
                        <Button size="sm" variant="ghost" loading={transferBusy === backup.id} onClick={() => transferBackupNow(backup)}>
                          <Upload className="size-3.5" /> انتقال به مقصدهای انتخاب‌شده
                        </Button>
                      )}
                      {can('backup.delete') && <Button size="sm" variant="ghost" onClick={() => deleteBackup(backup)}><Trash2 className="size-3.5" /> حذف</Button>}
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-amber-50 p-2 text-[11px] leading-5 text-amber-900">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                بازیابی، داده‌های جاری را با نسخه پشتیبان جایگزین می‌کند. قبل از بازیابی، از داده‌های فعلی نسخه پشتیبان بگیرید.
                نسخه‌ها باید خارج از سرور اصلی هم نگهداری شوند: مقصد SFTP/FTP/Google Drive را در «تنظیمات ← پشتیبان‌گیری» پیکربندی و «ذخیرهٔ خارج از سرور» را فعال کنید.
              </p>

              {transfers.length > 0 && (
                <div className="mt-4">
                  <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-navy-900"><Upload className="size-4 text-accent" /> تاریخچهٔ انتقال به مقصد خارجی</h3>
                  <div className="max-h-56 space-y-1.5 overflow-y-auto">
                    {transfers.slice(0, 30).map((t) => (
                      <div key={t.id} className="rounded-lg bg-surface-3 px-2.5 py-1.5 text-[10px] leading-5">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span dir="ltr" className="max-w-[60%] truncate text-navy-800">{t.filename || t.remote_path || '—'}</span>
                          <Badge tone={t.status === 'verified' ? 'success' : ['ok', 'pruned', 'deleting'].includes(t.status) ? 'warning' : 'danger'}>{t.status === 'verified' ? 'بازخوانی و تأیید شد' : t.status === 'pruned' ? 'طبق سیاست حذف شد' : t.status === 'deleting' || t.status === 'delete_unknown' ? 'نتیجهٔ حذف نامشخص؛ بررسی شود' : t.status === 'ok' ? 'قدیمی؛ بازخوانی نامشخص' : 'ناموفق'}</Badge>
                        </div>
                        <p className="text-navy-500">
                          {faDateTime(t.created_at)} • مقصد: <span dir="ltr">{t.target}</span>
                          {t.status === 'ok' || t.status === 'verified' ? ` • ${faNum(Math.round((t.size ?? 0) / 1024))} KB` : ''}
                        </p>
                        {t.error && <p className="mt-0.5 text-rose-700">{t.error}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Card>

            <Card>
              <h2 className="mb-3 flex items-center gap-2 font-bold text-navy-900"><HardDrive className="size-4 text-accent" /> پردازش تصاویر و مدارک</h2>
              {!media && <p className="text-sm text-navy-400">آمار رسانه در دسترس نیست.</p>}
              {media && (
                <>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-xl bg-surface-3 p-2"><p className="text-[10px] text-navy-500">فایل‌های خصوصی</p><p className="font-bold text-navy-900">{faNum(media.totalFiles)}</p></div>
                    <div className="rounded-xl bg-surface-3 p-2"><p className="text-[10px] text-navy-500">میانگین کاهش حجم</p><p className="font-bold text-emerald-700">{faNum(media.averageSavingsPercent)}٪</p></div>
                    <div className="rounded-xl bg-surface-3 p-2"><p className="text-[10px] text-navy-500">حجم ورودی اصلی</p><p className="font-bold text-navy-900">{faNum(Math.round(media.originalBytes / 1048576))} MB</p></div>
                    <div className="rounded-xl bg-surface-3 p-2"><p className="text-[10px] text-navy-500">حجم نسخه نمایشی</p><p className="font-bold text-navy-900">{faNum(Math.round(media.servedBytes / 1048576))} MB</p></div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1 text-[10px] text-navy-600">
                    {Object.entries(media.byStatus ?? {}).map(([status, count]) => (
                      <span key={status} className="rounded-lg bg-surface-3 px-2 py-1">{status}: {faNum(count as number)}</span>
                    ))}
                  </div>
                  {mediaDiagnostics?.queue && (
                    <p className="mt-2 text-[10px] text-navy-500">
                      صف پردازش: {faNum(mediaDiagnostics.queue.active)} فعال، {faNum(mediaDiagnostics.queue.queued)} در انتظار
                      {mediaDiagnostics.config ? ` • سیاست: ${mediaDiagnostics.config.qualityMode}` : ''}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="ghost" loading={mediaBusy} onClick={previewPrune}>بررسی حذف نسخه‌های اصلی قدیمی</Button>
                    {pruneResult && (
                      <span className="text-[10px] text-navy-500">
                        {faNum(pruneResult.candidates)} مورد واجد شرایط؛ حذف واقعی فقط با تأیید متنی در API انجام می‌شود.
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-[10px] leading-5 text-navy-500">
                    نسخه اصلی مدارک به‌صورت پیش‌فرض دائمی نگهداری می‌شود؛ حذف خودکار انجام نمی‌شود تا بازیابی و بازبینی انسانی همیشه ممکن باشد.
                  </p>
                </>
              )}
            </Card>

            <Card>
              <h2 className="mb-3 flex items-center gap-2 font-bold text-navy-900"><Globe className="size-4 text-accent" /> بررسی دامنه و HTTPS</h2>
              {!domain && <p className="text-sm text-navy-400">اطلاعات دامنه در دسترس نیست.</p>}
              {domain && (
                <>
                  <div className="space-y-2">
                    {domain.checks.map((check: any) => (
                      <div key={check.key} className="flex items-start gap-2 rounded-xl bg-surface-3 px-3 py-2">
                        {check.status === 'ok' ? <CheckCircle2 className="mt-0.5 size-4 text-emerald-700" />
                          : check.status === 'warning' ? <AlertTriangle className="mt-0.5 size-4 text-amber-700" />
                            : <XCircle className="mt-0.5 size-4 text-rose-700" />}
                        <div>
                          <p className="text-xs font-medium text-navy-900">{check.label}</p>
                          <p className="text-[11px] text-navy-500">{check.message}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                  <details className="mt-3 rounded-xl bg-brand-50/60 p-3">
                    <summary className="cursor-pointer text-xs font-medium text-brand-900">گام‌های اتصال دامنه در Cloudflare</summary>
                    <ol className="mt-2 list-inside list-decimal space-y-1 text-[11px] leading-6 text-brand-900">
                      {domain.steps.map((step: string, index: number) => <li key={index}>{step}</li>)}
                    </ol>
                  </details>
                </>
              )}
            </Card>

            <Card>
              <h2 className="mb-3 flex items-center gap-2 font-bold text-navy-900"><KeyRound className="size-4 text-accent" /> نشست‌های فعال</h2>
              {sessions.length === 0 && <p className="text-sm text-navy-400">نشست فعالی نیست.</p>}
              <div className="max-h-64 space-y-2 overflow-y-auto scrollbar-thin">
                {sessions.map((session) => (
                  <div key={session.id} className="flex items-center justify-between gap-2 rounded-xl bg-surface-3 px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-navy-900">{session.userName} <Badge tone="default">{session.kind === 'customer' ? 'مشتری' : 'کارمند'}</Badge></p>
                      <p dir="ltr" className="text-right text-[10px] text-navy-500">{session.ip} • {relative(session.lastSeenAt)}</p>
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => revokeSession(session)}>بستن</Button>
                  </div>
                ))}
              </div>
            </Card>

            <Card>
              <h2 className="mb-3 flex items-center gap-2 font-bold text-navy-900"><ShieldCheck className="size-4 text-emerald-700" /> سلامت سرویس</h2>
              {!health && <p className="text-sm text-navy-400">اطلاعات سلامت در دسترس نیست.</p>}
              {health && (
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-navy-500">محیط اجرا</dt><dd>{health.environment}</dd></div>
                  <div className="flex justify-between"><dt className="text-navy-500">پایگاه داده</dt><dd dir="ltr">{health.driver}</dd></div>
                  <div className="flex justify-between"><dt className="text-navy-500">پیامک</dt><dd>{health.sms.enabled ? `فعال (${health.sms.provider})` : 'غیرفعال'}</dd></div>
                  <div className="flex justify-between"><dt className="text-navy-500">درگاه پرداخت</dt><dd>{health.payment.online ? health.payment.gateway : 'غیرفعال'}</dd></div>
                  <div className="flex justify-between"><dt className="text-navy-500">آخرین تغییر تنظیمات</dt><dd>{health.settingsLastUpdated ? faDateTime(health.settingsLastUpdated) : '—'}</dd></div>
                </dl>
              )}
              {health && (
                <div className="mt-3 grid grid-cols-3 gap-2">
                  {Object.entries(health.records ?? {}).map(([key, value]) => (
                    <div key={key} className="rounded-lg bg-surface-3 p-2 text-center">
                      <p className="text-[10px] text-navy-500">{key}</p>
                      <p className="text-sm font-semibold text-navy-900">{faNum(Number(value))}</p>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </>
      )}

      <Modal open={Boolean(reviewIncident)} onClose={() => { if (!reviewBusy) { setReviewIncident(null); setReviewPassword(''); } }} title="تأیید بررسی حذف ناتمام"
        footer={<><Button variant="ghost" disabled={reviewBusy} onClick={() => { setReviewIncident(null); setReviewPassword(''); }}>انصراف</Button><Button loading={reviewBusy} disabled={!reviewPassword} onClick={() => void reviewRetention()}>ثبت بررسی</Button></>}>
        <div className="space-y-3"><p className="rounded-xl bg-amber-50 p-3 text-xs leading-6 text-amber-900">فقط پس از بررسی دستی تمام مقصدها و فایل‌های این مجموعه تأیید کنید. این کار هیچ فایلی را حذف یا بازیابی نمی‌کند؛ مجموعه برای حذف خودکار مجدد انتخاب نمی‌شود و اجرای بعدی می‌تواند ادامه یابد.</p>
          <Field label="رمز عبور حساب شما" required><Input type="password" autoComplete="current-password" value={reviewPassword} onChange={(e) => setReviewPassword(e.target.value)} dir="ltr" /></Field></div>
      </Modal>

      <Modal open={Boolean(portableBackup)} onClose={() => { if (!portableBusy) closePortable(); }} title="خروجی رمزگذاری‌شده قابل بازیابی"
        footer={<><Button variant="ghost" disabled={portableBusy} onClick={closePortable}>انصراف</Button><Button loading={portableBusy} disabled={Array.from(portablePhrase).length < 32 || portablePhrase !== portableRepeat || !portablePassword} onClick={() => void exportPortable()}>ساخت و دانلود</Button></>}>
        <div className="space-y-3">
          <p className="rounded-xl bg-amber-50 p-3 text-xs leading-6 text-amber-900">عبارت بازیابی مستقل و قوی انتخاب و جدا از فایل نگهداری کنید؛ در صورت گم‌شدن آن بازیابی ممکن نیست. برای خروجی، نسخهٔ کامل تازه با کلید فعلی لازم است. خروجی شامل کلید رمزگذاری برنامه است و با CLI بازیابی می‌شود، نه با فرم بازیابی فایل پنل. فایل‌های اصلی API و انتقال‌های قبلی رمزگذاری نمی‌شوند؛ هنگام ساخت، فایل موقت plaintext روی سرور ایجاد می‌شود. فقط از HTTPS و دیسک موقت رمزگذاری‌شده استفاده کنید.</p>
          <Field label="عبارت بازیابی مستقل (حداقل ۳۲ نویسه)" required><Input type="password" autoComplete="new-password" value={portablePhrase} onChange={(e) => setPortablePhrase(e.target.value)} dir="ltr" /></Field>
          <Field label="تکرار عبارت بازیابی" required><Input type="password" autoComplete="new-password" value={portableRepeat} onChange={(e) => setPortableRepeat(e.target.value)} dir="ltr" /></Field>
          <Field label="رمز عبور حساب شما" required><Input type="password" autoComplete="current-password" value={portablePassword} onChange={(e) => setPortablePassword(e.target.value)} dir="ltr" /></Field>
        </div>
      </Modal>

      <Modal open={Boolean(restoreModal)} onClose={() => setRestoreModal(null)} title="بازیابی از نسخه پشتیبان"
        footer={<><Button variant="ghost" onClick={() => setRestoreModal(null)}>انصراف</Button><Button variant="danger" loading={busy} onClick={restore} disabled={restoreConfirm !== 'RESTORE' || restorePassword.length < 1}>بازیابی</Button></>}>
        <div className="space-y-3">
          <p className="rounded-xl bg-rose-50 p-3 text-xs leading-6 text-rose-900">
            این عملیات داده‌های فعلی (مشتریان، فاکتورها، تنظیمات) را با نسخه انتخابی جایگزین می‌کند.
            برای ادامه عبارت <code dir="ltr" className="font-bold">RESTORE</code> را وارد کنید و رمز عبور خود را تأیید نمایید.
          </p>
          <Field label="عبارت تأیید" required><Input value={restoreConfirm} onChange={(e) => setRestoreConfirm(e.target.value)} dir="ltr" className="text-left" /></Field>
          <Field label="رمز عبور شما" required><Input type="password" value={restorePassword} onChange={(e) => setRestorePassword(e.target.value)} dir="ltr" className="text-left" /></Field>
        </div>
      </Modal>
    </AppShell>
  );
}

/* ---------------------------------- audit --------------------------------- */

export function AdminAudit() {
  const { notify } = useToast();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [action, setAction] = useState('');

  const load = () => {
    setLoading(true);
    api.list<any>('/api/system/audit', { page, pageSize: 30, action: action || undefined })
      .then((res) => { setItems(res.data); setTotal(res.total); })
      .catch((err) => notify(err instanceof ApiFailure ? err.message : 'خطا', 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(load, [page, action]);

  return (
    <AppShell variant="admin">
      <PageHeader title="تاریخچه عملیات" description="هر تغییر حساس با کاربر، زمان و IP ثبت می‌شود." />
      <div className="card mb-4 flex items-center gap-2 p-3">
        <Search className="size-4 text-navy-400" />
        <input value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} placeholder="فیلتر بر اساس نوع عملیات (مثلاً invoice.create)…" className="w-full bg-transparent py-1.5 text-sm outline-none" dir="ltr" />
      </div>

      {loading && <Loading />}
      <Card pad={false}>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>زمان</th><th>کاربر</th><th>عملیات</th><th>موجودیت</th><th>IP</th></tr></thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="text-[11px]">{faDateTime(row.createdAt ?? row.created_at)}</td>
                  <td className="text-xs">{row.actorName ?? row.actor_name ?? 'سیستم'}</td>
                  <td dir="ltr" className="text-left text-[11px] font-medium text-accent">{row.action}</td>
                  <td className="text-[11px] text-navy-500">{row.entityType ?? row.entity_type} {row.entityId ?? row.entity_id ? `• ${(row.entityId ?? row.entity_id).slice(0, 10)}…` : ''}</td>
                  <td dir="ltr" className="text-left text-[11px] text-navy-400">{row.ip ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && items.length === 0 && <EmptyState title="رکوردی یافت نشد" />}
      </Card>

      {total > 30 && (
        <div className="mt-4 flex items-center justify-center gap-2">
          <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>قبلی</Button>
          <span className="text-sm text-navy-500">صفحه {faNum(page)} از {faNum(Math.ceil(total / 30))}</span>
          <Button size="sm" variant="ghost" disabled={page * 30 >= total} onClick={() => setPage((p) => p + 1)}>بعدی</Button>
        </div>
      )}
    </AppShell>
  );
}
