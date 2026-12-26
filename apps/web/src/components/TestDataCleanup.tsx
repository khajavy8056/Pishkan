import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Eraser, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Input, Modal, useToast } from './ui';
import { api, ApiFailure } from '../lib/api';
import { faDateTime, faNum } from '../lib/format';

/**
 * Test-data cleanup.
 *
 * Lists what still counts as test data (requests on top, then the financial
 * trail behind them) and empties it in one go. The server derives the tables
 * from the foreign keys, refuses to run when something is not allowlisted, and
 * requires the confirmation word — the buttons here only ask, they never decide.
 */
type Scope = 'all' | 'financial' | 'files';

type Plan = {
  scope: Scope;
  counts: Record<string, number>;
  blocked: string[];
  cyclic: string[];
  wallets: { count: number; balance: number };
  files: number;
};

type RequestRow = {
  id: string; code: string | null; title: string | null; status: string | null;
  createdAt: string | null; amount: number | null; customer: string | null;
};

const SCOPES: { code: Scope; title: string; hint: string }[] = [
  { code: 'all', title: 'همهٔ داده‌های تست', hint: 'درخواست‌ها، پرداخت‌ها، دفتر کل، کیف پول‌ها (صفر می‌شود) و فایل‌های پیوست' },
  { code: 'financial', title: 'فقط تراکنش‌های مالی', hint: 'پرداخت‌ها، فاکتورها، دفتر کل و کیف پول؛ درخواست‌ها می‌مانند' },
  { code: 'files', title: 'فقط فایل‌های بی‌استفاده', hint: 'آپلودهایی که هیچ رکوردی به آن‌ها اشاره نمی‌کند' },
];

const CONFIRM_WORD = 'PURGE-TEST';

export function TestDataCleanup() {
  const { notify } = useToast();
  const [scope, setScope] = useState<Scope>('all');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [asking, setAsking] = useState(false);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<any>(null);

  const load = useCallback(async (next: Scope) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ data: { plan: Plan; requests: RequestRow[] } }>('/maintenance/test-data', { scope: next });
      setPlan(res.data.plan);
      setRequests(res.data.requests);
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'دریافت فهرست ممکن نشد.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(scope); }, [load, scope]);

  const blocked = plan ? [...plan.blocked, ...plan.cyclic] : [];
  const totalRequests = plan?.counts.requests ?? 0;
  const rows = Object.entries(plan?.counts ?? {}).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);

  const run = async () => {
    setRunning(true);
    try {
      const res = await api.post<{ data: any }>('/maintenance/test-data/purge', { scope, confirm: confirmText.trim() });
      setReport(res.data);
      setAsking(false);
      setConfirmText('');
      notify('پاک‌سازی انجام شد.', 'success');
      await load(scope);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'پاک‌سازی انجام نشد.', 'error');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold text-navy-900">
            <Eraser className="size-4 text-rose-700" /> پاک‌سازی داده‌های تست
          </h2>
          <p className="mt-1 max-w-2xl text-xs leading-6 text-navy-600">
            قبل از افتتاح، درخواست‌ها و مالیِ تست باید صفر شود. این بخش فقط شمارش می‌کند تا ببینی چه چیزی
            می‌رود؛ حذف فقط با تایپ عبارت <span className="font-mono">{CONFIRM_WORD}</span> انجام می‌شود.
            کاربران، سرویس‌ها، تعرفه‌ها، تنظیمات، بلاگ و بکاپ‌ها دست‌نخورده می‌مانند.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void load(scope)} disabled={loading}>
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} به‌روزرسانی
        </Button>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-3">
        {SCOPES.map(item => (
          <button
            key={item.code}
            type="button"
            onClick={() => { setScope(item.code); setReport(null); }}
            className={`rounded-xl border p-3 text-right transition ${scope === item.code ? 'border-brand-500 bg-brand-50' : 'border-surface-3 hover:bg-surface-2'}`}
          >
            <span className="block text-xs font-bold text-navy-900">{item.title}</span>
            <span className="mt-1 block text-[11px] leading-5 text-navy-500">{item.hint}</span>
          </button>
        ))}
      </div>

      {error && <p className="mt-4 text-xs text-rose-700">{error}</p>}

      {loading && !plan && (
        <p className="mt-4 flex items-center gap-2 text-xs text-navy-500">
          <Loader2 className="size-4 animate-spin" /> در حال شمارش…
        </p>
      )}

      {plan && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-surface-3 p-3">
            <p className="mb-2 text-[11px] font-bold text-navy-700">چه چیزی پاک می‌شود</p>
            <div className="max-h-52 space-y-1 overflow-auto text-[11px]">
              {rows.length === 0 && <p className="text-navy-400">چیزی برای پاک‌کردن نیست.</p>}
              {rows.map(([table, count]) => (
                <div key={table} className="flex items-center justify-between gap-2 border-b border-dashed border-surface-3 py-1 last:border-0">
                  <span className="font-mono text-navy-600">{table}</span>
                  <Badge tone={table === 'requests' ? 'warning' : 'default'}>{faNum(count)}</Badge>
                </div>
              ))}
              {plan.wallets.count > 0 && (
                <div className="flex items-center justify-between gap-2 py-1">
                  <span className="text-navy-600">موجودی کیف پول‌ها (صفر می‌شود)</span>
                  <Badge tone="warning">{faNum(plan.wallets.balance)}</Badge>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 py-1">
                <span className="text-navy-600">فایل‌های پیوست</span>
                <Badge tone="default">{faNum(plan.files)}</Badge>
              </div>
            </div>
            {blocked.length > 0 && (
              <p className="mt-2 flex items-start gap-1 text-[11px] leading-5 text-amber-800">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                حذف متوقف می‌شود: این جداول مجوز پاک‌شدن ندارند → {blocked.join('، ')}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-surface-3 p-3">
            <p className="mb-2 text-[11px] font-bold text-navy-700">
              آخرین درخواست‌ها ({faNum(totalRequests)} درخواست)
            </p>
            <div className="max-h-52 space-y-1 overflow-auto text-[11px]">
              {requests.length === 0 && <p className="text-navy-400">درخواستی ثبت نشده است.</p>}
              {requests.map(item => (
                <div key={item.id} className="flex items-center justify-between gap-2 border-b border-dashed border-surface-3 py-1 last:border-0">
                  <span className="truncate text-navy-700">
                    {item.title || 'بدون عنوان'}
                    {item.customer ? <span className="text-navy-400"> — {item.customer}</span> : null}
                  </span>
                  <span className="shrink-0 text-navy-400">
                    {item.amount ? faNum(item.amount) : '—'} · {item.createdAt ? faDateTime(item.createdAt) : '—'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {report && (
        <p className="mt-4 rounded-xl bg-emerald-50 p-3 text-[11px] leading-6 text-emerald-900">
          انجام شد: {faNum(report.filesDeleted ?? 0)} فایل حذف، {faNum(report.filesKept ?? 0)} فایل در حال استفاده نگه داشته شد
          {report.walletsZeroed ? `، ${faNum(report.walletsZeroed)} کیف پول صفر شد` : ''}.
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="danger"
          size="sm"
          disabled={loading || blocked.length > 0 || !plan}
          onClick={() => setAsking(true)}
        >
          <Trash2 className="size-4" /> پاک‌کردن {SCOPES.find(s => s.code === scope)?.title}
        </Button>
      </div>

      <Modal open={asking} onClose={() => setAsking(false)} title="تأیید پاک‌سازی">
        <p className="text-xs leading-6 text-navy-600">
          این کار قابل بازگشت نیست مگر با بکاپ. برای تأیید، عبارت
          <span className="mx-1 font-mono font-bold">{CONFIRM_WORD}</span>
          را تایپ کن. پیشنهاد: قبلش از بخش پشتیبان‌گیری یک بکاپ تازه بگیر.
        </p>
        <div className="mt-3 space-y-3">
          <Input value={confirmText} onChange={e => setConfirmText(e.target.value)} placeholder={CONFIRM_WORD} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>انصراف</Button>
            <Button size="sm" variant="danger" loading={running} disabled={confirmText.trim() !== CONFIRM_WORD} onClick={() => void run()}>
              پاک‌سازی
            </Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}
