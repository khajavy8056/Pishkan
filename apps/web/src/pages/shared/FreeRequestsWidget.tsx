import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check, ClipboardList, RefreshCw, X } from 'lucide-react';
import { Badge, Button, Card, useToast } from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { faNum, relative } from '../../lib/format';

interface FreeRequest {
  id: string;
  trackingCode: string;
  serviceTitle: string;
  priority: string;
  createdAt: string;
  earnings: { amount: number; percent: number } | null;
}

/** A compact dashboard shortcut; the full queue remains in the Requests workspace. */
export function FreeRequestsWidget({ variant = 'staff' }: { variant?: 'staff' | 'admin' }) {
  const { user, can } = useAuth();
  const { notify } = useToast();
  const canUseQueue = can('requests.edit');
  const managerMode = variant === 'admin' && ['super_admin', 'manager'].includes(user?.roleCode ?? '');
  const [items, setItems] = useState<FreeRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [refresh, setRefresh] = useState(0);
  const base = variant === 'admin' ? '/admin' : '/staff';

  useEffect(() => {
    if (!canUseQueue) {
      setItems([]);
      setLoading(false);
      return;
    }
    let active = true;
    api.get<{ data: FreeRequest[] }>('/api/requests/queue/eligible')
      .then((response) => { if (active) setItems(response.data.slice(0, 3)); })
      .catch(() => { if (active) setItems([]); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canUseQueue, refresh]);

  const act = async (item: FreeRequest, action: 'claim' | 'decline') => {
    setBusyId(item.id);
    try {
      await api.post(`/api/requests/${item.id}/${action}`);
      setItems((current) => current.filter((row) => row.id !== item.id));
      notify(action === 'claim'
        ? managerMode ? 'درخواست به نام شما ثبت شد.' : 'درخواست به شما سپرده شد.'
        : 'درخواست از صف شما کنار رفت و برای همکاران باقی ماند.', 'success');
      if (action === 'claim') setRefresh((value) => value + 1);
    } catch (error) {
      notify(error instanceof ApiFailure ? error.message : 'این درخواست دیگر در دسترس نیست؛ فهرست تازه شد.', 'error');
      setRefresh((value) => value + 1);
    } finally { setBusyId(''); }
  };

  if (!canUseQueue || loading || items.length === 0) return null;

  return (
    <Card className="my-5 border-brand-200 bg-gradient-to-br from-brand-50/70 to-surface p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-brand-100 text-brand-700"><ClipboardList className="size-5" /></span>
          <div className="min-w-0">
            <h2 className="font-black text-navy-900">درخواست‌های آزاد</h2>
            <p className="text-xs text-navy-500">{managerMode ? 'برای شروع کار، درخواست را به نام خود بپذیرید.' : 'درخواست متناسب با شما را سریع بپذیرید یا از صف خود کنار بگذارید.'}</p>
          </div>
        </div>
        <Link to={`${base}/requests?tab=available`} className="btn-ghost btn-sm min-h-10">
          مشاهدهٔ همه <ArrowLeft className="size-4" />
        </Link>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        {items.map((item) => (
          <article key={item.id} className="min-w-0 rounded-2xl bg-surface p-3.5 ring-1 ring-line">
            <div className="flex items-start justify-between gap-2">
              <h3 className="line-clamp-2 min-w-0 text-sm font-bold leading-6 text-navy-900">{item.serviceTitle}</h3>
              <Badge tone={item.priority === 'high' ? 'danger' : 'info'}>{item.priority === 'high' ? 'فوری' : 'عادی'}</Badge>
            </div>
            <p className="mt-1 text-[11px] text-navy-500">کد {faNum(item.trackingCode)} · {relative(item.createdAt)}</p>
            {managerMode ? (
              <p className="mt-3 rounded-xl bg-surface-3 px-3 py-2 text-[11px] leading-5 text-navy-600">پذیرش مدیریتی؛ پورسانت کارمندانه برای مدیر محاسبه نمی‌شود.</p>
            ) : item.earnings ? (
              <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-[11px] leading-5 text-emerald-800">سهم برآوردی شما: {faNum(item.earnings.percent)}٪</p>
            ) : (
              <p className="mt-3 rounded-xl bg-surface-3 px-3 py-2 text-[11px] leading-5 text-navy-600">حقوق ثابت؛ سهم درصدی برای این کار محاسبه نمی‌شود.</p>
            )}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button className="min-h-11" size="sm" loading={busyId === item.id} disabled={!!busyId} onClick={() => void act(item, 'claim')}>
                <Check className="size-4" /> {managerMode ? 'من انجام می‌دهم' : 'قبول درخواست'}
              </Button>
              <Button className="min-h-11" size="sm" variant="ghost" disabled={!!busyId} onClick={() => void act(item, 'decline')}>
                <X className="size-4" /> صرف‌نظر
              </Button>
            </div>
          </article>
        ))}
      </div>
      <button type="button" className="mt-3 inline-flex min-h-10 items-center gap-1 text-xs font-semibold text-navy-500 hover:text-navy-800" onClick={() => setRefresh((value) => value + 1)}>
        <RefreshCw className="size-3.5" /> به‌روزرسانی · {faNum(items.length)} مورد نمایش
      </button>
    </Card>
  );
}
