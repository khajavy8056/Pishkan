/**
 * MaintenanceChatInbox — staff side of the anonymous chat that lives on the
 * maintenance holding page.
 *
 * While the site is gated, visitors cannot log in, so the holding page carries
 * a small chat that talks to `/api/maintenance-chat/*`. The office answers from
 * here (with the bypass code during maintenance). Conversations are anonymous,
 * addressed by an unguessable token on the visitor side; the optional name and
 * phone are only for calling the visitor back and never leave this screen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Headset, MessageSquareText, SendHorizonal, CheckCircle2, RotateCcw, Phone, UserRound } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Loading, Textarea, useToast } from './ui';
import { api, ApiFailure } from '../lib/api';
import { faDateTime, faNum } from '../lib/format';

type ChatSummary = {
  id: string; name: string | null; phone: string | null; status: 'open' | 'closed';
  unreadForStaff: number; messageCount: number; lastMessage: string | null;
  createdAt: string; lastMessageAt: string;
};

type ChatDetail = {
  id: string; name: string | null; phone: string | null; status: 'open' | 'closed';
  createdAt: string;
  messages: { id: string; sender: 'customer' | 'staff'; senderName: string | null; body: string; createdAt: string }[];
};

export function MaintenanceChatInbox() {
  const { notify } = useToast();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const res = await api.get<{ data: ChatSummary[] }>('/api/maintenance-chat/staff/chats');
      setChats(res.data ?? []);
    } catch (err) {
      if (initial) notify(err instanceof ApiFailure ? err.message : 'دریافت گفتگوها ناموفق بود.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadDetail = useCallback(async (id: string, showSpinner = false) => {
    if (showSpinner) setDetailLoading(true);
    try {
      const res = await api.get<{ data: ChatDetail }>(`/api/maintenance-chat/staff/chats/${id}`);
      setDetail(res.data);
      // Opening a thread clears its unread counter server-side; keep the list in step.
      setChats((current) => current.map((chat) => (chat.id === id ? { ...chat, unreadForStaff: 0 } : chat)));
    } catch (err) {
      if (showSpinner) notify(err instanceof ApiFailure ? err.message : 'خطا در دریافت گفتگو', 'error');
    } finally {
      setDetailLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadChats(true);
    const timer = window.setInterval(() => void loadChats(), 6000);
    return () => window.clearInterval(timer);
  }, [loadChats]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId, true);
      const timer = window.setInterval(() => void loadDetail(selectedId), 4000);
      return () => window.clearInterval(timer);
    }
    setDetail(null);
    return undefined;
  }, [selectedId, loadDetail]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [detail?.messages.length]);

  const sendReply = async () => {
    if (!detail || !reply.trim()) return;
    setBusy(true);
    try {
      const res = await api.post<{ data: ChatDetail }>(`/api/maintenance-chat/staff/chats/${detail.id}/messages`, { body: reply.trim() });
      setDetail(res.data);
      setReply('');
      void loadChats();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ارسال پاسخ ناموفق بود.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async () => {
    if (!detail) return;
    const next = detail.status === 'open' ? 'closed' : 'open';
    setBusy(true);
    try {
      const res = await api.post<{ data: ChatDetail }>(`/api/maintenance-chat/staff/chats/${detail.id}/status`, { status: next });
      setDetail(res.data);
      notify(next === 'closed' ? 'گفتگو بسته شد.' : 'گفتگو دوباره باز شد.', 'success');
      void loadChats();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا در تغییر وضعیت', 'error');
    } finally {
      setBusy(false);
    }
  };

  const openCount = chats.filter((chat) => chat.status === 'open').length;
  const unreadTotal = chats.reduce((sum, chat) => sum + (chat.unreadForStaff ?? 0), 0);
  const visitorLabel = (chat: Pick<ChatSummary, 'name' | 'phone'>) => chat.name || (chat.phone ? 'مهمان (شماره دارد)' : 'راهنمای مهمان');

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-accent/25 bg-brand-50 px-4 py-3 text-sm text-navy-800">
        <Headset className="size-5 text-accent" />
        <div className="min-w-0">
          <b className="block text-navy-900">گفتگوی آنلاین صفحهٔ به‌روزرسانی</b>
          <span className="text-xs leading-6 text-navy-600">
            پیام‌هایی که مشتریان هنگام قفل بودن سایت در صفحهٔ تعمیرات می‌فرستند اینجا می‌رسد.
            {openCount > 0 && <> · {faNum(openCount)} گفتگوی باز</>}
            {unreadTotal > 0 && <> · {faNum(unreadTotal)} پیام خوانده‌نشده</>}
          </span>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(300px,400px)_1fr]">
        <Card className={clsx(selectedId && 'hidden lg:block')}>
          {loading ? <Loading rows={4} /> : chats.length === 0 ? (
            <EmptyState
              title="هنوز پیامی از صفحهٔ تعمیرات نرسیده."
              description="وقتی سایت قفل باشد، مشتریان می‌توانند از همان صفحه با دفتر گفتگو کنند؛ پیام‌ها اینجا نمایش داده می‌شود."
              icon={<MessageSquareText className="size-6" />}
            />
          ) : (
            <ul className="divide-y divide-line">
              {chats.map((chat) => (
                <li key={chat.id}>
                  <button type="button" onClick={() => setSelectedId(chat.id)}
                    className={clsx('flex w-full flex-col gap-1 rounded-xl px-3 py-3 text-start transition',
                      selectedId === chat.id ? 'bg-brand-50 ring-1 ring-brand-200' : 'hover:bg-surface-3')}>
                    <span className="flex items-center gap-2">
                      <UserRound className="size-4 shrink-0 text-navy-400" />
                      <span className="truncate text-sm font-bold text-navy-900">{visitorLabel(chat)}</span>
                      {chat.unreadForStaff > 0 && <span className="badge bg-rose-600 text-white">{faNum(chat.unreadForStaff)} جدید</span>}
                      <span className="ms-auto">
                        <Badge tone={chat.status === 'open' ? 'warning' : 'default'}>{chat.status === 'open' ? 'باز' : 'بسته'}</Badge>
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2 ps-6 text-[11px] text-navy-500">
                      {chat.phone && <span dir="ltr" className="inline-flex items-center gap-1"><Phone className="size-3" />{chat.phone}</span>}
                      <span>{faDateTime(chat.lastMessageAt)}</span>
                      <span className="ms-auto">{faNum(chat.messageCount)} پیام</span>
                    </span>
                    {chat.lastMessage && <span className="line-clamp-1 ps-6 text-xs text-navy-500">{chat.lastMessage}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className={clsx(!selectedId && 'hidden lg:block')}>
          {!detail ? (
            <EmptyState title="یک گفتگو را انتخاب کنید." description="پیام مشتری و پاسخ شما اینجا نمایش داده می‌شود." icon={<MessageSquareText className="size-6" />} />
          ) : detailLoading ? (
            <Loading rows={5} />
          ) : (
            <div className="flex h-full flex-col">
              <div className="flex flex-wrap items-center gap-3 border-b border-line pb-3">
                <button type="button" onClick={() => setSelectedId(null)} className="btn-ghost btn-sm shrink-0 lg:hidden">
                  فهرست
                </button>
                <div className="min-w-0 flex-1">
                  <h2 className="font-bold text-navy-900">{visitorLabel(detail)}</h2>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] leading-5 text-navy-500">
                    <span>شروع: {faDateTime(detail.createdAt)}</span>
                    {detail.phone && <span dir="ltr" className="inline-flex items-center gap-1"><Phone className="size-3" />{detail.phone}</span>}
                  </p>
                </div>
                <Badge tone={detail.status === 'open' ? 'warning' : 'default'}>{detail.status === 'open' ? 'باز' : 'بسته'}</Badge>
                <Button size="sm" variant="ghost" loading={busy} onClick={() => void toggleStatus()}>
                  {detail.status === 'open'
                    ? <><CheckCircle2 className="size-4" /> بستن گفتگو</>
                    : <><RotateCcw className="size-4" /> بازگشایی</>}
                </Button>
              </div>

              <div className="mt-4 max-h-[46vh] flex-1 space-y-3 overflow-y-auto pe-1 lg:max-h-[52vh]">
                {detail.messages.map((message) => (
                  <div key={message.id} className={clsx('flex', message.sender === 'staff' ? 'justify-end' : 'justify-start')}>
                    <div className={clsx('max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-7',
                      message.sender === 'staff' ? 'bg-brand-50 text-navy-900' : 'bg-surface-3 text-navy-900')}>
                      <p className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-navy-500">
                        <b className="text-navy-700">{message.sender === 'staff' ? (message.senderName ?? 'دفتر') : (detail.name ?? 'مهمان')}</b>
                        <span>{faDateTime(message.createdAt)}</span>
                      </p>
                      <p className="whitespace-pre-wrap">{message.body}</p>
                    </div>
                  </div>
                ))}
                <div ref={messagesEndRef} />
              </div>

              {detail.status === 'open' ? (
                <div className="mt-4 border-t border-line pt-3">
                  <Textarea rows={2} value={reply} onChange={(e) => setReply(e.target.value)}
                    placeholder="پاسخ به مهمان…"
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void sendReply(); }} />
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[10px] text-navy-400">Ctrl+Enter برای ارسال سریع</span>
                    <Button className="ms-auto" loading={busy} disabled={!reply.trim()} onClick={() => void sendReply()}>
                      <SendHorizonal className="size-4" /> ارسال
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="mt-4 rounded-xl bg-surface-3 p-3 text-center text-xs text-navy-500">
                  این گفتگو بسته شده است؛ برای پاسخ دوباره آن را بازگشایی کنید.
                </p>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
