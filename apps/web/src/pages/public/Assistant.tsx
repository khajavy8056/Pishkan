import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Bot, Check, CheckCircle2, CircleDollarSign, Clock3, FileText, Loader2, LockKeyhole, ShieldCheck,
  Sparkles, UploadCloud, UserRound, XCircle,
} from 'lucide-react';
import clsx from 'clsx';
import { PublicLayout } from '../../components/public-layout';
import { Badge, Button, useToast } from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { faDateTime, faNum, rial, servicePrice } from '../../lib/format';
import { formatDuration, useSite } from '../../lib/site';
import { useAuth } from '../../lib/auth';
import { useSeo } from '../../lib/seo';
import { useBrand } from '../../lib/brand';
import {
  draftStageLabel, draftStageTone, paymentMethodLabel,
  type AssistantAction, type AssistantCard, type AssistantCaseCard, type AssistantDraft,
  type AssistantDraftDocument, type AssistantDraftField, type AssistantInfo, type AssistantInvoiceCard,
  type AssistantMessage, type AssistantProfileCard, type AssistantReply, type AssistantServiceCard,
  type AssistantTicketCard, type AssistantWalletCard, type AssistantCatalogCard,
} from '../../lib/assistant';

/* -------------------------------------------------------------------------- */
/*                              small presenters                              */
/* -------------------------------------------------------------------------- */

function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'danger' | 'success' | 'warning' }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1 text-[11px]">
      <span className="shrink-0 text-navy-500">{label}</span>
      <span className={clsx('min-w-0 text-left font-medium', tone === 'danger' ? 'text-rose-700' : tone === 'success' ? 'text-emerald-700' : tone === 'warning' ? 'text-amber-700' : 'text-navy-800')}>
        {value}
      </span>
    </div>
  );
}

function CardShell({ children, tone = 'default', className }: { children: React.ReactNode; tone?: 'default' | 'success' | 'warning' | 'danger'; className?: string }) {
  const tones = {
    default: 'ring-line',
    success: 'ring-emerald-200',
    warning: 'ring-amber-200',
    danger: 'ring-rose-200',
  };
  return (
    <div className={clsx('mt-3 rounded-2xl bg-surface-2 p-3 ring-1', tones[tone], className)}>
      {children}
    </div>
  );
}

function ServiceCardView({ service, onRequest }: { service: AssistantServiceCard; onRequest?: (service: AssistantServiceCard) => void }) {
  // Older servers (and older fixtures) may send a partial card; the client
  // renders whatever is present instead of throwing.
  const requiredFields = service.requiredFields ?? [];
  const documents = service.documents ?? [];
  const tags = service.tags ?? [];
  return (
    <CardShell>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={`/services/${service.slug}`} className="block text-xs font-bold text-navy-900 hover:text-accent">
            {service.title}
          </Link>
          <span className="mt-0.5 block text-[10px] text-navy-500">{service.summary}</span>
        </div>
        {service.acceptingRequests
          ? <Badge tone="success">در حال پذیرش</Badge>
          : <Badge tone="warning">موقتاً بسته</Badge>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-navy-500">
        <span className="inline-flex items-center gap-1"><CircleDollarSign className="size-3" />{servicePrice(service.finalFee)}</span>
        <span className="inline-flex items-center gap-1"><Clock3 className="size-3" />زمان تخمینی: {formatDuration(service.estimatedMinutes, service.estimatedDays)}</span>
        {service.categoryTitle && <span>{service.categoryTitle}</span>}
        {service.urgentEnabled && <Badge tone="info">فوری {faNum(service.urgentPercent ?? 0)}٪</Badge>}
        {service.needsReview && <Badge tone="default">نیازمند بررسی</Badge>}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] text-navy-500">
          {faNum(requiredFields.length)} فیلد · {faNum(documents.filter((d) => d.required).length)} مدرک الزامی
        </span>
        <div className="flex gap-2">
          <Link to={`/services/${service.slug}`} className="text-[11px] font-semibold text-accent hover:underline">جزئیات</Link>
          {onRequest && service.acceptingRequests && (
            <button type="button" onClick={() => onRequest(service)} className="text-[11px] font-semibold text-accent hover:underline">
              شروع درخواست
            </button>
          )}
        </div>
      </div>
    </CardShell>
  );
}

function CaseCardView({ card, onAction }: { card: AssistantCaseCard; onAction: (action: AssistantAction) => void }) {
  return (
    <CardShell tone={card.rejectedDocuments.length ? 'warning' : 'default'}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="block text-[10px] text-navy-500">کد پیگیری {card.trackingCode}</span>
          <span className="block text-xs font-bold text-navy-900">{card.serviceTitle}</span>
        </div>
        <Badge tone={card.rejectedDocuments.length ? 'warning' : 'info'}>{card.statusLabel}</Badge>
      </div>
      <div className="mt-2 divide-y divide-line">
        {card.currentStepTitle && <Row label="مرحله فعلی" value={`${faNum(card.currentStep)} از ${faNum(card.stepCount)} — ${card.currentStepTitle}`} />}
        {card.nextStepTitle && <Row label="قدم بعدی" value={card.nextStepTitle} tone="success" />}
        {card.workBucketLabel && <Row label="وضعیت کار" value={card.workBucketLabel} />}
        {card.assigneeName && <Row label="کارشناس" value={card.assigneeName} />}
        <Row label="هزینه" value={`${rial(card.total)} (${card.paymentStatusLabel})`} />
        {card.estimatedCompletionAt && <Row label="تخمین تحویل" value={faDateTime(card.estimatedCompletionAt)} />}
        <Row label="آخرین تغییر" value={faDateTime(card.updatedAt)} />
      </div>
      {card.rejectedDocuments.length > 0 && (
        <div className="mt-2 rounded-xl bg-rose-50 p-2 ring-1 ring-rose-200">
          <p className="text-[11px] font-semibold text-rose-800">مدارک نیازمند اصلاح</p>
          {card.rejectedDocuments.map((doc) => (
            <p key={doc.title} className="mt-1 text-[11px] leading-5 text-rose-800">
              • {doc.title}{doc.note ? ` — ${doc.note}` : ''}
            </p>
          ))}
        </div>
      )}
      {card.documents.length > 0 && (
        <div className="mt-2 space-y-1">
          {card.documents.map((doc) => (
            <div key={`${doc.title}-${doc.status}`} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 text-navy-700">
                {doc.status === 'rejected' ? <XCircle className="size-3 text-rose-600" /> : doc.status === 'approved' ? <CheckCircle2 className="size-3 text-emerald-600" /> : <FileText className="size-3 text-navy-400" />}
                {doc.title}
              </span>
              <span className={clsx(doc.status === 'rejected' ? 'text-rose-700' : 'text-navy-500')}>
                {doc.status === 'approved' ? 'تأییدشده' : doc.status === 'rejected' ? (doc.reviewNote || 'رد شده') : doc.status === 'pending' ? 'در انتظار بررسی' : doc.status}
              </span>
            </div>
          ))}
        </div>
      )}
      {card.notes.length > 0 && (
        <div className="mt-2 space-y-1">
          {card.notes.slice(-2).map((note) => (
            <p key={note.createdAt} className="text-[11px] leading-5 text-navy-600">📝 {note.message}</p>
          ))}
        </div>
      )}
      {(card.nextAction || card.invoices.some((invoice) => invoice.remaining > 0)) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {card.nextAction && <Button size="sm" variant="ghost" onClick={() => onAction(card.nextAction!)}>{card.nextAction.label}</Button>}
          {card.invoices.filter((invoice) => invoice.remaining > 0).map((invoice) => (
            <Button key={invoice.id} size="sm" variant="soft" onClick={() => invoice.action && onAction(invoice.action)}>
              پرداخت {rial(invoice.remaining)}
            </Button>
          ))}
        </div>
      )}
    </CardShell>
  );
}

function InvoiceCardView({ invoice, onAction }: { invoice: AssistantInvoiceCard; onAction: (action: AssistantAction) => void }) {
  return (
    <CardShell tone={invoice.remaining > 0 ? 'warning' : 'success'}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="block text-[10px] text-navy-500">فاکتور {invoice.number}</span>
          <span className="block text-xs font-bold text-navy-900">{invoice.title}</span>
          {invoice.serviceTitle && <span className="block text-[10px] text-navy-500">{invoice.serviceTitle}</span>}
        </div>
        <Badge tone={invoice.remaining > 0 ? 'warning' : 'success'}>{invoice.statusLabel}</Badge>
      </div>
      <div className="mt-2 divide-y divide-line">
        <Row label="مبلغ کل" value={rial(invoice.total)} />
        <Row label="پرداخت‌شده" value={rial(invoice.paidAmount)} tone="success" />
        <Row label="مانده" value={rial(invoice.remaining)} tone={invoice.remaining > 0 ? 'danger' : 'success'} />
        {invoice.external && <Row label="نوع هزینه" value="هزینهٔ سازمان (غیر از حق‌الزحمهٔ دفتر)" />}
        {invoice.dueAt && <Row label="مهلت پرداخت" value={faDateTime(invoice.dueAt)} />}
      </div>
      {invoice.action && (
        <div className="mt-2">
          <Button size="sm" variant={invoice.remaining > 0 ? 'primary' : 'ghost'} onClick={() => onAction(invoice.action!)}>
            {invoice.remaining > 0 ? 'پرداخت فاکتور' : invoice.action.label}
          </Button>
        </div>
      )}
    </CardShell>
  );
}

function WalletCardView({ wallet, onAction }: { wallet: AssistantWalletCard; onAction: (action: AssistantAction) => void }) {
  return (
    <CardShell>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-navy-900">کیف پول</span>
        <Badge tone={wallet.enabled ? 'success' : 'default'}>{wallet.statusLabel}</Badge>
      </div>
      <div className="mt-2 divide-y divide-line">
        <Row label="موجودی" value={rial(wallet.balance)} tone="success" />
        {wallet.pendingTopups > 0 && <Row label="شارژ در انتظار" value={rial(wallet.pendingTopups)} tone="warning" />}
      </div>
      {wallet.action && <div className="mt-2"><Button size="sm" variant="soft" onClick={() => onAction(wallet.action!)}>{wallet.action.label}</Button></div>}
    </CardShell>
  );
}

function ProfileCardView({ profile, onAction }: { profile: AssistantProfileCard; onAction: (action: AssistantAction) => void }) {
  return (
    <CardShell tone={profile.complete ? 'success' : 'warning'}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-navy-900">پروفایل {profile.fullName}</span>
        <Badge tone={profile.complete ? 'success' : 'warning'}>{profile.complete ? 'کامل' : 'ناقص'}</Badge>
      </div>
      <div className="mt-2 divide-y divide-line">
        <Row label="موبایل" value={profile.mobile} />
        {profile.city && <Row label="شهر" value={profile.city} />}
        <Row label="مدارک پروفایل" value={`${faNum(profile.documentCount)} مدرک (${faNum(profile.rejectedDocumentCount)} ردشده)`} tone={profile.rejectedDocumentCount ? 'warning' : undefined} />
        {!profile.complete && <Row label="موارد ناقص" value={profile.missing.join('، ')} tone="warning" />}
      </div>
      {profile.action && <div className="mt-2"><Button size="sm" variant="soft" onClick={() => onAction(profile.action!)}>{profile.action.label}</Button></div>}
    </CardShell>
  );
}

function TicketCardView({ ticket, onAction }: { ticket: AssistantTicketCard; onAction: (action: AssistantAction) => void }) {
  return (
    <CardShell>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="block text-[10px] text-navy-500">تیکت {ticket.number} · {ticket.departmentLabel}</span>
          <span className="block text-xs font-bold text-navy-900">{ticket.subject}</span>
        </div>
        <Badge tone={ticket.unreadForCustomer > 0 ? 'info' : 'default'}>
          {ticket.statusLabel}{ticket.unreadForCustomer > 0 ? ` · ${faNum(ticket.unreadForCustomer)} پیام جدید` : ''}
        </Badge>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[10px] text-navy-500">آخرین به‌روزرسانی {faDateTime(ticket.updatedAt)}</span>
        {ticket.action && <Button size="sm" variant="ghost" onClick={() => onAction(ticket.action!)}>{ticket.action.label}</Button>}
      </div>
    </CardShell>
  );
}

function CatalogCardView({ catalog, onAction }: { catalog: AssistantCatalogCard; onAction: (action: AssistantAction) => void }) {
  return (
    <CardShell>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-navy-900">{catalog.title}</span>
        <Badge>{faNum(catalog.total)} خدمت</Badge>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {catalog.categories.map((category) => (
          <Link key={category.slug} to={`/services?category=${category.slug}`}
            className="rounded-full bg-surface-3 px-2.5 py-1 text-[10px] text-navy-600 hover:bg-brand-50">
            {category.title} ({faNum(category.serviceCount)})
          </Link>
        ))}
      </div>
      {catalog.services.length > 0 && (
        <div className="mt-2 space-y-1">
          {catalog.services.map((service) => (
            <div key={service.id} className="flex items-center justify-between gap-2 text-[11px]">
              <Link to={`/services/${service.slug}`} className="min-w-0 truncate font-medium text-navy-800 hover:text-accent">
                {service.title}
              </Link>
              <span className="shrink-0 text-[10px] text-navy-500">{servicePrice(service.finalFee)}</span>
            </div>
          ))}
        </div>
      )}
      {catalog.action && <div className="mt-2"><Button size="sm" variant="ghost" onClick={() => onAction(catalog.action!)}>{catalog.action.label}</Button></div>}
    </CardShell>
  );
}

function AssistantCardView({ card, onAction, onRequest }: { card: AssistantCard; onAction: (action: AssistantAction) => void; onRequest?: (service: AssistantServiceCard) => void }) {
  switch (card.type) {
    case 'service': return <ServiceCardView service={card.service} onRequest={onRequest} />;
    case 'case': return <CaseCardView card={card.case} onAction={onAction} />;
    case 'invoice': return <InvoiceCardView invoice={card.invoice} onAction={onAction} />;
    case 'wallet': return <WalletCardView wallet={card.wallet} onAction={onAction} />;
    case 'profile': return <ProfileCardView profile={card.profile} onAction={onAction} />;
    case 'ticket': return <TicketCardView ticket={card.ticket} onAction={onAction} />;
    case 'catalog': return <CatalogCardView catalog={catalogFor(card)} onAction={onAction} />;
    default: return null;
  }
}

/* `catalogFor` keeps the exhaustive switch above typed without a cast. */
function catalogFor(card: AssistantCard): AssistantCatalogCard {
  return (card as { catalog: AssistantCatalogCard }).catalog;
}

function ActionButtons({ actions, onAction, disabled }: { actions: AssistantAction[]; onAction: (action: AssistantAction) => void; disabled?: boolean }) {
  if (!actions.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {actions.map((action) => (
        <Button
          key={action.id}
          size="sm"
          variant={action.kind === 'confirm' ? 'primary' : action.kind === 'cancel' ? 'ghost' : action.kind === 'upload' ? 'soft' : 'ghost'}
          disabled={disabled}
          onClick={() => onAction(action)}
        >
          {action.kind === 'login' && <LockKeyhole className="size-3.5" />}
          {action.kind === 'register' && <UserRound className="size-3.5" />}
          {action.kind === 'upload' && <UploadCloud className="size-3.5" />}
          {action.kind === 'confirm' && <ShieldCheck className="size-3.5" />}
          {action.label}
        </Button>
      ))}
    </div>
  );
}

function SubmittedDraftCard({ draft }: { draft: AssistantDraft }) {
  return (
    <CardShell tone="success" className="mt-2">
      <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700">
        <CheckCircle2 className="size-4" /> درخواست شما ثبت شد
      </div>
      <div className="mt-2 divide-y divide-line">
        <Row label="خدمت" value={draft.serviceTitle} />
        {draft.trackingCode && <Row label="کد پیگیری" value={draft.trackingCode} tone="success" />}
        <Row label="مبلغ" value={draft.pricing ? rial(draft.pricing.total) : '—'} />
        <Row label="زمان تخمینی" value={formatDuration(draft.estimatedMinutes, draft.estimatedDays)} />
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {draft.requestId && (
          <Link to={`/app/requests/${draft.requestId}`} className="btn-soft btn-sm">مشاهده پرونده و بارگذاری مدارک</Link>
        )}
        <Link to="/app/invoices" className="btn-ghost btn-sm">فاکتورها و پرداخت</Link>
      </div>
    </CardShell>
  );
}

/* -------------------------------------------------------------------------- */
/*                                 draft panel                                */
/* -------------------------------------------------------------------------- */

type DraftInputValue = string | boolean;

function draftInputValue(field: AssistantDraftField): DraftInputValue {
  return field.type === 'checkbox' ? field.value === 'true' : field.value ?? '';
}

function sameDraftInputValue(field: AssistantDraftField, left: DraftInputValue | undefined, right: DraftInputValue | undefined): boolean {
  return field.type === 'checkbox'
    ? (left === true || left === 'true') === (right === true || right === 'true')
    : String(left ?? '') === String(right ?? '');
}

function DraftPanel({ draft, onChange, onAction, busy }: {
  draft: AssistantDraft;
  onChange: (draft: AssistantDraft) => void;
  onAction: (action: AssistantAction) => void;
  busy: boolean;
}) {
  const { notify } = useToast();
  const [values, setValues] = useState<Record<string, DraftInputValue>>(() => Object.fromEntries(draft.fields.map((field) => [field.key, draftInputValue(field)])));
  const [savingKey, setSavingKey] = useState('');
  const [uploadingKey, setUploadingKey] = useState('');
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const lastServerValues = useRef<Record<string, DraftInputValue>>(Object.fromEntries(draft.fields.map((field) => [field.key, draftInputValue(field)])));

  // Keep server-filled profile values in sync even when an existing draft is
  // updated in place. Preserve any local edits that have not yet been saved.
  useEffect(() => {
    const incoming = Object.fromEntries(draft.fields.map((field) => [field.key, draftInputValue(field)]));
    setValues((current) => {
      const next = { ...current };
      for (const field of draft.fields) {
        if (sameDraftInputValue(field, current[field.key], lastServerValues.current[field.key])) {
          next[field.key] = incoming[field.key];
        }
      }
      return next;
    });
    lastServerValues.current = incoming;
  }, [draft.fields]);

  const saveField = async (field: AssistantDraftField, inputValue: DraftInputValue = values[field.key] ?? ''): Promise<boolean> => {
    const value: DraftInputValue = field.type === 'checkbox' ? inputValue === true || inputValue === 'true' : String(inputValue ?? '');
    const savedValue: DraftInputValue = field.type === 'checkbox' ? field.value === 'true' : field.value ?? '';
    if (sameDraftInputValue(field, value, savedValue)) return true;
    setSavingKey(field.key);
    try {
      const res = await api.patch<{ data: { draft: AssistantDraft } }>('/api/assistant/draft', { key: field.key, value });
      onChange(res.data.draft);
      return true;
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ذخیره فیلد انجام نشد', 'error');
      return false;
    } finally {
      setSavingKey('');
    }
  };

  // Text/select/date fields save automatically as the customer types; blur is
  // also an immediate flush. Checkbox changes save immediately below.
  useEffect(() => {
    for (const field of draft.fields) {
      const existing = saveTimers.current.get(field.key);
      if (existing) clearTimeout(existing);
      saveTimers.current.delete(field.key);
      if (field.type === 'checkbox' || sameDraftInputValue(field, values[field.key], draftInputValue(field))) continue;
      const value = values[field.key] ?? '';
      saveTimers.current.set(field.key, setTimeout(() => {
        saveTimers.current.delete(field.key);
        void saveField(field, value);
      }, 450));
    }
    return () => {
      for (const timer of saveTimers.current.values()) clearTimeout(timer);
      saveTimers.current.clear();
    };
  }, [draft.fields, values]);

  const flushField = (field: AssistantDraftField) => {
    const timer = saveTimers.current.get(field.key);
    if (timer) clearTimeout(timer);
    saveTimers.current.delete(field.key);
    void saveField(field);
  };

  const preview = async () => {
    for (const field of draft.fields) {
      const timer = saveTimers.current.get(field.key);
      if (timer) clearTimeout(timer);
      saveTimers.current.delete(field.key);
      if (!await saveField(field, values[field.key] ?? '')) return;
    }
    onAction({ id: 'preview', kind: 'confirm', label: 'پیش‌نمایش و تأیید نهایی' });
  };

  const upload = async (doc: AssistantDraftDocument, file: File) => {
    setUploadingKey(doc.key);
    try {
      const uploaded = await api.upload<{ data: { id: string } }>('/api/files/upload', file, { purpose: 'document', documentQuality: 'true' });
      const res = await api.post<{ data: { draft: AssistantDraft } }>('/api/assistant/draft/documents', {
        requirementKey: doc.key, fileId: uploaded.data.id,
      });
      onChange(res.data.draft);
      notify('مدرک به پیش‌نویس اضافه شد', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'بارگذاری مدرک انجام نشد', 'error');
    } finally {
      setUploadingKey('');
    }
  };

  const useProfileDocument = async (doc: AssistantDraftDocument) => {
    if (!doc.suggestedProfileDocumentId) return;
    setUploadingKey(doc.key);
    try {
      const res = await api.post<{ data: { draft: AssistantDraft } }>('/api/assistant/draft/documents', {
        requirementKey: doc.key, customerDocumentId: doc.suggestedProfileDocumentId,
      });
      onChange(res.data.draft);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'افزودن مدرک پروفایل انجام نشد', 'error');
    } finally {
      setUploadingKey('');
    }
  };

  const submitted = draft.stage === 'submitted';
  const awaiting = draft.stage === 'awaiting_confirmation';

  return (
    <CardShell tone={submitted ? 'success' : awaiting ? 'warning' : 'default'} className="mt-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="block text-[10px] text-navy-500">پیش‌نویس درخواست</span>
          <span className="block text-sm font-bold text-navy-900">{draft.serviceTitle}</span>
          {draft.categoryTitle && <span className="block text-[10px] text-navy-500">{draft.categoryTitle}</span>}
        </div>
        <Badge tone={draftStageTone(draft.stage)}>{draftStageLabel(draft.stage)}</Badge>
      </div>

      {submitted ? (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700">
            <CheckCircle2 className="size-4" /> درخواست شما ثبت شد
          </div>
          {draft.trackingCode && <Row label="کد پیگیری" value={draft.trackingCode} tone="success" />}
          <Row label="وضعیت" value={draftStageLabel(draft.stage)} />
          <Row label="مبلغ" value={draft.pricing ? rial(draft.pricing.total) : '—'} />
          <div className="mt-2 flex flex-wrap gap-2">
            {draft.requestId && (
              <Link to={`/app/requests/${draft.requestId}`} className="btn-soft btn-sm">مشاهده پرونده و بارگذاری مدارک</Link>
            )}
            <Link to="/app/invoices" className="btn-ghost btn-sm">فاکتورها و پرداخت</Link>
            <Link to="/app" className="btn-ghost btn-sm">پنل من</Link>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <Row label="زمان تخمینی" value={formatDuration(draft.estimatedMinutes, draft.estimatedDays)} />
            <Row label="هزینه" value={draft.pricing ? rial(draft.pricing.total) : '—'} />
            <Row label="روش پرداخت" value={paymentMethodLabel(draft.paymentMethod)} />
            <Row label="اولویت" value={draft.priority === 'high' ? 'فوری' : 'عادی'} />
            {draft.pricing?.discount ? <Row label="تخفیف" value={`${faNum(draft.pricing.discount)} ریال`} tone="success" /> : null}
            <Row label="انقضا" value={faDateTime(draft.expiresAt)} />
          </div>

          <div className="mt-3 space-y-2">
            <p className="text-[11px] font-semibold text-navy-800">فیلدهای فرم</p>
            {draft.fields.map((field) => (
              <div key={field.key}>
                {field.type === 'checkbox' ? (
                  <label className="flex cursor-pointer items-start gap-2 text-[10px] leading-5 text-navy-700" htmlFor={`draft-${field.key}`}>
                    <input
                      id={`draft-${field.key}`}
                      type="checkbox"
                      className="mt-1 size-4 shrink-0 accent-brand-700"
                      checked={values[field.key] === true || values[field.key] === 'true'}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setValues((prev) => ({ ...prev, [field.key]: checked }));
                        void saveField(field, checked);
                      }}
                    />
                    <span>
                      {field.label}{field.required && <span className="text-rose-700"> *</span>}
                      {field.fromProfile && <span className="mr-1 text-[9px] text-accent">(از پروفایل)</span>}
                    </span>
                  </label>
                ) : (
                  <>
                    <label className="mb-1 block text-[10px] text-navy-600" htmlFor={`draft-${field.key}`}>
                      {field.label}{field.required && <span className="text-rose-700"> *</span>}
                      {field.fromProfile && <span className="mr-1 text-[9px] text-accent">(از پروفایل)</span>}
                    </label>
                    {field.type === 'textarea' ? (
                      <textarea
                        id={`draft-${field.key}`}
                        className={clsx('input min-h-24', field.error && 'border-rose-300')}
                        value={String(values[field.key] ?? '')}
                        placeholder={field.placeholder ?? ''}
                        onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                        onBlur={() => flushField(field)}
                      />
                    ) : field.options?.length ? (
                      <select
                        id={`draft-${field.key}`}
                        className="input"
                        value={String(values[field.key] ?? '')}
                        onBlur={() => {
                          const timer = saveTimers.current.get(field.key);
                          if (timer) clearTimeout(timer);
                          saveTimers.current.delete(field.key);
                          void saveField(field);
                        }}
                        onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      >
                        <option value="">— انتخاب کنید —</option>
                        {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    ) : (
                      <input
                        id={`draft-${field.key}`}
                        className={clsx('input', field.error && 'border-rose-300')}
                        value={String(values[field.key] ?? '')}
                        placeholder={field.placeholder ?? ''}
                        onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                        onBlur={() => {
                          const timer = saveTimers.current.get(field.key);
                          if (timer) clearTimeout(timer);
                          saveTimers.current.delete(field.key);
                          void saveField(field);
                        }}
                      />
                    )}
                  </>
                )}
                {field.help && <span className="mt-0.5 block text-[9px] text-navy-400">{field.help}</span>}
                {field.error && <span className="mt-0.5 block text-[9px] text-rose-700">{field.error}</span>}
                {savingKey === field.key && <span className="mt-0.5 block text-[9px] text-navy-400">در حال ذخیره…</span>}
              </div>
            ))}
          </div>

          <div className="mt-3 space-y-2">
            <p className="text-[11px] font-semibold text-navy-800">مدارک موردنیاز</p>
            {draft.documents.length === 0 && <p className="text-[10px] text-navy-500">مدرک الزامی ثبت نشده است.</p>}
            {draft.documents.map((doc) => (
              <div key={doc.key} className={clsx('rounded-xl border p-2', doc.error ? 'border-rose-300 bg-rose-500/10' : 'border-line bg-surface')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-navy-800">
                    {doc.title}{doc.required && <span className="text-rose-700"> *</span>}
                  </span>
                  {doc.attachment ? (
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700">
                      <Check className="size-3" /> {doc.attachment.name}
                    </span>
                  ) : (
                    <span className="flex gap-2">
                      {doc.suggestedProfileDocumentId && (
                        <button type="button" disabled={uploadingKey === doc.key} onClick={() => useProfileDocument(doc)}
                          className="text-[10px] font-semibold text-accent hover:underline">
                          استفاده از «{doc.suggestedProfileDocumentName ?? 'مدرک پروفایل'}»
                        </button>
                      )}
                      <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] font-semibold text-accent hover:underline">
                        {uploadingKey === doc.key ? <Loader2 className="size-3 animate-spin" /> : <UploadCloud className="size-3" />}
                        بارگذاری مدرک
                        <input type="file" className="hidden" accept="image/*,.pdf"
                          onChange={(e) => { const file = e.target.files?.[0]; if (file) upload(doc, file); e.currentTarget.value = ''; }} />
                      </label>
                    </span>
                  )}
                </div>
                {doc.error && <p className="mt-1 text-[9px] text-rose-700">{doc.error}</p>}
              </div>
            ))}
          </div>

          {(draft.missingFields.length > 0 || draft.missingDocuments.length > 0) && (
            <div className="mt-2 rounded-xl bg-amber-50 p-2 text-[11px] leading-5 text-amber-900 ring-1 ring-amber-200">
              {draft.missingFields.length > 0 && <p>فیلدهای ناقص: {draft.missingFields.join('، ')}</p>}
              {draft.missingDocuments.length > 0 && <p>مدارک ناقص: {draft.missingDocuments.join('، ')}</p>}
            </div>
          )}

          {draft.submissionError && (
            <div className="mt-2 rounded-xl bg-rose-50 p-2 text-[11px] leading-5 text-rose-800 ring-1 ring-rose-200">
              {draft.submissionError}
            </div>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" loading={busy || Boolean(savingKey)} disabled={busy || Boolean(savingKey)} onClick={() => void preview()}>
              <ShieldCheck className="size-3.5" /> پیش‌نمایش و تأیید نهایی
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAction({ id: 'cancel-draft', kind: 'cancel', label: 'انصراف' })}>
              انصراف
            </Button>
          </div>
          <p className="mt-2 text-[9px] leading-4 text-navy-400">
            هیچ درخواستی تا تأیید صریح شما ثبت نمی‌شود. پس از تأیید، درخواست از مسیر اصلی سامانه و با همان اعتبارسنجی ایجاد می‌شود.
          </p>
        </>
      )}
    </CardShell>
  );
}

/* -------------------------------------------------------------------------- */
/*                                   page                                     */
/* -------------------------------------------------------------------------- */

const QUICK_ACTIONS = [
  { label: 'ثبت درخواست جدید', message: 'می‌خواهم یک درخواست ثبت کنم' },
  { label: 'وضعیت پرونده‌های من', message: 'وضعیت پرونده‌های من چیست؟' },
  { label: 'فاکتور و مبلغ قابل پرداخت', message: 'چقدر باید پرداخت کنم؟' },
  { label: 'موجودی کیف پول', message: 'موجودی کیف پول من چقدر است؟' },
  { label: 'مدارک لازم', message: 'برای ثبت درخواست چه مدارکی لازم است؟' },
];

/** A stable per-browser conversation key so the server can keep short memory
 *  across reloads. Best-effort: private mode without storage still works. */
function conversationStorageKey(): string {
  const key = 'pishkan.assistant.conversation';
  try {
    const existing = window.localStorage.getItem(key);
    if (existing) return existing;
    const fresh = `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(key, fresh);
    return fresh;
  } catch {
    return '';
  }
}

export function AssistantPage() {
  const { site, setting } = useSite();
  const brand = useBrand();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { notify } = useToast();
  useSeo({
    title: `دستیار هوشمند | ${brand.name}`,
    description: `از دستیار هوشمند ${brand.name} برای پیدا کردن خدمت مناسب، پاسخ به پرسش‌ها و پیگیری امور بپرسید.`,
    canonical: '/assistant',
    type: 'website',
    ogTitle: `دستیار هوشمند | ${brand.name}`,
    ogDescription: `از دستیار هوشمند ${brand.name} برای پیدا کردن خدمت مناسب و پیگیری امور بپرسید.`,
    siteName: brand.name,
  });

  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<AssistantDraft | null>(null);
  const [restored, setRestored] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(0);
  const resumedRef = useRef(false);
  /** The service the last answer was about — attached to every follow-up. */
  const lastFocusRef = useRef<{ serviceSlug: string; serviceTitle: string } | null>(null);

  const nextId = useCallback(() => `m${++idRef.current}`, []);
  const enabled = info ? info.enabled : (site?.assistant.enabled ?? true);
  const showQuickActions = setting('assistant.show_quick_actions') !== 'false';

  const pushAssistant = useCallback((content: string, reply?: AssistantReply) => {
    setMessages((prev) => [...prev, { id: `${Date.now()}-${prev.length}`, role: 'assistant', content, reply }]);
    if (reply?.draft) setDraft(reply.draft);
  }, []);

  useEffect(() => {
    let alive = true;
    api.get<{ data: AssistantInfo }>('/api/assistant/info')
      .then((res) => {
        if (!alive) return;
        setInfo(res.data);
        if (res.data.draft && res.data.draft.stage !== 'submitted') {
          setDraft(res.data.draft);
          setRestored(true);
        }
      })
      .catch(() => { if (alive) setInfo({ ...emptyInfo(site) }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Wait for `/info`: its welcome (and the pending draft it may carry) is
    // authoritative. Falling back to the site bootstrap would greet the user
    // twice when the real info arrives a moment later.
    if (!info || messages.length > 0) return;
    const welcome = info.welcome || site?.assistant.welcome;
    if (!welcome) return;
    setMessages([{ id: 'welcome', role: 'assistant', content: welcome, reply: welcomeReply(welcome, info) }]);
  }, [info, messages.length, site?.assistant.welcome]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, draft]);

  // A guest who tapped «شروع درخواست» is sent to login with the service kept
  // in the URL. On the way back, resume exactly that draft instead of making
  // them find the service again.
  useEffect(() => {
    const slug = params.get('service');
    if (!slug || resumedRef.current || !info || draft) return;
    if (!user || user.kind !== 'customer' || !info.capabilities.requestSubmission) return;
    resumedRef.current = true;
    setParams({}, { replace: true });
    void startService({
      id: '', slug, title: '', summary: '', categoryTitle: null, categorySlug: null,
      baseFee: 0, finalFee: 0, estimatedMinutes: 0, estimatedDays: 0, urgentEnabled: false,
      urgentPercent: 0, urgentMinutes: 0, urgentDays: 0, acceptingRequests: true,
      needsReview: false, hasExternalCosts: false, requiresManagerApproval: false,
      requiredFields: [], documents: [], paymentMethods: [], tags: [], contactNotice: null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, info, user, draft]);

  const send = useCallback(async (
    text: string,
    hiddenContext?: { serviceSlug?: string; serviceTitle?: string } | null,
  ) => {
    const content = text.trim();
    if (!content || loading) return;
    setInput('');
    setMessages((prev) => [...prev, { id: nextId(), role: 'user', content }]);
    setLoading(true);
    try {
      const history = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.content }));
      const context = hiddenContext?.serviceSlug ? hiddenContext : (lastFocusRef.current ?? undefined);
      const res = await api.post<{ data: AssistantReply }>('/api/assistant/chat', {
        message: content,
        history,
        conversationId: conversationStorageKey() || undefined,
        context,
      });
      pushAssistant(res.data.reply || '…', res.data);
      if (res.data.draft) setDraft(res.data.draft);
      lastFocusRef.current = res.data.focus ?? null;
    } catch (err) {
      setMessages((prev) => [...prev, {
        id: nextId(), role: 'assistant', error: true,
        content: err instanceof ApiFailure ? err.message : 'ارتباط با دستیار برقرار نشد. دوباره تلاش کنید.',
      }]);
    } finally {
      setLoading(false);
    }
  }, [loading, messages, nextId, pushAssistant]);

  const runAction = useCallback(async (action: AssistantAction) => {
    switch (action.kind) {
      case 'send': {
        const focus = action.serviceSlug
          ? { serviceSlug: action.serviceSlug }
          : lastFocusRef.current;
        return send(action.message ?? action.label, focus);
      }
      case 'link': {
        const target = action.route ?? action.href;
        if (!target) return;
        if (/^https?:\/\//.test(target)) window.location.assign(target);
        else navigate(target);
        return;
      }
      case 'login':
        return navigate(`/login?next=${encodeURIComponent(action.route ?? '/assistant')}`);
      case 'register':
        return navigate(`/register?next=${encodeURIComponent(action.route ?? '/assistant')}`);
      case 'upload':
        return navigate(action.route ?? (draft?.requestId ? `/app/requests/${draft.requestId}` : '/app/documents'));
      case 'confirm': {
        if (!draft) return;
        setBusy(true);
        try {
          const res = await api.post<{ data: { draft: AssistantDraft | null } }>('/api/assistant/draft/preview', {});
          if (res.data.draft) {
            setDraft(res.data.draft);
            if (res.data.draft.stage === 'awaiting_confirmation') {
              // The preview is complete: show it and require the explicit button.
              pushAssistant(
                'پیش‌نمایش کامل شد. اگر همهٔ اطلاعات درست است، دکمهٔ «تأیید و ثبت نهایی» را بزنید.',
                previewReply(res.data.draft),
              );
            } else {
              pushAssistant('چند مورد هنوز ناقص است. آن‌ها را کامل کنید و دوباره پیش‌نمایش بگیرید.', previewReply(res.data.draft));
            }
          }
        } catch (err) {
          notify(err instanceof ApiFailure ? err.message : 'پیش‌نمایش انجام نشد', 'error');
        } finally {
          setBusy(false);
        }
        return;
      }
      case 'cancel': {
        if (!draft) return;
        setBusy(true);
        try {
          const res = await api.post<{ data: AssistantReply }>('/api/assistant/draft/cancel', {});
          setDraft(null);
          setRestored(false);
          pushAssistant(res.data.reply || 'پیش‌نویس لغو شد.', res.data);
        } catch (err) {
          notify(err instanceof ApiFailure ? err.message : 'لغو پیش‌نویس انجام نشد', 'error');
        } finally {
          setBusy(false);
        }
        return;
      }
      case 'edit':
        return;
      default:
        return;
    }
  }, [draft, navigate, notify, pushAssistant, send]);

  /** The explicit, final confirmation — the only path that creates a request. */
  const confirmDraft = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const res = await api.post<{ data: AssistantReply }>('/api/assistant/draft/confirm', { confirm: true });
      setDraft(res.data.draft ?? null);
      setRestored(false);
      pushAssistant(res.data.reply || 'درخواست ثبت شد.', res.data);
      notify('درخواست شما ثبت شد', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ثبت درخواست انجام نشد', 'error');
    } finally {
      setBusy(false);
    }
  }, [draft, notify, pushAssistant]);

  const startService = useCallback(async (service: AssistantServiceCard) => {
    if (!user || user.kind !== 'customer') {
      // Keep the chosen service in the return path so login does not lose it.
      navigate(`/login?next=${encodeURIComponent(`/assistant?service=${service.slug}`)}`);
      notify('برای ثبت درخواست ابتدا وارد شوید؛ بعد از ورود، همان خدمت را ادامه می‌دهیم.', 'info');
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<{ data: { draft: AssistantDraft } }>('/api/assistant/draft', {
        serviceSlug: service.slug, useProfile: Boolean(info?.capabilities.profileAutofill),
      });
      setDraft(res.data.draft);
      setRestored(false);
      pushAssistant(`بیایید درخواست «${service.title}» را با هم کامل کنیم. فیلدهای زیر را پر کنید و سپس پیش‌نمایش را ببینید.`, {
        ...emptyReply(),
        reply: '', intent: 'start_request', draft: res.data.draft, actions: res.data.draft.actions,
      });
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'شروع درخواست انجام نشد', 'error');
    } finally {
      setBusy(false);
    }
  }, [info?.capabilities.profileAutofill, navigate, notify, pushAssistant, user]);

  const quickActions = useMemo(() => {
    if (!showQuickActions) return [];
    return QUICK_ACTIONS.filter((item) => user || item.label !== 'وضعیت پرونده‌های من');
  }, [showQuickActions, user]);

  const guest = !user || user.kind !== 'customer';
  const canSubmit = Boolean(info?.capabilities.requestSubmission) || guest;
  const activeDraft = draft && draft.stage !== 'submitted' ? draft : null;
  const awaitingConfirmation = draft?.stage === 'awaiting_confirmation';

  return (
    <PublicLayout>
      <div className="mx-auto flex h-dvh max-w-3xl flex-col px-4 pb-4 pt-6 sm:px-6">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-bold text-navy-900">
              <Sparkles className="size-5 text-accent" />
              {info?.name || site?.assistant.name || 'دستیار هوشمند'}
            </h1>
            <p className="mt-0.5 text-[11px] leading-5 text-navy-500">{info?.disclaimer || site?.assistant.disclaimer}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge tone={guest ? 'default' : 'success'}>
              {guest ? 'حالت مهمان' : <><ShieldCheck className="size-3" /> حساب خودم</>}
            </Badge>
          </div>
        </div>

        <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
          <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto p-4 scrollbar-thin sm:p-5">
            {!enabled && (
              <div className="rounded-2xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
                دستیار هوشمند فعلاً توسط مدیر سامانه غیرفعال شده است.
              </div>
            )}

            {restored && activeDraft && (
              <div className="rounded-2xl border border-dashed border-line-strong bg-surface-2 p-3 text-[11px] leading-5 text-navy-600">
                یک پیش‌نویس نیمه‌کاره پیدا شد. می‌توانید همان را ادامه دهید یا لغو کنید.
              </div>
            )}

            {messages.map((message) => (
              <div key={message.id} className={clsx('flex', message.role === 'user' ? 'justify-start' : 'justify-end')}>
                <div className={clsx('max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-6 sm:max-w-[85%]',
                  message.role === 'user'
                    ? 'bg-brand-700 text-white dark:bg-brand-600'
                    : message.error
                      ? 'bg-rose-50 text-rose-800 ring-1 ring-rose-200'
                      : 'bg-surface-3 text-navy-800')}>
                  {message.content && <p className="whitespace-pre-wrap">{message.content}</p>}
                  {message.reply?.draft?.stage === 'submitted' && (
                    <SubmittedDraftCard draft={message.reply.draft} />
                  )}
                  {message.reply?.cards?.map((card, index) => (
                    <AssistantCardView key={`${card.type}-${index}`} card={card} onAction={runAction} onRequest={canSubmit ? startService : undefined} />
                  ))}
                  {message.reply?.researchSources?.length ? (
                    <div className="mt-3 rounded-xl border border-line-strong bg-surface-2 p-3 text-xs leading-5">
                      <p className="mb-2 font-semibold text-navy-800">منابع رسمی بررسی‌شده</p>
                      <ul className="space-y-2">
                        {message.reply.researchSources.map((source) => (
                          <li key={source.url}>
                            <a href={source.url} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-700 underline decoration-brand-300 underline-offset-2 dark:text-brand-300">
                              {source.title} <span className="text-navy-500">({source.domain})</span>
                            </a>
                            {source.excerpt && <p className="mt-0.5 text-navy-600">{source.excerpt}</p>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {(() => {
                    // A service already shown as a card above must not appear
                    // again as a suggestion tile: two rows for one service reads
                    // as two different services. Older servers sent both.
                    const cardIds = new Set((message.reply?.cards ?? [])
                      .filter((card) => card.type === 'service')
                      .map((card) => (card as { service: AssistantServiceCard }).service.id));
                    const tiles = (message.reply?.suggestions ?? []).filter((service) => !cardIds.has(service.id));
                    if (!tiles.length) return null;
                    return (
                      <div className="space-y-1">
                        {tiles.map((service) => (
                          <ServiceCardView key={service.id} service={service} onRequest={canSubmit ? startService : undefined} />
                        ))}
                      </div>
                    );
                  })()}
                  {message.reply?.followUpQuestions?.length ? (
                    <div className="mt-2 flex flex-wrap gap-1.5 border-t border-line pt-2">
                      {message.reply.followUpQuestions.map((question) => (
                        <button key={question} type="button" onClick={() => send(question, message.reply?.focus ?? null)}
                          className="rounded-full bg-surface px-2.5 py-1 text-[10px] text-navy-600 ring-1 ring-line hover:bg-brand-50">
                          {question}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {message.reply?.actions?.length ? (
                    <ActionButtons actions={message.reply.actions} onAction={runAction} disabled={busy} />
                  ) : null}
                  {message.reply?.handoffSuggested && (
                    <p className="mt-2 border-t border-line pt-2 text-[10px] text-navy-500">
                      برای بررسی دقیق‌تر می‌توانید به کارشناس بگویید: <Link to="/app/support" className="text-accent hover:underline">تیکت پشتیبانی</Link>
                    </p>
                  )}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex justify-end">
                <div className="flex items-center gap-2 rounded-2xl bg-surface-3 px-3.5 py-2 text-[11px] text-navy-500">
                  <Loader2 className="size-3.5 animate-spin" /> دستیار در حال بررسی…
                </div>
              </div>
            )}
          </div>

          {activeDraft && (
            <div className="max-h-[55dvh] overflow-y-auto border-t border-line p-3 scrollbar-thin sm:p-4">
              <DraftPanel draft={activeDraft} onChange={setDraft} onAction={runAction} busy={busy} />
              {awaitingConfirmation && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
                  <div className="min-w-0 flex-1 text-[11px] leading-5 text-emerald-900">
                    پیش‌نمایش کامل است. با زدن دکمهٔ زیر، درخواست واقعی ثبت می‌شود و کد پیگیری می‌گیرید.
                  </div>
                  <Button size="sm" loading={busy} disabled={busy} onClick={confirmDraft}>
                    <CheckCircle2 className="size-3.5" /> تأیید و ثبت نهایی
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => runAction({ id: 'cancel-final', kind: 'cancel', label: 'انصراف' })}>
                    انصراف
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="border-t border-line p-3">
            <div className="flex gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); } }}
                placeholder="سؤال خود را بنویسید…"
                className="input"
                aria-label="پیام"
                disabled={!enabled}
              />
              <Button onClick={() => send(input)} loading={loading} disabled={!enabled || !input.trim()} icon={<ArrowRight className="size-4 rotate-180" />}>
                <span className="hidden sm:inline">ارسال</span>
              </Button>
            </div>
            {quickActions.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {quickActions.map((item) => (
                  <button key={item.label} type="button" onClick={() => send(item.message)}
                    className="rounded-full bg-surface-3 px-2.5 py-1 text-[10px] text-navy-600 hover:bg-brand-50">
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            {guest && (
              <p className="mt-2 text-[10px] leading-4 text-navy-400">
                برای پاسخ شخصی (پرونده‌ها، فاکتورها، کیف پول) <Link to="/login?next=%2Fassistant" className="text-accent hover:underline">وارد شوید</Link> یا <Link to="/register?next=%2Fassistant" className="text-accent hover:underline">ثبت‌نام کنید</Link>.
              </p>
            )}
            <p className="mt-1 flex items-center gap-1 text-[9px] text-navy-400">
              <Bot className="size-3" /> پاسخ‌ها بر پایهٔ کاتالوگ زندهٔ خدمات است؛ نرخ یا شرطی که در سامانه نیست حدس زده نمی‌شود.
            </p>
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}

function emptyInfo(site: { assistant: { name: string; welcome: string; disclaimer: string } } | null): AssistantInfo {
  return {
    enabled: true,
    name: site?.assistant.name ?? 'دستیار هوشمند',
    welcome: site?.assistant.welcome ?? '',
    disclaimer: site?.assistant.disclaimer ?? '',
    catalogOnly: true,
    capabilities: { accountAccess: false, requestSubmission: true, profileAutofill: false, tools: false },
    authenticated: false,
    draft: null,
  };
}

function emptyReply(): AssistantReply {
  return {
    reply: '', suggestions: [], followUpQuestions: [], actions: [], cards: [], draft: null,
    intent: 'unknown', sources: [], researchSources: [], provider: 'builtin', handoffSuggested: false, disclaimer: '',
    authenticated: false, usedPersonalContext: false, toolsUsed: [], at: new Date().toISOString(),
  };
}

function welcomeReply(welcome: string, info: AssistantInfo | null): AssistantReply {
  return { ...emptyReply(), reply: welcome, intent: 'greeting', disclaimer: info?.disclaimer ?? '' };
}

function previewReply(draft: AssistantDraft): AssistantReply {
  return {
    ...emptyReply(),
    intent: 'preview_request',
    draft,
    actions: draft.actions,
    provider: 'builtin',
  };
}
