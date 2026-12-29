import { BlogImport } from './BlogImport';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, CalendarClock, Check, Eye, FileText, Globe, ImagePlus, Loader2, Mail, MessageSquare,
  Newspaper, Pencil, Plus, Search, Send, ShieldAlert, Tag, Trash2, X,
} from 'lucide-react';
import clsx from 'clsx';
import { AppShell, PageHeader } from '../../components/shell';
import { JalaliDateField } from '../../components/JalaliDateField';
import { JalaliDateTimeField } from '../../components/JalaliDateTimeField';
import {
  Badge, Button, Card, EmptyState, ErrorState, Field, Input, Loading, Modal, Pagination, Select,
  Switch, Tabs, Textarea, useToast,
} from '../../components/ui';
import { GlossyStat, PanelCard } from '../../components/panel';
import { RichTextEditor, estimateReading } from '../../components/RichTextEditor';
import { api, ApiFailure } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { faDate, faNum, relative } from '../../lib/format';

/**
 * Blog studio (WordPress-style), shared by the admin and staff shells.
 * Everything is permission-driven (`blog.*`): the super admin and the seeded
 * content-manager role see it all; any other employee sees it only when the
 * admin grants blog permissions to their role — and then, without
 * `blog.manage`, only their own posts (the API scopes the list).
 */

type Variant = 'admin' | 'staff';
const baseOf = (variant: Variant) => (variant === 'admin' ? '/admin/blog' : '/staff/blog');

interface PostSource { title: string; url: string }
interface PostFaqItem { q: string; a: string }
interface PostCta { serviceSlug: string; title: string; body: string; buttonText: string }
interface LinkSuggestion {
  id?: string; proposedTitle: string; mainKeyword?: string | null; anchorText: string;
  location?: string | null; reason?: string | null;
  priority: 'high' | 'medium' | 'low'; status: 'suggested' | 'planned' | 'produced' | 'linked';
}
const SUGGESTION_STATUS: { value: LinkSuggestion['status']; label: string }[] = [
  { value: 'suggested', label: 'پیشنهادی' },
  { value: 'planned', label: 'در برنامه تولید' },
  { value: 'produced', label: 'تولیدشده' },
  { value: 'linked', label: 'لینک‌شده' },
];
const SUGGESTION_PRIORITY: { value: LinkSuggestion['priority']; label: string }[] = [
  { value: 'high', label: 'زیاد' }, { value: 'medium', label: 'متوسط' }, { value: 'low', label: 'کم' },
];

interface Post {
  id: string; slug: string; title: string; subtitle: string | null; excerpt: string; content: string;
  categoryId: string | null; categoryTitle: string | null; tags: string[];
  coverUrl: string | null; coverAlt: string | null; authorId: string; authorName: string | null;
  status: 'draft' | 'published' | 'archived'; statusLabel: string; scheduled: boolean;
  publishedAt: string | null; seoTitle: string | null; seoDescription: string | null;
  mainKeyword: string | null; canonicalUrl: string | null; noindex: boolean; allowComments: boolean; featured: boolean;
  readingMinutes: number; viewsCount: number; commentsCount: number; pendingComments: number;
  createdAt: string; updatedAt: string;
  // content model (094)
  sources?: PostSource[]; reviewDate?: string | null; faq?: PostFaqItem[]; tips?: string[];
  cta?: PostCta | null; writerNotes?: string; linkSuggestions?: LinkSuggestion[];
}

interface Category {
  id: string; slug: string; title: string; description: string | null; icon: string | null;
  color: string | null; sortOrder: number; isActive: boolean; postsCount?: number;
}

interface BlogCommentRow {
  id: string; postId: string; postTitle: string; postSlug: string; authorName: string;
  authorEmail: string | null; body: string; status: string; statusLabel: string; createdAt: string;
}

const STATUS_TONE: Record<string, 'success' | 'warning' | 'default' | 'info'> = {
  published: 'success', draft: 'warning', archived: 'default',
};

/* ------------------------------------------------------------------ posts */

function PostsTab({ variant }: { variant: Variant }) {
  const base = baseOf(variant);
  const { can, user } = useAuth();
  const { notify } = useToast();
  const [rows, setRows] = useState<Post[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [toDelete, setToDelete] = useState<Post | null>(null);

  const load = useCallback(() => {
    setError('');
    api.list<Post>('/api/blog/posts', { status: status || undefined, q: query || undefined, page, pageSize: 15 })
      .then((res) => { setRows(res.data); setTotal(res.total); })
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت مطالب'));
  }, [status, query, page]);
  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);

  const act = async (post: Post, action: 'publish' | 'unpublish') => {
    setBusy(post.id);
    try {
      await api.post(`/api/blog/posts/${post.id}/${action}`);
      notify(action === 'publish' ? 'مطلب منتشر شد.' : 'مطلب از انتشار خارج و پیش‌نویس شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    } finally { setBusy(''); }
  };

  const remove = async () => {
    if (!toDelete) return;
    setBusy(toDelete.id);
    try {
      await api.delete(`/api/blog/posts/${toDelete.id}`);
      notify('مطلب و نظراتش حذف شدند.', 'success');
      setToDelete(null);
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'حذف ناموفق بود.', 'error');
    } finally { setBusy(''); }
  };

  return (
    <div>
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-1 items-center gap-2 rounded-2xl bg-surface-3 px-3.5 ring-1 ring-line">
          <Search className="size-4 shrink-0 text-navy-400" />
          <input value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }}
            placeholder="جست‌وجو در عنوان یا پیوند یکتا…"
            className="w-full bg-transparent py-2.5 text-sm text-navy-900 outline-none placeholder:text-navy-400" />
        </div>
        <div className="flex flex-wrap gap-2">
          {[
            { value: '', label: 'همه' },
            { value: 'published', label: 'منتشرشده' },
            { value: 'draft', label: 'پیش‌نویس' },
            { value: 'archived', label: 'بایگانی' },
          ].map((s) => (
            <button key={s.value} type="button" onClick={() => { setStatus(s.value); setPage(1); }}
              className={clsx('rounded-full px-3.5 py-2 text-xs font-bold ring-1 transition',
                status === s.value ? 'bg-brand-700 text-white ring-brand-700' : 'bg-surface text-navy-600 ring-line hover:bg-surface-3')}>
              {s.label}
            </button>
          ))}
        </div>
        {can('blog.create') && (
          <Link to={`${base}/new`} className="btn-gradient btn-md shrink-0"><Plus className="size-4" /> مطلب تازه</Link>
        )}
      </div>

      {error && <ErrorState message={error} onRetry={load} />}
      {!rows && !error && <Loading rows={4} />}
      {rows?.length === 0 && (
        <EmptyState title="هنوز مطلبی نوشته نشده است"
          description={can('blog.create') ? 'با «مطلب تازه» نخستین مقالهٔ بلاگ را بنویسید.' : 'برای نوشتن مطلب، مجوز ایجاد بلاگ لازم است.'} />
      )}
      {rows && rows.length > 0 && (
        <div className="card overflow-hidden">
          <div className="divide-y divide-line md:hidden">
            {rows.map((post) => (
              <div key={post.id} className="space-y-2.5 p-4">
                <div className="flex items-start gap-3">
                  {post.coverUrl
                    ? <img src={post.coverUrl} alt="" className="h-12 w-16 shrink-0 rounded-lg object-cover" />
                    : <span className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-brand-50 text-accent"><Newspaper className="size-5" /></span>}
                  <div className="min-w-0 flex-1">
                    <Link to={`${base}/${post.id}/edit`} className="block truncate font-bold text-navy-900 hover:text-accent">{post.title}</Link>
                    <p className="mt-0.5 truncate text-[11px] text-navy-400">/blog/{post.slug}{post.categoryTitle ? ` · ${post.categoryTitle}` : ''}</p>
                    <p className="mt-1 text-[11px] text-navy-500">{post.authorName}{post.authorId === user?.id ? ' (شما)' : ''} · {relative(post.updatedAt)}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={post.scheduled ? 'info' : STATUS_TONE[post.status]}>{post.statusLabel}</Badge>
                    <span className="inline-flex items-center gap-1 text-navy-600"><Eye className="size-3.5" /> {faNum(post.viewsCount)}</span>
                    <span className="inline-flex items-center gap-1 text-navy-600"><MessageSquare className="size-3.5" /> {faNum(post.commentsCount)}</span>
                  </div>
                  <span className="flex flex-wrap gap-1">
                    <Link to={`${base}/${post.id}/edit`} className="btn-ghost btn-sm" title="ویرایش"><Pencil className="size-4" /></Link>
                    {post.status === 'published' && !post.scheduled && (
                      <Link to={`/blog/${encodeURIComponent(post.slug)}`} target="_blank" className="btn-ghost btn-sm" title="مشاهده در سایت"><Globe className="size-4" /></Link>
                    )}
                    {can('blog.publish') && (post.status === 'published'
                      ? <button type="button" className="btn-ghost btn-sm" disabled={busy === post.id} onClick={() => void act(post, 'unpublish')} title="لغو انتشار"><X className="size-4" /></button>
                      : <button type="button" className="btn-ghost btn-sm text-emerald-700" disabled={busy === post.id} onClick={() => void act(post, 'publish')} title="انتشار"><Send className="size-4" /></button>)}
                    {can('blog.delete') && (
                      <button type="button" className="btn-ghost btn-sm text-rose-700" onClick={() => setToDelete(post)} title="حذف"><Trash2 className="size-4" /></button>
                    )}
                  </span>
                </div>
              </div>
            ))}
          </div>
          <div className="hidden table-wrap md:block">
            <table className="table">
              <thead>
                <tr><th>مطلب</th><th>نویسنده</th><th>وضعیت</th><th>بازدید / نظر</th><th>به‌روزرسانی</th><th className="text-left">اقدام</th></tr>
              </thead>
              <tbody>
                {rows.map((post) => (
                  <tr key={post.id}>
                    <td>
                      <span className="flex items-center gap-3">
                        {post.coverUrl
                          ? <img src={post.coverUrl} alt="" className="h-10 w-14 shrink-0 rounded-lg object-cover" />
                          : <span className="grid h-10 w-14 shrink-0 place-items-center rounded-lg bg-brand-50 text-accent"><Newspaper className="size-5" /></span>}
                        <span className="min-w-0">
                          <Link to={`${base}/${post.id}/edit`} className="block max-w-72 truncate font-bold text-navy-900 hover:text-accent">{post.title}</Link>
                          <span className="block text-[11px] text-navy-400">/blog/{post.slug}{post.categoryTitle ? ` · ${post.categoryTitle}` : ''}</span>
                        </span>
                      </span>
                    </td>
                    <td className="text-xs text-navy-600">{post.authorName}{post.authorId === user?.id ? ' (شما)' : ''}</td>
                    <td>
                      <Badge tone={post.scheduled ? 'info' : STATUS_TONE[post.status]}>{post.statusLabel}</Badge>
                      {post.scheduled && <span className="mt-1 block text-[10px] text-navy-400">{faDate(post.publishedAt)}</span>}
                    </td>
                    <td className="text-xs text-navy-600">
                      <span className="flex items-center gap-1"><Eye className="size-3.5" /> {faNum(post.viewsCount)}</span>
                      <span className="mt-0.5 flex items-center gap-1">
                        <MessageSquare className="size-3.5" /> {faNum(post.commentsCount)}
                        {post.pendingComments > 0 && <span className="rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-800">{faNum(post.pendingComments)} در انتظار</span>}
                      </span>
                    </td>
                    <td className="text-xs text-navy-500">{relative(post.updatedAt)}</td>
                    <td>
                      <span className="flex flex-wrap justify-end gap-1">
                        <Link to={`${base}/${post.id}/edit`} className="btn-ghost btn-sm" title="ویرایش"><Pencil className="size-4" /></Link>
                        {post.status === 'published' && !post.scheduled && (
                          <Link to={`/blog/${encodeURIComponent(post.slug)}`} target="_blank" className="btn-ghost btn-sm" title="مشاهده در سایت"><Globe className="size-4" /></Link>
                        )}
                        {can('blog.publish') && (post.status === 'published'
                          ? <button type="button" className="btn-ghost btn-sm" disabled={busy === post.id} onClick={() => void act(post, 'unpublish')} title="لغو انتشار"><X className="size-4" /></button>
                          : <button type="button" className="btn-ghost btn-sm text-emerald-700" disabled={busy === post.id} onClick={() => void act(post, 'publish')} title="انتشار"><Send className="size-4" /></button>)}
                        {can('blog.delete') && (
                          <button type="button" className="btn-ghost btn-sm text-rose-700" onClick={() => setToDelete(post)} title="حذف"><Trash2 className="size-4" /></button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {total > 15 && (
        <div className="mt-4 flex justify-center"><Pagination page={page} pageSize={15} total={total} onChange={setPage} /></div>
      )}

      <Modal open={Boolean(toDelete)} onClose={() => setToDelete(null)} title="حذف مطلب"
        footer={<>
          <Button variant="ghost" onClick={() => setToDelete(null)}>انصراف</Button>
          <Button variant="danger" loading={busy === toDelete?.id} onClick={() => void remove()}>حذف قطعی</Button>
        </>}>
        <p className="text-sm leading-7 text-navy-700">
          مطلب «{toDelete?.title}» با همهٔ نظراتش برای همیشه حذف می‌شود و پیوند آن در سایت ۴۰۴ خواهد شد.
        </p>
      </Modal>
    </div>
  );
}

/* -------------------------------------------------------------- categories */

function CategoriesTab() {
  const { can } = useAuth();
  const { notify } = useToast();
  const [rows, setRows] = useState<Category[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Partial<Category> | null>(null);
  const [toDelete, setToDelete] = useState<Category | null>(null);
  const [busy, setBusy] = useState(false);
  const canManage = can('blog.categories');

  const load = useCallback(() => {
    setError('');
    api.get<{ data: Category[] }>('/api/blog/categories').then((r) => setRows(r.data))
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت دسته‌بندی‌ها'));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    if (!editing?.title?.trim()) { notify('عنوان دسته لازم است.', 'error'); return; }
    setBusy(true);
    try {
      const payload = {
        title: editing.title, slug: editing.slug || undefined, description: editing.description || undefined,
        icon: editing.icon || undefined, color: editing.color || undefined,
        sortOrder: Number(editing.sortOrder ?? 0), isActive: editing.isActive !== false,
      };
      if (editing.id) await api.patch(`/api/blog/categories/${editing.id}`, payload);
      else await api.post('/api/blog/categories', payload);
      notify('دسته‌بندی ذخیره شد.', 'success');
      setEditing(null);
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ذخیره ناموفق بود.', 'error');
    } finally { setBusy(false); }
  };

  const remove = async () => {
    if (!toDelete) return;
    setBusy(true);
    try {
      await api.delete(`/api/blog/categories/${toDelete.id}`);
      notify('دسته‌بندی حذف شد؛ مطالب آن بدون دسته ماندند.', 'success');
      setToDelete(null);
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'حذف ناموفق بود.', 'error');
    } finally { setBusy(false); }
  };

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="text-xs leading-6 text-navy-500">دسته‌ها در صفحهٔ بلاگ به‌صورت فیلتر و روی کارت هر مطلب نمایش داده می‌شوند.</p>
        {canManage && (
          <Button className="btn-gradient" size="sm" onClick={() => setEditing({ title: '', slug: '', description: '', icon: '', color: '#2563eb', sortOrder: 0, isActive: true })}>
            <Plus className="size-4" /> دستهٔ تازه
          </Button>
        )}
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!rows && !error && <Loading rows={3} />}
      {rows?.length === 0 && <EmptyState title="دسته‌بندی‌ای تعریف نشده است" />}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows?.map((c) => (
          <Card key={c.id}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-2 font-black text-navy-900">
                  <span className="size-3 shrink-0 rounded-full ring-1 ring-navy-900/10" style={{ background: c.color ?? '#2563eb' }} aria-hidden="true" />
                  {c.title}
                </p>
                <p className="mt-1 text-[11px] text-navy-400" dir="ltr">/blog/category/{c.slug}</p>
                {c.description && <p className="mt-1 line-clamp-2 text-xs leading-6 text-navy-500">{c.description}</p>}
                <p className="mt-2 text-[11px] text-navy-400">{faNum(c.postsCount ?? 0)} مطلب{!c.isActive ? ' · غیرفعال در سایت' : ''}</p>
              </div>
              {canManage && (
                <span className="flex shrink-0 gap-1">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing({ ...c })} title="ویرایش"><Pencil className="size-4" /></button>
                  <button type="button" className="btn-ghost btn-sm text-rose-700" onClick={() => setToDelete(c)} title="حذف"><Trash2 className="size-4" /></button>
                </span>
              )}
            </div>
          </Card>
        ))}
      </div>

      <Modal open={Boolean(editing)} onClose={() => setEditing(null)} title={editing?.id ? 'ویرایش دسته‌بندی' : 'دسته‌بندی تازه'}
        footer={<>
          <Button variant="ghost" onClick={() => setEditing(null)}>انصراف</Button>
          <Button className="btn-gradient" loading={busy} onClick={() => void save()}>ذخیره دسته</Button>
        </>}>
        {editing && (
          <div className="space-y-3">
            <Field label="عنوان دسته" required>
              <Input value={editing.title ?? ''} onChange={(e) => setEditing({ ...editing, title: e.target.value })} placeholder="مثلاً آموزش و راهنما" />
            </Field>
            <Field label="پیوند یکتا (slug)" hint="خالی بگذارید تا از عنوان ساخته شود؛ در نشانی فیلتر سایت می‌آید.">
              <Input dir="ltr" className="text-left" value={editing.slug ?? ''} onChange={(e) => setEditing({ ...editing, slug: e.target.value })} placeholder="guides" />
            </Field>
            <Field label="توضیح">
              <Textarea rows={2} value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="نام آیکن" hint="مثل shield یا car-front">
                <Input dir="ltr" className="text-left" value={editing.icon ?? ''} onChange={(e) => setEditing({ ...editing, icon: e.target.value })} />
              </Field>
              <Field label="رنگ">
                <Input type="color" value={editing.color ?? '#2563eb'} onChange={(e) => setEditing({ ...editing, color: e.target.value })} />
              </Field>
              <Field label="ترتیب نمایش">
                <Input type="number" dir="ltr" className="text-left" value={editing.sortOrder ?? 0} onChange={(e) => setEditing({ ...editing, sortOrder: Number(e.target.value) })} />
              </Field>
            </div>
            <Switch checked={editing.isActive !== false} onChange={() => setEditing({ ...editing, isActive: editing.isActive === false })} label="فعال در سایت" />
          </div>
        )}
      </Modal>

      <Modal open={Boolean(toDelete)} onClose={() => setToDelete(null)} title="حذف دسته‌بندی"
        footer={<>
          <Button variant="ghost" onClick={() => setToDelete(null)}>انصراف</Button>
          <Button variant="danger" loading={busy} onClick={() => void remove()}>حذف قطعی</Button>
        </>}>
        <p className="text-sm leading-7 text-navy-700">دستهٔ «{toDelete?.title}» حذف می‌شود؛ مطالب داخل آن حذف نمی‌شوند و فقط بدون دسته می‌مانند.</p>
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------------- comments */

function CommentsTab({ variant }: { variant: Variant }) {
  const { notify } = useToast();
  const [rows, setRows] = useState<BlogCommentRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('pending');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    setError('');
    api.list<BlogCommentRow>('/api/blog/comments', { status: status || undefined, page, pageSize: 20 })
      .then((res) => { setRows(res.data); setTotal(res.total); })
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت نظرات'));
  }, [status, page]);
  useEffect(load, [load]);

  const decide = async (row: BlogCommentRow, next: string) => {
    setBusy(row.id);
    try {
      await api.post(`/api/blog/comments/${row.id}/decision`, { status: next });
      notify(next === 'approved' ? 'نظر تأیید و در سایت منتشر شد.' : 'تصمیم ثبت شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    } finally { setBusy(''); }
  };

  const remove = async (row: BlogCommentRow) => {
    setBusy(row.id);
    try {
      await api.delete(`/api/blog/comments/${row.id}`);
      notify('نظر حذف شد.', 'success');
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'حذف ناموفق بود.', 'error');
    } finally { setBusy(''); }
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2">
        {[
          { value: 'pending', label: 'در انتظار بررسی' },
          { value: 'approved', label: 'تأییدشده' },
          { value: 'rejected', label: 'ردشده' },
          { value: 'spam', label: 'هرزنامه' },
          { value: '', label: 'همه' },
        ].map((s) => (
          <button key={s.value} type="button" onClick={() => { setStatus(s.value); setPage(1); }}
            className={clsx('rounded-full px-3.5 py-2 text-xs font-bold ring-1 transition',
              status === s.value ? 'bg-brand-700 text-white ring-brand-700' : 'bg-surface text-navy-600 ring-line hover:bg-surface-3')}>
            {s.label}
          </button>
        ))}
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!rows && !error && <Loading rows={4} />}
      {rows?.length === 0 && <EmptyState title="نظری در این وضعیت نیست" />}
      <div className="space-y-3">
        {rows?.map((row) => (
          <Card key={row.id}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="grid size-9 place-items-center rounded-full bg-brand-50 text-xs font-black text-accent">{row.authorName.trim().charAt(0) || '؟'}</span>
              <span className="min-w-0">
                <span className="block text-sm font-bold text-navy-900">{row.authorName}{row.authorEmail ? <span className="ms-2 text-[11px] font-normal text-navy-400" dir="ltr">{row.authorEmail}</span> : null}</span>
                <span className="block text-[11px] text-navy-400">
                  روی مطلب «{row.postTitle}» · {faDate(row.createdAt)} ({relative(row.createdAt)})
                </span>
              </span>
              <Badge tone={row.status === 'approved' ? 'success' : row.status === 'pending' ? 'warning' : 'danger'}>{row.statusLabel}</Badge>
              <span className="ms-auto flex flex-wrap gap-1">
                {row.status !== 'approved' && (
                  <button type="button" className="btn btn-sm bg-emerald-600 font-bold text-white hover:brightness-90" disabled={busy === row.id} onClick={() => void decide(row, 'approved')}>
                    <Check className="size-4" /> تأیید
                  </button>
                )}
                {row.status !== 'rejected' && (
                  <button type="button" className="btn-soft btn-sm" disabled={busy === row.id} onClick={() => void decide(row, 'rejected')}>رد</button>
                )}
                {row.status !== 'spam' && (
                  <button type="button" className="btn-ghost btn-sm" disabled={busy === row.id} onClick={() => void decide(row, 'spam')} title="هرزنامه"><ShieldAlert className="size-4" /></button>
                )}
                <button type="button" className="btn-ghost btn-sm text-rose-700" disabled={busy === row.id} onClick={() => void remove(row)} title="حذف"><Trash2 className="size-4" /></button>
              </span>
            </div>
            <p className="mt-2.5 whitespace-pre-wrap text-sm leading-7 text-navy-700">{row.body}</p>
          </Card>
        ))}
      </div>
      {total > 20 && <div className="mt-4 flex justify-center"><Pagination page={page} pageSize={20} total={total} onChange={setPage} /></div>}
    </div>
  );
}

/* ------------------------------------------------------------- subscribers */

function SubscribersTab() {
  const { notify } = useToast();
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    api.list<any>('/api/blog/subscribers', { pageSize: 100 }).then((res) => setRows(res.data))
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت مشترکان'));
  }, []);
  useEffect(load, [load]);
  const toggle = async (row: any) => {
    try {
      await api.patch(`/api/blog/subscribers/${row.id}`, { isActive: !row.isActive });
      load();
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'خطا', 'error');
    }
  };
  return (
    <div>
      <p className="mb-4 text-xs leading-6 text-navy-500">ایمیل‌هایی که از باکس «عضویت در خبرنامه» صفحهٔ بلاگ ثبت شده‌اند.</p>
      {error && <ErrorState message={error} onRetry={load} />}
      {!rows && !error && <Loading rows={3} />}
      {rows?.length === 0 && <EmptyState title="هنوز مشترکی ثبت نشده است" />}
      {rows && rows.length > 0 && (
        <div className="table-wrap card">
          <table className="table">
            <thead><tr><th>ایمیل</th><th>تاریخ عضویت</th><th>وضعیت</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td dir="ltr" className="text-left font-medium text-navy-800">{r.email}</td>
                  <td className="text-xs text-navy-500">{faDate(r.createdAt)}</td>
                  <td><Switch checked={r.isActive} onChange={() => void toggle(r)} label={r.isActive ? 'فعال' : 'غیرفعال'} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- admin */

export function BlogAdmin({ variant }: { variant: Variant }) {
  const { can } = useAuth();
  const [tab, setTab] = useState('posts');
  const [stats, setStats] = useState<any>(null);

  useEffect(() => {
    api.get<{ data: any }>('/api/blog/stats').then((r) => setStats(r.data)).catch(() => undefined);
  }, [tab]);

  const tabs = [
    { key: 'posts', label: 'مطالب', count: stats?.posts?.total },
    ...(can('blog.create') ? [{ key: 'import', label: 'ورود از فایل' }] : []),
    { key: 'categories', label: 'دسته‌بندی‌ها' },
    ...(can('blog.comments') ? [{ key: 'comments', label: 'نظرات', count: stats?.pendingComments }] : []),
    ...(can('blog.manage') ? [{ key: 'subscribers', label: 'خبرنامه', count: stats?.subscribers }] : []),
  ];

  return (
    <AppShell variant={variant}>
      <PageHeader
        title="بلاگ و تولید محتوا"
        description="مطلب بنویسید، منتشر کنید، نظرات را مدیریت کنید و برای موتورهای جست‌وجو آماده باشید — مثل وردپرس، داخل خودِ سامانه."
        actions={can('blog.create') ? <Link to={`${baseOf(variant)}/new`} className="btn-gradient btn-md"><Plus className="size-4" /> مطلب تازه</Link> : undefined}
      />

      {stats && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <GlossyStat color="#2563eb" icon={<Newspaper className="size-7" />} label="کل مطالب" value={faNum(stats.posts.total)}
            sub={`منتشرشده: ${faNum(stats.posts.published)} · پیش‌نویس: ${faNum(stats.posts.draft)}`} />
          <GlossyStat color="#16a34a" icon={<Eye className="size-7" />} label="مجموع بازدیدها" value={faNum(stats.totalViews)} />
          <GlossyStat color="#d97706" icon={<MessageSquare className="size-7" />} label="نظرات در انتظار بررسی" value={faNum(stats.pendingComments)} />
          <GlossyStat color="#7c3aed" icon={<Mail className="size-7" />} label="مشترکان خبرنامه" value={faNum(stats.subscribers)} />
        </div>
      )}

      <div className="mb-5">
        <Tabs tabs={tabs} active={tab} onChange={setTab} />
      </div>

      {tab === 'posts' && <PostsTab variant={variant} />}
      {tab === 'import' && can('blog.create') && <BlogImport base={baseOf(variant)} />}
      {tab === 'categories' && <CategoriesTab />}
      {tab === 'comments' && can('blog.comments') && <CommentsTab variant={variant} />}
      {tab === 'subscribers' && can('blog.manage') && <SubscribersTab />}
    </AppShell>
  );
}

/* ------------------------------------------------------------------ editor */

const slugPreview = (title: string) => title.trim().toLowerCase().replace(/[\u200c\u200d]/g, '-').replace(/[^a-z0-9\u0600-\u06FF]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 120);

/** Row list editor shared by sources / FAQ / tips / link-suggestion panels. */
function AddRowButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-line py-2 text-xs font-bold text-navy-500 transition hover:border-brand-400 hover:text-accent">
      <Plus className="size-3.5" /> {label}
    </button>
  );
}

function MiniIconButton({ label, onClick, danger }: { label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className={clsx('grid size-8 shrink-0 place-items-center rounded-lg transition',
        danger ? 'text-rose-700 hover:bg-rose-50' : 'text-navy-400 hover:bg-surface-3')}>
      <Trash2 className="size-4" />
    </button>
  );
}

function SourcesPanel({ sources, reviewDate, onChange, onDate }: {
  sources: PostSource[]; reviewDate: string;
  onChange: (v: PostSource[]) => void; onDate: (v: string) => void;
}) {
  const patch = (i: number, p: Partial<PostSource>) => onChange(sources.map((s, idx) => (idx === i ? { ...s, ...p } : s)));
  return (
    <PanelCard title="منابع و راستی‌آزمایی">
      <p className="mb-2 text-[11px] leading-5 text-navy-400">منابع رسمی مقاله در انتهای صفحهٔ عمومی نمایش داده می‌شوند؛ تاریخ راستی‌آزمایی کنار آن درج می‌شود.</p>
      {sources.length === 0 && <p className="text-xs text-navy-400">هنوز منبعی ثبت نشده است.</p>}
      {sources.map((s, i) => (
        <div key={i} className="mb-2 flex gap-2 rounded-xl bg-surface-3 p-2.5 ring-1 ring-line">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Input value={s.title} placeholder="عنوان منبع (مثلاً: سایت سازمان تأمین اجتماعی)"
              onChange={(e) => patch(i, { title: e.target.value })} />
            <Input dir="ltr" className="text-left" value={s.url} placeholder="https://…"
              onChange={(e) => patch(i, { url: e.target.value })} />
          </div>
          <MiniIconButton label="حذف منبع" danger onClick={() => onChange(sources.filter((_, idx) => idx !== i))} />
        </div>
      ))}
      <AddRowButton label="افزودن منبع" onClick={() => onChange([...sources, { title: '', url: '' }])} />
      <div className="mt-3">
        <Field label="تاریخ راستی‌آزمایی (Fact-check)" hint="تاریخی که مطالب و اعداد مقاله دوباره با منابع رسمی کنترل شده‌اند.">
          <JalaliDateField value={reviewDate} onChange={(iso) => onDate(iso)} />
        </Field>
      </div>
    </PanelCard>
  );
}

function FaqPanel({ faq, onChange }: { faq: PostFaqItem[]; onChange: (v: PostFaqItem[]) => void }) {
  const patch = (i: number, p: Partial<PostFaqItem>) => onChange(faq.map((f, idx) => (idx === i ? { ...f, ...p } : f)));
  return (
    <PanelCard title="سؤالات متداول (FAQ)">
      <p className="mb-2 text-[11px] leading-5 text-navy-400">آکاردئون زیر متن مقاله عمومی نمایش داده می‌شود؛ فقط برای پرسش‌های واقعی و پاسخ‌های کامل.</p>
      {faq.length === 0 && <p className="text-xs text-navy-400">سؤالی ثبت نشده است.</p>}
      {faq.map((f, i) => (
        <div key={i} className="mb-2 rounded-xl bg-surface-3 p-2.5 ring-1 ring-line">
          <div className="flex gap-2">
            <Textarea rows={1} value={f.q} placeholder="سؤال" onChange={(e) => patch(i, { q: e.target.value })} />
            <MiniIconButton label="حذف سؤال" danger onClick={() => onChange(faq.filter((_, idx) => idx !== i))} />
          </div>
          <Textarea rows={2} className="mt-1.5" value={f.a} placeholder="پاسخ کامل…" onChange={(e) => patch(i, { a: e.target.value })} />
        </div>
      ))}
      <AddRowButton label="افزودن سؤال" onClick={() => onChange([...faq, { q: '', a: '' }])} />
    </PanelCard>
  );
}

function TipsPanel({ tips, onChange }: { tips: string[]; onChange: (v: string[]) => void }) {
  return (
    <PanelCard title="جعبهٔ «نکات مهم»">
      <p className="mb-2 text-[11px] leading-5 text-navy-400">تا ده نکتهٔ کوتاه؛ در کنار سؤالات متداول صفحهٔ مقاله نمایش داده می‌شود.</p>
      {tips.length === 0 && <p className="text-xs text-navy-400">نکته‌ای ثبت نشده است.</p>}
      {tips.map((t, i) => (
        <div key={i} className="mb-2 flex gap-2">
          <Input value={t} placeholder="مثلاً: قیمت‌ها و مهلت‌ها را پیش از مراجعه از سامانهٔ رسمی استعلام بگیرید."
            onChange={(e) => onChange(tips.map((x, idx) => (idx === i ? e.target.value : x)))} />
          <MiniIconButton label="حذف نکته" danger onClick={() => onChange(tips.filter((_, idx) => idx !== i))} />
        </div>
      ))}
      <AddRowButton label="افزودن نکته" onClick={() => onChange([...tips, ''])} />
    </PanelCard>
  );
}

/** Picks a REAL published service from the public catalogue for the CTA link. */
function CtaServicePicker({ value, onPick }: { value: string; onPick: (v: string) => void }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<{ slug: string; title: string }[]>([]);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      api.list<{ slug: string; title: string }>('/api/public/services', { q: query || undefined, pageSize: 20 })
        .then((r) => setItems(r.data.map((s) => ({ slug: s.slug, title: s.title }))))
        .catch(() => setItems([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!value || title) return;
    api.get<{ data: { slug: string; title: string } }>(`/api/public/services/${encodeURIComponent(value)}`)
      .then((r) => setTitle(r.data.title))
      .catch(() => setTitle(''));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="relative">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-3 px-3 py-2 ring-1 ring-line">
        <span className="text-[11px] font-bold text-navy-400">خدمت انتخاب‌شده:</span>
        {value ? (
          <span className="flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-800" dir="ltr">
            /services/{value}
            <button type="button" aria-label="حذف خدمت" onClick={() => { onPick(''); setTitle(''); }}><X className="size-3" /></button>
          </span>
        ) : (
          <span className="text-[11px] font-bold text-rose-700">هیچ خدمتی انتخاب نشده — CTA نمایش داده نمی‌شود</span>
        )}
        {value && title && <span className="text-[11px] font-bold text-navy-600">{title}</span>}
      </div>
      <Input value={query} onChange={(e) => { setQuery(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        placeholder="جست‌وجو در خدمات واقعی سایت (مثلاً: وام ازدواج)…" className="mt-2" />
      {open && items.length > 0 && (
        <div className="absolute z-20 mt-1 max-h-52 w-full overflow-auto rounded-xl border border-line bg-surface shadow-lg">
          {items.map((s) => (
            <button key={s.slug} type="button"
              className="block w-full px-3 py-2 text-start text-xs font-bold text-navy-700 hover:bg-brand-50"
              onClick={() => { onPick(s.slug); setTitle(s.title); setOpen(false); setQuery(''); }}>
              {s.title} <span className="text-navy-500" dir="ltr">({s.slug})</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CtaPanel({ cta, onChange }: { cta: PostCta | null; onChange: (v: PostCta | null) => void }) {
  const set = (p: Partial<PostCta>) => onChange({ serviceSlug: '', title: '', body: '', buttonText: 'مشاهده خدمت', ...(cta ?? {}), ...p });
  return (
    <PanelCard title="دکمهٔ اقدام (CTA) — ارجاع به خدمت واقعی">
      <p className="mb-2 text-[11px] leading-5 text-navy-400">باکس زیر متن مقاله به صفحهٔ واقعی همان خدمت در سایت لینک می‌دهد؛ فقط از فهرست خدمات منتشرشده انتخاب کنید.</p>
      <div className="mb-3 flex items-center justify-between rounded-xl bg-surface-3 px-3 py-2 ring-1 ring-line">
        <span className="text-xs font-bold text-navy-600">نمایش باکس CTA در صفحهٔ مقاله</span>
        <Switch checked={Boolean(cta)} label="فعال باشد" onChange={() => onChange(cta ? null : { serviceSlug: '', title: '', body: '', buttonText: 'مشاهده خدمت' })} />
      </div>
      {cta && (
        <div className="space-y-3">
          <Field label="خدمت واقعی مقصد" required>
            <CtaServicePicker value={cta.serviceSlug} onPick={(slug) => set({ serviceSlug: slug })} />
          </Field>
          <Field label="عنوان باکس">
            <Input value={cta.title} placeholder="مثلاً: ثبت درخواست وام ازدواج از طریق تک پیشخوان"
              onChange={(e) => set({ title: e.target.value })} />
          </Field>
          <Field label="متن کوتاه">
            <Textarea rows={2} value={cta.body} placeholder="یک جمله کوتاه زیر عنوان…" onChange={(e) => set({ body: e.target.value })} />
          </Field>
          <Field label="متن دکمه">
            <Input value={cta.buttonText} placeholder="مشاهده خدمت" onChange={(e) => set({ buttonText: e.target.value })} />
          </Field>
        </div>
      )}
    </PanelCard>
  );
}

/** PRIVATE writer notes + future link-building suggestions (never public). */
function WriterNotesPanel({ notes, onNotes, suggestions, onSuggestions }: {
  notes: string; onNotes: (v: string) => void;
  suggestions: LinkSuggestion[]; onSuggestions: (v: LinkSuggestion[]) => void;
}) {
  const patch = (i: number, p: Partial<LinkSuggestion>) => onSuggestions(suggestions.map((s, idx) => (idx === i ? { ...s, ...p } : s)));
  return (
    <PanelCard title="یادداشت‌های نویسنده و پیشنهادهای لینک‌سازی آینده">
      <div className="mb-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 ring-1 ring-amber-200">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-700" />
        <p className="text-[11px] font-bold leading-5 text-amber-800">
          کاملاً خصوصی: این بخش فقط در استودیو ذخیره و ویرایش می‌شود و هرگز در HTML صفحهٔ عمومی، خروجی API عمومی یا نقشهٔ سایت قرار نمی‌گیرد.
        </p>
      </div>
      <Field label="یادداشت‌های آزاد نویسنده" hint="پیگیری‌ها، منابع در حال بررسی، نکته‌های ویراستاری…">
        <Textarea rows={4} value={notes} onChange={(e) => onNotes(e.target.value)}
          placeholder="مثلاً: عدد حق بیمهٔ سال ۱۴۰۵ را بعد از ابلاغ رسمی اضافه کنم…" />
      </Field>
      <div className="mt-4">
        <p className="mb-1 text-xs font-black text-navy-700">پیشنهادهای لینک‌سازی مقاله‌های آینده</p>
        <p className="mb-2 text-[11px] text-navy-400">
          برای هر مقالهٔ آیندهٔ پیشنهادی: عنوان، کلمهٔ کلیدی، عبارت دقیق لنگر، محل قرارگیری در همین مقاله، دلیل ارتباط، اولویت و وضعیت.
        </p>
        {suggestions.length === 0 && <p className="text-xs text-navy-400">پیشنهادی ثبت نشده است.</p>}
        {suggestions.map((s, i) => (
          <div key={i} className="mb-2 rounded-xl bg-surface-3 p-2.5 ring-1 ring-line">
            <div className="flex gap-2">
              <Input value={s.proposedTitle} placeholder="عنوان پیشنهادی مقالهٔ آینده"
                onChange={(e) => patch(i, { proposedTitle: e.target.value })} />
              <MiniIconButton label="حذف پیشنهاد" danger onClick={() => onSuggestions(suggestions.filter((_, idx) => idx !== i))} />
            </div>
            <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
              <Input value={s.mainKeyword ?? ''} placeholder="کلمهٔ کلیدی اصلی"
                onChange={(e) => patch(i, { mainKeyword: e.target.value })} />
              <Input value={s.anchorText} placeholder="عبارت دقیق لنگر (در همین مقاله)"
                onChange={(e) => patch(i, { anchorText: e.target.value })} />
              <Input value={s.location ?? ''} placeholder="محل دقیق در این مقاله (مثلاً: بخش مدارک، بند ۲)"
                onChange={(e) => patch(i, { location: e.target.value })} />
              <Input value={s.reason ?? ''} placeholder="دلیل ارتباط و کمک لینک"
                onChange={(e) => patch(i, { reason: e.target.value })} />
              <Select value={s.priority} onChange={(e) => patch(i, { priority: e.target.value as LinkSuggestion['priority'] })}
                options={SUGGESTION_PRIORITY} />
              <Select value={s.status} onChange={(e) => patch(i, { status: e.target.value as LinkSuggestion['status'] })}
                options={SUGGESTION_STATUS} />
            </div>
          </div>
        ))}
        <AddRowButton label="افزودن پیشنهاد لینک‌سازی"
          onClick={() => onSuggestions([...suggestions, {
            proposedTitle: '', mainKeyword: '', anchorText: '', location: '', reason: '',
            priority: 'medium', status: 'suggested',
          }])} />
      </div>
    </PanelCard>
  );
}

export function BlogEditor({ variant }: { variant: Variant }) {
  const base = baseOf(variant);
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const { notify } = useToast();
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(Boolean(id));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [slugTouched, setSlugTouched] = useState(Boolean(id));
  const [form, setForm] = useState({
    title: '', subtitle: '', slug: '', excerpt: '', content: '',
    categoryId: '', tags: [] as string[], coverUrl: '', coverAlt: '',
    status: 'draft' as 'draft' | 'published' | 'archived', publishedAt: '',
    seoTitle: '', seoDescription: '', mainKeyword: '', canonicalUrl: '', noindex: false,
    allowComments: true, featured: false,
    // content model (094)
    sources: [] as PostSource[], reviewDate: '', faq: [] as PostFaqItem[], tips: [] as string[],
    cta: null as PostCta | null,
    writerNotes: '', linkSuggestions: [] as LinkSuggestion[],
  });
  const [meta, setMeta] = useState<{ viewsCount: number; authorName: string | null } | null>(null);

  useEffect(() => {
    api.get<{ data: Category[] }>('/api/blog/categories').then((r) => setCategories(r.data)).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    api.get<{ data: Post }>(`/api/blog/posts/${id}`)
      .then((r) => {
        const p = r.data;
        setMeta({ viewsCount: p.viewsCount, authorName: p.authorName });
        setForm({
          title: p.title, subtitle: p.subtitle ?? '', slug: p.slug, excerpt: p.excerpt ?? '',
          content: p.content ?? '', categoryId: p.categoryId ?? '', tags: p.tags ?? [],
          coverUrl: p.coverUrl ?? '', coverAlt: p.coverAlt ?? '',
          status: p.status, publishedAt: p.publishedAt ? p.publishedAt.slice(0, 16) : '',
          seoTitle: p.seoTitle ?? '', seoDescription: p.seoDescription ?? '',
          mainKeyword: p.mainKeyword ?? '', canonicalUrl: p.canonicalUrl ?? '', noindex: p.noindex,
          allowComments: p.allowComments, featured: p.featured,
          sources: p.sources ?? [], reviewDate: p.reviewDate ?? '', faq: p.faq ?? [], tips: p.tips ?? [],
          cta: p.cta ?? null,
          writerNotes: p.writerNotes ?? '',
          linkSuggestions: (p.linkSuggestions ?? []).map((s) => ({
            ...s, priority: s.priority ?? 'medium', status: s.status ?? 'suggested',
          })),
        });
      })
      .catch((err) => setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت مطلب'))
      .finally(() => setLoading(false));
  }, [id]);

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const reading = useMemo(() => estimateReading(form.content), [form.content]);

  const uploadCover = async (file: File) => {
    setCoverBusy(true);
    try {
      const res = await api.upload<{ data: { id: string } }>('/api/files/upload', file, { purpose: 'blog' });
      set({ coverUrl: `/api/public/blog/media/${res.data.id}` });
      notify('تصویر شاخص بارگذاری شد.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'بارگذاری ناموفق بود.', 'error');
    } finally { setCoverBusy(false); }
  };

  const addTag = () => {
    const value = tagInput.trim().replace(/،$/, '');
    if (value && !form.tags.includes(value)) set({ tags: [...form.tags, value].slice(0, 30) });
    setTagInput('');
  };

  const save = async (statusOverride?: 'draft' | 'published') => {
    if (form.title.trim().length < 3) { notify('عنوان مطلب لازم است.', 'error'); return; }
    setSaving(true);
    try {
      const payload = {
        title: form.title.trim(),
        subtitle: form.subtitle.trim() || null,
        slug: form.slug.trim() || undefined,
        excerpt: form.excerpt.trim() || null,
        content: form.content,
        categoryId: form.categoryId || null,
        tags: form.tags,
        coverUrl: form.coverUrl.trim() || null,
        coverAlt: form.coverAlt.trim() || null,
        status: statusOverride ?? form.status,
        publishedAt: form.publishedAt ? new Date(form.publishedAt).toISOString() : null,
        seoTitle: form.seoTitle.trim() || null,
        seoDescription: form.seoDescription.trim() || null,
        mainKeyword: form.mainKeyword.trim() || null,
        canonicalUrl: form.canonicalUrl.trim() || null,
        noindex: form.noindex,
        allowComments: form.allowComments,
        featured: form.featured,
        sources: form.sources.filter((s) => s.title.trim() && s.url.trim()),
        reviewDate: form.reviewDate || null,
        faq: form.faq.filter((f) => f.q.trim() && f.a.trim()),
        tips: form.tips.map((t) => t.trim()).filter(Boolean),
        cta: form.cta && form.cta.serviceSlug.trim() ? {
          serviceSlug: form.cta.serviceSlug.trim(),
          title: form.cta.title.trim() || form.title.trim(),
          body: form.cta.body.trim(),
          buttonText: form.cta.buttonText.trim() || 'مشاهده خدمت',
        } : null,
        writerNotes: form.writerNotes,
        linkSuggestions: form.linkSuggestions
          .filter((s) => s.proposedTitle.trim() && s.anchorText.trim())
          .map((s) => ({
            proposedTitle: s.proposedTitle.trim(),
            mainKeyword: s.mainKeyword?.trim() || null,
            anchorText: s.anchorText.trim(),
            location: s.location?.trim() || null,
            reason: s.reason?.trim() || null,
            priority: s.priority,
            status: s.status,
          })),
      };
      if (id) {
        const res = await api.patch<{ data: Post }>(`/api/blog/posts/${id}`, payload);
        set({ status: res.data.status, slug: res.data.slug });
        setSlugTouched(true);
        notify('مطلب ذخیره شد.', 'success');
      } else {
        const res = await api.post<{ data: Post }>('/api/blog/posts', payload);
        notify(res.data.status === 'published' ? 'مطلب منتشر شد.' : 'پیش‌نویس ذخیره شد.', 'success');
        navigate(`${base}/${res.data.id}/edit`, { replace: true });
      }
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ذخیره ناموفق بود.', 'error');
    } finally { setSaving(false); }
  };

  if (loading) return <AppShell variant={variant}><Loading rows={6} /></AppShell>;
  if (error) return <AppShell variant={variant}><ErrorState message={error} /></AppShell>;

  const effectiveSlug = form.slug.trim() || slugPreview(form.title);
  const seoTitleText = form.seoTitle || form.title || 'عنوان مطلب';
  const seoDescText = form.seoDescription || form.excerpt || 'توضیح متا در نتایج جست‌وجو و اشتراک‌گذاری نمایش داده می‌شود.';

  return (
    <AppShell variant={variant}>
      <PageHeader
        title={id ? 'ویرایش مطلب' : 'مطلب تازه'}
        description={id ? `نویسنده: ${meta?.authorName ?? '—'} · بازدید: ${faNum(meta?.viewsCount ?? 0)}` : 'عنوان، متن و تصویر شاخص را آماده کنید؛ اول می‌توانید پیش‌نویس ذخیره کنید.'}
        backTo={base}
        actions={<>
          {effectiveSlug && (
            <Link
              to={form.status === 'published'
                ? `/blog/${encodeURIComponent(effectiveSlug)}`
                : `/blog/${encodeURIComponent(effectiveSlug)}?preview=1`}
              target="_blank" className="btn-soft btn-md"
            >
              <Eye className="size-4" /> {form.status === 'published' ? 'مشاهده در سایت' : 'پیش‌نمایش پیش‌نویس'}
            </Link>
          )}
          <Button variant="ghost" loading={saving} onClick={() => void save('draft')}>ذخیره پیش‌نویس</Button>
          {can('blog.publish')
            ? <Button className="btn-gradient" loading={saving} onClick={() => void save('published')}><Send className="size-4" /> {form.status === 'published' ? 'به‌روزرسانی انتشار' : 'انتشار'}</Button>
            : <Button className="btn-gradient" loading={saving} onClick={() => void save()}>ذخیره</Button>}
        </>}
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card>
            <Field label="عنوان مطلب" required>
              <Input value={form.title} className="text-lg font-black" placeholder="عنوان جذاب و روشن بنویسید…"
                onChange={(e) => {
                  const title = e.target.value;
                  set(slugTouched ? { title } : { title, slug: slugPreview(title) });
                }} />
            </Field>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="زیرعنوان" hint="یک جملهٔ تکمیلی زیر عنوان در صفحهٔ مطلب">
                <Input value={form.subtitle} onChange={(e) => set({ subtitle: e.target.value })} />
              </Field>
              <Field label="پیوند یکتا (slug)" hint={`نشانی نهایی: /blog/${effectiveSlug || '…'}`}>
                <Input dir="ltr" className="text-left" value={form.slug}
                  onChange={(e) => { setSlugTouched(true); set({ slug: e.target.value }); }} />
              </Field>
            </div>
            <div className="mt-4">
              <RichTextEditor value={form.content} onChange={(html) => set({ content: html })} />
              <p className="mt-2 text-[11px] text-navy-400">
                {faNum(reading.words)} واژه · زمان مطالعهٔ تقریبی: {faNum(reading.minutes)} دقیقه
              </p>
            </div>
            <div className="mt-4">
              <Field label="چکیده" hint="روی کارت مطلب و در پیش‌فرضِ توضیح متا می‌آید؛ خالی باشد از ابتدای متن ساخته می‌شود.">
                <Textarea rows={3} value={form.excerpt} onChange={(e) => set({ excerpt: e.target.value })} />
              </Field>
            </div>
          </Card>

          <PanelCard title="سئو (SEO)">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={`عنوان سئو (${faNum((form.seoTitle || form.title).length)} نویسه)`} hint="خالی = همان عنوان مطلب؛ پیشنهاد: زیر ۶۰ نویسه.">
                <Input value={form.seoTitle} onChange={(e) => set({ seoTitle: e.target.value })} />
              </Field>
              <Field label="نشانی canonical (اختیاری)" hint="فقط اگر نسخهٔ اصلی این محتوا جای دیگری است.">
                <Input dir="ltr" className="text-left" value={form.canonicalUrl} onChange={(e) => set({ canonicalUrl: e.target.value })} placeholder="https://…" />
              </Field>
            </div>
            <div className="mt-3">
              <Field label="کلیدواژهٔ اصلی" hint="یک عبارت جست‌وجوی اصلی؛ برچسب‌ها برای موضوعات مرتبط‌اند.">
                <Input value={form.mainKeyword} onChange={(e) => set({ mainKeyword: e.target.value })} maxLength={160} />
              </Field>
            </div>
            <div className="mt-3">
              <Field label={`توضیح متا (${faNum((form.seoDescription || form.excerpt).length)} نویسه)`} hint="پیشنهاد: ۱۲۰ تا ۱۶۰ نویسه با کلیدواژهٔ اصلی.">
                <Textarea rows={2} value={form.seoDescription} onChange={(e) => set({ seoDescription: e.target.value })} />
              </Field>
            </div>
            <div className="mt-3 rounded-2xl bg-surface-3 p-3.5 ring-1 ring-line">
              <p className="mb-1 text-[10px] font-bold text-navy-400">پیش‌نمایش در نتایج جست‌وجو</p>
              <p className="truncate text-[13px] font-bold text-accent">{seoTitleText}</p>
              <p className="truncate text-[11px] text-emerald-700" dir="ltr">/blog/{effectiveSlug || '…'}</p>
              <p className="mt-0.5 line-clamp-2 text-xs leading-6 text-navy-500">{seoDescText}</p>
            </div>
            <div className="mt-3">
              <Switch checked={form.noindex} onChange={() => set({ noindex: !form.noindex })}
                label="مخفی از موتورهای جست‌وجو (noindex)" hint="مطلب در نقشهٔ سایت نمی‌آید و برچسب noindex می‌گیرد." />
            </div>
          </PanelCard>

          <SourcesPanel sources={form.sources} reviewDate={form.reviewDate}
            onChange={(sources) => set({ sources })} onDate={(reviewDate) => set({ reviewDate })} />
          <FaqPanel faq={form.faq} onChange={(faq) => set({ faq })} />
          <TipsPanel tips={form.tips} onChange={(tips) => set({ tips })} />
          <CtaPanel cta={form.cta} onChange={(cta) => set({ cta })} />
        </div>

        <div className="space-y-5">
          <PanelCard title="انتشار">
            <Field label="وضعیت">
              <Select value={form.status} onChange={(e) => set({ status: e.target.value as typeof form.status })}
                options={[
                  { value: 'draft', label: 'پیش‌نویس' },
                  { value: 'published', label: can('blog.publish') ? 'منتشرشده' : 'منتشرشده (نیازمند مجوز انتشار)' },
                  { value: 'archived', label: 'بایگانی' },
                ]} />
            </Field>
            <div className="mt-3">
              <Field label="تاریخ انتشار" hint="آینده انتخاب کنید تا مطلب زمان‌بندی شود؛ خالی = همین حالا.">
                <JalaliDateTimeField value={form.publishedAt} clearable={false}
                  onChange={(value) => set({ publishedAt: value })} />
              </Field>
            </div>
            <div className="mt-4 space-y-3">
              <Switch checked={form.featured} onChange={() => set({ featured: !form.featured })} label="مطلب برگزیده" />
              <Switch checked={form.allowComments} onChange={() => set({ allowComments: !form.allowComments })} label="امکان ثبت نظر برای خوانندگان" hint="نظرات همیشه پس از تأیید مدیر منتشر می‌شوند." />
            </div>
            <div className="mt-4 flex gap-2">
              <Button variant="ghost" className="flex-1" loading={saving} onClick={() => void save('draft')}>پیش‌نویس</Button>
              {can('blog.publish') && (
                <Button className="btn-gradient flex-1" loading={saving} onClick={() => void save('published')}>
                  <CalendarClock className="size-4" /> انتشار
                </Button>
              )}
            </div>
          </PanelCard>

          <PanelCard title="دسته‌بندی و برچسب‌ها">
            <Field label="دسته‌بندی">
              <Select value={form.categoryId} onChange={(e) => set({ categoryId: e.target.value })}
                options={[{ value: '', label: 'بدون دسته' }, ...categories.map((c) => ({ value: c.id, label: c.title }))]} />
            </Field>
            <div className="mt-4">
              <Field label="برچسب‌ها" hint="برچسب را بنویسید و Enter بزنید؛ برای سئو و فیلتر سایت استفاده می‌شود.">
                <div className="flex gap-2">
                  <Input value={tagInput} onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } }}
                    placeholder="مثلاً: تعویض پلاک" />
                  <Button variant="ghost" onClick={addTag}><Plus className="size-4" /></Button>
                </div>
              </Field>
              {form.tags.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {form.tags.map((t) => (
                    <span key={t} className="flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-800">
                      <Tag className="size-3" /> {t}
                      <button type="button" aria-label={`حذف ${t}`} onClick={() => set({ tags: form.tags.filter((x) => x !== t) })}><X className="size-3" /></button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </PanelCard>

          <PanelCard title="تصویر شاخص">
            {form.coverUrl ? (
              <img src={form.coverUrl} alt={form.coverAlt || ''} className="h-40 w-full rounded-2xl object-cover ring-1 ring-line" />
            ) : (
              <div className="grid h-40 place-items-center rounded-2xl bg-surface-3 text-navy-500 ring-1 ring-line"><FileText className="size-10" /></div>
            )}
            <label className="btn-soft btn-md mt-3 w-full cursor-pointer">
              {coverBusy ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />} بارگذاری تصویر
              <input type="file" accept="image/*" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadCover(f); e.target.value = ''; }} />
            </label>
            <div className="mt-3 space-y-3">
              <Field label="یا نشانی تصویر">
                <Input dir="ltr" className="text-left" value={form.coverUrl} onChange={(e) => set({ coverUrl: e.target.value })} placeholder="https://… یا /images/…" />
              </Field>
              <Field label="متن جایگزین (alt)" hint="برای سئو و دسترس‌پذیری تصویر شاخص.">
                <Input value={form.coverAlt} onChange={(e) => set({ coverAlt: e.target.value })} />
              </Field>
              {form.coverUrl && (
                <button type="button" className="text-xs font-bold text-rose-700 hover:underline" onClick={() => set({ coverUrl: '' })}>
                  حذف تصویر شاخص
                </button>
              )}
            </div>
            <Link to={base} className="mt-4 flex items-center gap-1 text-xs font-bold text-accent hover:underline">
              بازگشت به فهرست مطالب <ArrowLeft className="size-3.5" />
            </Link>
          </PanelCard>
        </div>
      </div>

      <div className="mt-6">
        <WriterNotesPanel notes={form.writerNotes} onNotes={(writerNotes) => set({ writerNotes })}
          suggestions={form.linkSuggestions} onSuggestions={(linkSuggestions) => set({ linkSuggestions })} />
      </div>
    </AppShell>
  );
}
