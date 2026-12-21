import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Send, Paperclip, Plus, Lock, Unlock, Link2, Search, ArrowRight, FileText, CheckCircle2, Clock3, UserCheck, MessageSquare, Bot, X, RefreshCw, UserRound, Phone, Globe } from 'lucide-react';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import { Button, Card, Field, Input, Loading, Modal, Select, StatusBadge, useToast } from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { faDateTime, faNum } from '../../lib/format';
import { fireTourHint } from '../../lib/tours';
import { bytes } from '../../components/documents';

type QueueState = 'new' | 'in_progress' | 'waiting_customer' | 'closed';

const QUEUE_TABS: { id: QueueState | 'all'; label: string; hint: string }[] = [
  { id: 'new', label: 'جدید', hint: 'بدون مسئول' },
  { id: 'in_progress', label: 'در حال پاسخ‌گویی', hint: 'فعال' },
  { id: 'waiting_customer', label: 'منتظر مشتری', hint: 'پاسخ داده شده' },
  { id: 'closed', label: 'بسته‌شده', hint: '' },
  { id: 'all', label: 'همه', hint: '' },
];

function queueLabel(state: QueueState) {
  return QUEUE_TABS.find((t) => t.id === state)?.label || state;
}

function queueTone(state: QueueState) {
  switch (state) {
    case 'new': return 'bg-amber-50 text-amber-700 border-amber-200';
    case 'in_progress': return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'waiting_customer': return 'bg-sky-50 text-sky-700 border-sky-200';
    case 'closed': return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

function channelLabel(ch?: string) {
  if (ch === 'telegram') return 'تلگرام';
  if (ch === 'bale') return 'بله';
  if (ch === 'rubika') return 'روبیکا';
  if (ch === 'app') return 'اپلیکیشن';
  return 'وب‌سایت';
}

function ChannelIcon({ channel }: { channel?: string }) {
  if (channel === 'telegram' || channel === 'bale' || channel === 'rubika') return <Bot className="size-3" />;
  return <Globe className="size-3" />;
}

function Avatar({ name, fileId, size = 'md' }: { name?: string; fileId?: string | null; size?: 'sm' | 'md' }) {
  const cls = size === 'sm' ? 'size-7 text-[10px]' : 'size-9 text-xs';
  return (
    <div className={clsx('flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand-100 font-bold text-accent', cls)}>
      {fileId ? <img src={`/api/files/${fileId}`} alt="" className="size-full object-cover" /> : (name || '؟').slice(0, 1)}
    </div>
  );
}

export function MessageCenter({ variant }: { variant: 'staff' | 'admin' }) {
  const [params] = useSearchParams();
  const { threadId: threadParam } = useParams();
  const navigate = useNavigate();
  const requestId = params.get('request');
  const caseHome = variant === 'admin' ? '/admin/requests' : '/staff/requests';
  const { notify } = useToast();
  const [threads, setThreads] = useState<any[]>([]);
  const [active, setActive] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<QueueState | 'all'>('new');
  const [creating, setCreating] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [form, setForm] = useState({ customerId: '', subject: '', message: '' });
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [showMessengerModal, setShowMessengerModal] = useState(false);
  const [messengerStatus, setMessengerStatus] = useState<any>(null);
  const [linkInfo, setLinkInfo] = useState<any>(null);
  const [linkBusy, setLinkBusy] = useState<string | null>(null);
  const [reassignId, setReassignId] = useState('');
  const [staffUsers, setStaffUsers] = useState<any[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const loadThreads = async (nextTab = tab, nextSearch = search) => {
    const query: any = { pageSize: 100 };
    if (nextTab !== 'all') query.queueState = nextTab;
    if (nextSearch.trim()) query.q = nextSearch.trim();
    const res = await api.list<any>('/api/messages/threads', query);
    setThreads(res.data);
    return res.data;
  };

  const openThread = async (thread: any) => {
    setActive(thread);
    const res = await api.get<{ data: any }>(`/api/messages/threads/${thread.id}`);
    setMessages(res.data.messages);
    setActive(res.data.thread);
    setThreads((prev) => prev.map((t) => (t.id === thread.id ? { ...t, unread: 0 } : t)));
  };

  useEffect(() => {
    (async () => {
      try {
        const list = await loadThreads('all', '');
        if (threadParam) {
          const thread = list.find((t: any) => t.id === threadParam) || { id: threadParam };
          await openThread(thread);
          return;
        }
        if (requestId) {
          const created = await api.post<{ data: any }>('/api/messages/threads', { requestId });
          const fresh = await loadThreads('all', '');
          const thread = fresh.find((t: any) => t.id === created.data.id) || created.data;
          await openThread(thread);
        } else if (list[0] && window.matchMedia?.('(min-width: 1024px)').matches) {
          await openThread(list[0]);
        }
      } catch (err) {
        notify(err instanceof ApiFailure ? err.message : 'گفت‌وگوی این پرونده باز نشد.', 'error');
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, threadParam]);

  useEffect(() => { if (!loading) { loadThreads(tab, search).catch(() => undefined); } }, [tab]); // eslint-disable-line

  const refreshActive = async () => {
    if (!active) return;
    const res = await api.get<{ data: any }>(`/api/messages/threads/${active.id}`);
    setMessages(res.data.messages);
    setActive(res.data.thread);
  };

  const send = async (fileId?: string) => {
    if (!active || (!text.trim() && !fileId)) return;
    if (fileId && active.scope === 'request') void fireTourHint('document-in-chat');
    setSending(true);
    try {
      await api.post(`/api/messages/threads/${active.id}/messages`, { body: text || 'فایل پیوست', fileId });
      setText('');
      await refreshActive();
      await loadThreads();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ارسال', 'error');
    } finally { setSending(false); }
  };

  const attach = async (file: File) => {
    try {
      const uploaded = await api.upload<{ data: { id: string } }>('/api/files/upload', file, { purpose: 'chat' });
      await send(uploaded.data.id);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در بارگذاری فایل', 'error');
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const claim = async (thread: any) => {
    setClaimingId(thread.id);
    try {
      const res = await api.post<{ data: any }>(`/api/messages/threads/${thread.id}/claim`, {});
      notify(res.data.alreadyMine ? 'این گفتگو قبلاً متعلق به شماست.' : 'گفت‌وگو با موفقیت به شما اختصاص یافت.', 'success');
      await loadThreads();
      if (active?.id === thread.id && res.data.thread) setActive(res.data.thread);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'امکان پذیرش گفتگو نبود.', 'error');
      await loadThreads();
    } finally { setClaimingId(null); }
  };

  const toggleStatus = async () => {
    if (!active) return;
    try {
      await api.patch(`/api/messages/threads/${active.id}`, { status: active.status === 'open' ? 'closed' : 'open' });
      notify('وضعیت گفت‌وگو به‌روزرسانی شد.', 'success');
      await refreshActive();
      await loadThreads();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const openCreate = async () => {
    setCreating(true);
    if (customers.length === 0) {
      const res = await api.list<any>('/api/customers', { pageSize: 200 }).catch(() => ({ data: [] } as any));
      setCustomers(res.data);
    }
  };

  const create = async () => {
    try {
      const res = await api.post<{ data: any }>('/api/messages/threads', form);
      const list = await loadThreads('all', '');
      setTab('all');
      const thread = list.find((t: any) => t.id === res.data.id);
      if (thread) await openThread(thread);
      setCreating(false);
      setForm({ customerId: '', subject: '', message: '' });
      notify('گفت‌وگو ایجاد شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };

  const openMessengerModal = async () => {
    setShowMessengerModal(true);
    setLinkInfo(null);
    try {
      const res = await api.get<{ data: any }>('/api/messages/messengers/status');
      setMessengerStatus(res.data);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در دریافت وضعیت پیام‌رسان‌ها', 'error');
    }
  };

  const beginLink = async (provider: string) => {
    setLinkBusy(provider);
    try {
      const res = await api.post<{ data: any }>(`/api/messages/messengers/${provider}/link`, {});
      setLinkInfo(res.data);
      const status = await api.get<{ data: any }>('/api/messages/messengers/status');
      setMessengerStatus(status.data);
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در شروع اتصال', 'error');
    } finally { setLinkBusy(null); }
  };

  const disconnect = async (provider: string) => {
    setLinkBusy(provider);
    try {
      await api.post(`/api/messages/messengers/${provider}/disconnect`, {});
      const status = await api.get<{ data: any }>('/api/messages/messengers/status');
      setMessengerStatus(status.data);
      if (linkInfo?.provider === provider) setLinkInfo(null);
      notify('اتصال قطع شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    } finally { setLinkBusy(null); }
  };

  const loadStaffUsers = async () => {
    if (staffUsers.length > 0) return;
    const res = await api.list<any>('/api/users', { pageSize: 200 }).catch(() => ({ data: [] } as any));
    setStaffUsers((res.data || []).filter((u: any) => ['staff', 'admin'].includes(u.kind) && u.status === 'active'));
  };

  const doReassign = async () => {
    if (!active) return;
    try {
      await api.post(`/api/messages/threads/${active.id}/assign`, { assignedTo: reassignId || null });
      notify('ارجاع گفتگو انجام شد.', 'success');
      await refreshActive();
      await loadThreads();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در ارجاع', 'error');
    }
  };

  const filtered = useMemo(() => threads, [threads]);
  const canManage = variant === 'admin';

  return (
    <AppShell variant={variant}>
      <PageHeader
        title="مرکز پشتیبانی"
        description="مدیریت گفتگوهای مشتریان، صف پاسخ‌گویی و اتصال پیام‌رسان‌ها."
        actions={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={openMessengerModal}><Bot className="size-4" /> اتصال پیام‌رسان</Button>
            <Button size="sm" onClick={openCreate}><Plus className="size-4" /> گفت‌وگوی جدید</Button>
          </div>
        }
      />

      {loading && <Loading />}

      {!loading && (
        <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
          <Card pad={false} data-tour="chat-list" className={clsx('overflow-hidden', active && 'hidden lg:block')}>
            <div className="border-b border-line p-3">
              <div className="flex items-center gap-2">
                <Search className="size-4 text-navy-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') loadThreads(tab, e.currentTarget.value).catch(() => undefined); }}
                  placeholder="جست‌وجو: نام، پیام، شماره…"
                  className="w-full bg-transparent py-1 text-sm outline-none"
                />
                <button onClick={() => loadThreads(tab, search).catch(() => undefined)} className="rounded-lg p-1.5 text-navy-400 hover:bg-surface-3" aria-label="بازخوانی"><RefreshCw className="size-4" /></button>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {QUEUE_TABS.map((t) => (
                  <button key={t.id} onClick={() => setTab(t.id)}
                    className={clsx('rounded-full px-2.5 py-1 text-[11px] font-medium transition', tab === t.id ? 'bg-brand-700 text-white' : 'bg-surface-3 text-navy-600 hover:bg-surface-2')}>
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="max-h-[66vh] overflow-y-auto scrollbar-thin">
              {filtered.length === 0 && <p className="px-4 py-8 text-center text-sm text-navy-400">گفت‌وگویی در این صف نیست.</p>}
              {filtered.map((thread) => {
                const mine = thread.assignedTo && false; // visual only; assignment shown below
                const isUnassigned = !thread.assignedTo && thread.queueState !== 'closed';
                const isClosed = thread.queueState === 'closed';
                return (
                  <div key={thread.id} className={clsx('border-b border-navy-900/5 px-3 py-3 transition', active?.id === thread.id ? 'bg-brand-50/60' : 'hover:bg-surface-3', isClosed && 'opacity-75')}>
                    <button onClick={() => openThread(thread)} className="w-full text-right">
                      <div className="flex items-start gap-3">
                        <Avatar name={thread.customerName} fileId={thread.customerAvatarFileId} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-navy-900">{thread.customerName}</span>
                            {thread.unread > 0 && <span className="rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">{faNum(thread.unread)}</span>}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-navy-500">
                            <span className={clsx('inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5', queueTone(thread.queueState))}>
                              {thread.queueState === 'new' ? <Clock3 className="size-3" /> : thread.queueState === 'in_progress' ? <UserCheck className="size-3" /> : thread.queueState === 'waiting_customer' ? <MessageSquare className="size-3" /> : <Lock className="size-3" />}
                              {queueLabel(thread.queueState)}
                            </span>
                            <span className="inline-flex items-center gap-1"><ChannelIcon channel={thread.channel} />{channelLabel(thread.channel)}</span>
                          </div>
                          <p className="mt-1 truncate text-[11px] text-navy-600">{thread.lastMessage || thread.subject || '—'}</p>
                          <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-navy-400">
                            <span>{thread.lastMessageAt ? faDateTime(thread.lastMessageAt) : ''}</span>
                            {thread.assignedName ? <span className="truncate">مسئول: {thread.assignedName}</span> : <span className="text-amber-700">بدون مسئول</span>}
                          </div>
                        </div>
                      </div>
                    </button>
                    {isUnassigned && (
                      <div className="mt-2 flex justify-end">
                        <Button size="sm" variant="ghost" loading={claimingId === thread.id} onClick={() => claim(thread)}>
                          <CheckCircle2 className="size-3.5" /> پذیرش گفتگو
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          <Card pad={false} className={clsx('h-[74dvh] flex-col overflow-hidden lg:h-[70vh]', active ? 'flex' : 'hidden lg:flex')}>
            {!active ? (
              <div className="grid flex-1 place-items-center text-sm text-navy-400">یک گفت‌وگو را انتخاب کنید.</div>
            ) : (
              <>
                <div className="border-b border-line px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <button type="button" onClick={() => setActive(null)} className="btn-ghost btn-sm shrink-0 lg:hidden" aria-label="بازگشت به فهرست گفت‌وگوها">
                        <ArrowRight className="size-4" /> فهرست
                      </button>
                      <Avatar name={active.customerName || active.visitorName} fileId={active.customerAvatarFileId} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-navy-900">{active.customerName || active.visitorName || 'مهمان'}</p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-navy-500">
                          <span className={clsx('inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5', queueTone(active.queueState || 'new'))}>{queueLabel(active.queueState || 'new')}</span>
                          <span className="inline-flex items-center gap-1"><ChannelIcon channel={active.channel} />{channelLabel(active.channel)}</span>
                          {active.visitorPhone && <span className="inline-flex items-center gap-1"><Phone className="size-3" />{active.visitorPhone}</span>}
                          {active.assignedName ? <span className="inline-flex items-center gap-1"><UserRound className="size-3" />مسئول: {active.assignedName}</span> : <span className="text-amber-700">بدون مسئول</span>}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {!active.assignedTo && active.status !== 'closed' && (
                        <Button size="sm" variant="ghost" loading={claimingId === active.id} onClick={() => claim(active)}><CheckCircle2 className="size-3.5" /> پذیرش</Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={toggleStatus}>
                        {active.status === 'open' ? <><Lock className="size-3.5" /> بستن</> : <><Unlock className="size-3.5" /> بازگشایی</>}
                      </Button>
                    </div>
                  </div>

                  {active.request && (
                    <Link to={`${caseHome}/${active.request.id}`} data-tour="chat-case" className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-md bg-brand-50 px-2 py-1 text-[11px] font-bold text-accent transition hover:bg-brand-100">
                      <FileText className="size-3.5 shrink-0" />
                      <span className="truncate">پرونده {faNum(active.request.trackingCode)} — {active.request.title}</span>
                    </Link>
                  )}

                  {canManage && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-navy-500">ارجاع به:</span>
                      <select className="input !h-8 !w-auto !py-0 text-xs" value={reassignId} onFocus={loadStaffUsers} onChange={(e) => setReassignId(e.target.value)}>
                        <option value="">بدون مسئول</option>
                        {staffUsers.map((u) => <option key={u.id} value={u.id}>{u.fullName || u.mobile || u.id}</option>)}
                      </select>
                      <Button size="sm" variant="ghost" onClick={doReassign}>ثبت ارجاع</Button>
                    </div>
                  )}
                </div>

                <div className="flex-1 space-y-3 overflow-y-auto p-4 scrollbar-thin">
                  {messages.map((message) => {
                    const mine = message.senderRole !== 'customer';
                    const avatar = message.senderAvatarFileId ? `/api/files/${message.senderAvatarFileId}` : null;
                    return (
                      <div key={message.id} className={clsx('flex gap-2', mine ? 'justify-end' : 'justify-start')}>
                        {!mine && <Avatar name={message.senderName} fileId={message.senderAvatarFileId} size="sm" />}
                        <div className={clsx('max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm leading-6', mine ? 'bg-brand-700 text-white' : 'bg-surface-3 text-navy-800')}>
                          <p className={clsx('mb-1 text-[11px] font-bold', mine ? 'text-white/90' : 'text-navy-900')}>
                            {message.senderName ?? 'کاربر'}
                            {message.senderJobTitle ? <span className={clsx('mr-1 font-normal', mine ? 'text-white/70' : 'text-navy-500')}>({message.senderJobTitle})</span> : null}
                            {message.externalSource && message.externalSource !== 'web' && message.externalSource !== 'app' ? <span className={clsx('mr-1 font-normal', mine ? 'text-white/70' : 'text-navy-500')}>• از {channelLabel(message.externalSource)}</span> : null}
                          </p>
                          <p className="whitespace-pre-wrap">{message.body}</p>
                          {message.fileId && (
                            <a href={`/api/files/${message.fileId}`} target="_blank" rel="noreferrer" className={clsx('mt-1.5 inline-flex max-w-full items-center gap-1 text-[11px] underline', mine ? 'text-white/80' : 'text-accent')}>
                              <Paperclip className="size-3 shrink-0" />
                              <span className="truncate">{message.file?.name ?? 'فایل پیوست'}</span>
                              {message.file?.size ? <span className="shrink-0 opacity-70">({bytes(message.file.size)})</span> : null}
                            </a>
                          )}
                          <p className={clsx('mt-1 text-[10px]', mine ? 'text-white/80' : 'text-navy-400')}>{faDateTime(message.createdAt)}</p>
                        </div>
                        {mine && <Avatar name={message.senderName} fileId={avatar ? message.senderAvatarFileId : null} size="sm" />}
                      </div>
                    );
                  })}
                </div>

                <div className="flex gap-2 border-t border-line p-3" data-tour="chat-composer">
                  <input ref={fileInput} type="file" className="hidden" accept=".jpg,.jpeg,.png,.webp,.pdf" onChange={(e) => e.target.files?.[0] && attach(e.target.files[0])} />
                  <Button variant="ghost" onClick={() => fileInput.current?.click()} aria-label="پیوست فایل"><Paperclip className="size-4" /></Button>
                  <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()}
                    placeholder={active.status === 'closed' ? 'این گفت‌وگو بسته است.' : 'پاسخ خود را بنویسید…'}
                    disabled={active.status === 'closed'} className="input" aria-label="متن پیام" />
                  <Button onClick={() => send()} loading={sending} disabled={active.status === 'closed'}><Send className="size-4" /></Button>
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      <Modal open={creating} onClose={() => setCreating(false)} title="گفت‌وگوی جدید"
        footer={<><Button variant="ghost" onClick={() => setCreating(false)}>انصراف</Button><Button onClick={create} disabled={!form.customerId}>ایجاد</Button></>}>
        <div className="space-y-3">
          <Field label="مشتری" required>
            <Select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })} placeholder="انتخاب مشتری"
              options={customers.map((c) => ({ value: c.id, label: `${c.fullName} — ${c.mobile}` }))} />
          </Field>
          <Field label="موضوع" required><Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
          <Field label="پیام اول"><Input value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={showMessengerModal} onClose={() => { setShowMessengerModal(false); setLinkInfo(null); }} title="اتصال پیام‌رسان‌ها" size="lg"
        footer={<Button variant="ghost" onClick={() => { setShowMessengerModal(false); setLinkInfo(null); }}>بستن</Button>}>
        <div className="space-y-4">
          <p className="text-sm leading-7 text-navy-600">حساب کاربری خود را به پیام‌رسان متصل کنید تا پیام‌های جدید را دریافت کنید و از همان‌جا پاسخ دهید. اتصال برای هر کارمند جداگانه انجام می‌شود.</p>
          {!messengerStatus && <Loading />}
          {messengerStatus?.providers?.map((p: any) => {
            const account = messengerStatus.accounts?.find((a: any) => a.provider === p.provider);
            const connected = account?.status === 'connected';
            const pending = account?.status === 'pending';
            return (
              <div key={p.provider} className="rounded-2xl border border-line p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex size-10 items-center justify-center rounded-xl bg-surface-3 text-navy-700"><Bot className="size-5" /></div>
                    <div>
                      <p className="text-sm font-semibold text-navy-900">{p.provider === 'telegram' ? 'تلگرام' : p.provider === 'bale' ? 'بله' : 'روبیکا'}</p>
                      <p className="text-[11px] text-navy-500">
                        {!p.enabled || !p.configured ? 'توسط مدیر فعال/تنظیم نشده' : connected ? `متصل${account.externalUsername ? ` (@${account.externalUsername})` : ''}` : pending ? 'در انتظار تأیید کد' : 'متصل نیست'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {connected ? (
                      <Button size="sm" variant="ghost" loading={linkBusy === p.provider} onClick={() => disconnect(p.provider)}>قطع اتصال</Button>
                    ) : (
                      <Button size="sm" loading={linkBusy === p.provider} disabled={!p.enabled || !p.configured} onClick={() => beginLink(p.provider)}>اتصال</Button>
                    )}
                  </div>
                </div>
                {linkInfo?.provider === p.provider && (
                  <div className="mt-3 rounded-xl bg-brand-50 p-3 text-sm text-navy-800">
                    <p className="font-semibold">کد اتصال یک‌بارمصرف:</p>
                    <p className="mt-1 font-mono text-lg tracking-widest text-accent">{linkInfo.code}</p>
                    <p className="mt-2 text-[12px] leading-6 text-navy-600">{linkInfo.instructions}</p>
                    {linkInfo.deepLink && <a href={linkInfo.deepLink} target="_blank" rel="noreferrer" className="mt-2 inline-flex text-[12px] font-bold text-accent underline">باز کردن ربات و اتصال</a>}
                    <p className="mt-2 text-[11px] text-navy-500">این کد تا ۱۰ دقیقه معتبر است.</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Modal>
    </AppShell>
  );
}
