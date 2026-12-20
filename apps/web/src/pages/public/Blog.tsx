import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, CalendarDays, ChevronDown, ChevronLeft, CircleHelp, Clock3, ClipboardCheck, Eye, Flame,
  LayoutGrid, Lightbulb, Link2, Mail, Megaphone, MessageSquare, Search, Send, ShieldCheck, Star,
  Tag, User,
} from 'lucide-react';
import clsx from 'clsx';
import { PublicLayout } from '../../components/public-layout';
import { CategoryArt } from '../../components/visual';
import { Button, EmptyState, ErrorState, Input, Loading, Pagination, Textarea, useToast } from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useBrand } from '../../lib/brand';
import { faDate, faNum, relative } from '../../lib/format';
import { useSeo } from '../../lib/seo';
import { sanitizeHtml } from '../../lib/sanitize';

interface BlogCategory {
  id: string; slug: string; title: string; description: string | null;
  icon: string | null; color: string | null; postsCount?: number;
}

interface PostSource { title: string; url: string }
interface PostFaqItem { q: string; a: string }
interface PostCta { serviceSlug: string; title: string; body: string; buttonText: string }

interface BlogPost {
  id: string; slug: string; title: string; subtitle: string | null; excerpt: string;
  content?: string;
  categoryId: string | null; categoryTitle: string | null; categorySlug: string | null;
  categoryIcon: string | null; categoryColor: string | null;
  tags: string[]; coverUrl: string | null; coverAlt: string | null;
  authorName: string | null; status: string; statusLabel?: string; publishedAt: string | null;
  seoTitle: string | null; seoDescription: string | null; canonicalUrl: string | null; noindex: boolean;
  allowComments: boolean; featured: boolean; readingMinutes: number; viewsCount: number;
  commentsCount: number; createdAt: string; updatedAt: string;
  // content model (094) — public structured sections
  sources?: PostSource[]; reviewDate?: string | null; faq?: PostFaqItem[]; tips?: string[];
  cta?: PostCta | null;
}

interface BlogComment {
  id: string; parentId: string | null; authorName: string; body: string; createdAt: string;
  isStaff: boolean; replies?: BlogComment[];
}

const PAGE_SIZE = 9;

function PostCover({ post, className, glyphClassName }: { post: BlogPost; className?: string; glyphClassName?: string }) {
  if (post.coverUrl) {
    return <img src={post.coverUrl} alt={post.coverAlt ?? post.title} loading="lazy" className={clsx('object-cover', className)} />;
  }
  return (
    <span className={clsx('grid place-items-center bg-gradient-to-b from-brand-50 to-brand-100/60', className)}>
      <CategoryArt name={post.categoryIcon} color={post.categoryColor} className="size-20" glyphClassName={glyphClassName ?? 'size-11'} />
    </span>
  );
}

function PostMeta({ post, showViews }: { post: BlogPost; showViews?: boolean }) {
  return (
    <span className="flex items-center gap-2.5 text-[11px] text-navy-400">
      {showViews && <span className="flex items-center gap-1"><Eye className="size-3.5" /> {faNum(post.viewsCount)}</span>}
      <span className="flex items-center gap-1"><Clock3 className="size-3.5" /> {faNum(post.readingMinutes)} دقیقه</span>
      <span className="flex items-center gap-1"><CalendarDays className="size-3.5" /> {faDate(post.publishedAt ?? post.createdAt)}</span>
    </span>
  );
}

function PostCard({ post }: { post: BlogPost }) {
  return (
    <article className="lift group flex flex-col overflow-hidden rounded-[1.4rem] bg-surface shadow-soft ring-1 ring-navy-900/5">
      <Link to={`/blog/${encodeURIComponent(post.slug)}`} className="relative block">
        <PostCover post={post} className="h-44 w-full transition duration-500 group-hover:scale-[1.03]" />
        {post.categoryTitle && (
          <span className="absolute right-3 top-3 rounded-full bg-[#071a2e]/85 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur">
            {post.categoryTitle}
          </span>
        )}
        {post.status && post.status !== 'published' && (
          <span className="absolute left-3 top-3 rounded-full bg-amber-400/95 px-2.5 py-1 text-[11px] font-black text-amber-950 backdrop-blur">
            {post.statusLabel || 'پیش‌نویس'}
          </span>
        )}
      </Link>
      <div className="flex flex-1 flex-col p-4">
        <Link to={`/blog/${encodeURIComponent(post.slug)}`}>
          <h3 className="line-clamp-2 min-h-12 text-[15px] font-black leading-7 text-navy-900 transition group-hover:text-brand-700">{post.title}</h3>
        </Link>
        <p className="mt-1.5 line-clamp-2 text-xs leading-6 text-navy-500">{post.excerpt}</p>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
          <Link to={`/blog/${encodeURIComponent(post.slug)}`}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-700 transition group-hover:text-brand-800">
            مطالعه مقاله <ArrowLeft className="size-3.5" />
          </Link>
          <PostMeta post={post} />
        </div>
      </div>
    </article>
  );
}

/** Large «مقاله ویژه» card — the anchor of the blog home (reference layout). */
function FeaturedCard({ post }: { post: BlogPost }) {
  return (
    <article className="lift group overflow-hidden rounded-[1.4rem] bg-surface shadow-soft ring-1 ring-navy-900/5">
      <div className="grid md:grid-cols-2">
        <div className="order-first md:order-none relative min-h-52">
          <PostCover post={post} className="h-full min-h-52 w-full transition duration-500 group-hover:scale-[1.02]" />
          <span className="absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-full bg-brand-600 px-3 py-1.5 text-[11px] font-black text-white shadow-lg shadow-brand-900/25">
            <Star className="size-3.5 fill-current" /> مقاله ویژه
          </span>
        </div>
        <div className="flex flex-col p-5 sm:p-6">
          {post.categoryTitle && (
            <Link to={`/blog/category/${encodeURIComponent(post.categorySlug ?? '')}`}
              className="mb-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1.5 text-[11px] font-black text-brand-800 ring-1 ring-brand-100">
              <LayoutGrid className="size-3.5" /> {post.categoryTitle}
            </Link>
          )}
          <Link to={`/blog/${encodeURIComponent(post.slug)}`}>
            <h2 className="text-xl font-black leading-9 text-navy-900 transition group-hover:text-brand-700 sm:text-2xl">
              {post.title}
            </h2>
          </Link>
          <p className="mt-2.5 line-clamp-3 text-sm leading-7 text-navy-600">{post.excerpt}</p>
          <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-5">
            <PostMeta post={post} showViews />
            <Link to={`/blog/${encodeURIComponent(post.slug)}`}
              className="btn-gradient btn-md shrink-0">
              مطالعه مقاله <ArrowLeft className="size-4" />
            </Link>
          </div>
        </div>
      </div>
    </article>
  );
}

function NewsletterCard() {
  const { notify } = useToast();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.post<{ data: { already: boolean } }>('/api/public/blog/subscribe', { email });
      notify(res.data.already ? 'این ایمیل قبلاً در خبرنامه عضو شده است.' : 'عضویت شما در خبرنامه ثبت شد؛ تازه‌ترین مطالب را دریافت می‌کنید.', 'success');
      setEmail('');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ثبت عضویت ناموفق بود.', 'error');
    } finally { setBusy(false); }
  };
  return (
    <section className="overflow-hidden rounded-[1.4rem] bg-gradient-to-b from-brand-700 to-brand-500 p-5 text-white shadow-soft">
      <span className="grid size-12 place-items-center rounded-2xl bg-white/15"><Mail className="size-6" /></span>
      <h3 className="mt-3 text-lg font-black">عضویت در خبرنامه</h3>
      <p className="mt-1.5 text-xs leading-6 text-white/80">برای دریافت جدیدترین مطالب و آموزش‌ها، ایمیل خود را وارد کنید.</p>
      <form onSubmit={submit} className="mt-4 space-y-2">
        <Input type="email" required dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)}
          placeholder="ایمیل شما…" className="border-white/25 bg-white/95 text-left text-[#0c1d37] placeholder:text-[#64748b]" aria-label="ایمیل خبرنامه" />
        <Button type="submit" loading={busy} className="w-full border border-white/30 bg-white font-bold text-[#0a4eae] hover:bg-white/90">
          <Send className="size-4" /> عضویت
        </Button>
      </form>
    </section>
  );
}

/** «دستهبندی مقالات» panel with live counts (sidebar of the blog home). */
function CategoriesPanel({ categories, active, totalAll, onPick }: {
  categories: BlogCategory[]; active: string; totalAll: number; onPick: (slug: string) => void;
}) {
  if (categories.length === 0) return null;
  return (
    <section className="rounded-[1.4rem] bg-surface p-5 shadow-soft ring-1 ring-navy-900/5">
      <h3 className="mb-4 flex items-center gap-2 font-black text-navy-900">
        <LayoutGrid className="size-5 text-brand-600" /> دستهبندی مقالات
      </h3>
      <ul className="space-y-1.5">
        <li>
          <button type="button" onClick={() => onPick('')}
            className={clsx('flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-start text-[13px] font-bold transition',
              !active ? 'bg-brand-50 text-brand-800 ring-1 ring-brand-100' : 'text-navy-600 hover:bg-surface-3')}>
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-3 text-navy-400">
              <LayoutGrid className="size-4" />
            </span>
            همه مقالات
            <span className="ms-auto rounded-full bg-surface-3 px-2 py-0.5 text-[11px] font-black text-navy-500">{faNum(totalAll)}</span>
          </button>
        </li>
        {categories.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onPick(c.slug)}
              className={clsx('flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-start text-[13px] font-bold transition',
                active === c.slug ? 'bg-brand-50 text-brand-800 ring-1 ring-brand-100' : 'text-navy-600 hover:bg-surface-3')}>
              <CategoryArt name={c.icon} color={c.color} className="size-9 shrink-0" glyphClassName="size-4" />
              <span className="min-w-0 truncate">{c.title}</span>
              <span className="ms-auto rounded-full bg-surface-3 px-2 py-0.5 text-[11px] font-black text-navy-500">
                {faNum(c.postsCount ?? 0)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Full-width support CTA banner under the article grid. */
function SupportBanner() {
  return (
    <section className="mt-8 overflow-hidden rounded-[1.4rem] bg-gradient-to-l from-brand-50 via-surface-2 to-brand-100/70 ring-1 ring-brand-100">
      <div className="flex flex-col items-center gap-5 p-6 sm:flex-row sm:justify-between sm:p-7">
        <div className="flex items-center gap-4 text-center sm:text-start">
          <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-brand-600 text-white shadow-lg shadow-brand-600/30">
            <Megaphone className="size-7" />
          </span>
          <div>
            <h2 className="text-lg font-black text-navy-900">سوالی درباره خدمات دارید؟</h2>
            <p className="mt-1 text-sm leading-6 text-navy-600">از دستیار هوشمند ما بپرسید و پاسخ خود را سریع‌تر دریافت کنید.</p>
          </div>
        </div>
        <Link to="/assistant"
          className="inline-flex shrink-0 items-center gap-2 rounded-full bg-surface px-5 py-3 text-sm font-black text-brand-700 shadow-soft ring-1 ring-brand-200 transition hover:bg-white dark:hover:bg-surface-2">
          مشاوره با دستیار هوشمند <ArrowLeft className="size-4" />
        </Link>
      </div>
    </section>
  );
}

export function BlogHome() {
  const brand = useBrand();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const { categorySlug } = useParams();
  const navigateCategory = useNavigate();
  const navigate = useNavigate();
  const category = categorySlug ?? params.get('category') ?? '';
  const tag = params.get('tag') ?? '';
  const query = params.get('q') ?? '';
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1);
  // ?preview=1 → authenticated studio preview: drafts are listed too (blog.view).
  const isPreview = params.get('preview') === '1';
  const [searchInput, setSearchInput] = useState(query);
  const [categories, setCategories] = useState<BlogCategory[]>([]);
  const [posts, setPosts] = useState<BlogPost[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');

  const activeCategory = categories.find((c) => c.slug === category);
  const baseOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const hasFilter = Boolean(query || tag);
  const listCanonical = hasFilter ? '/blog' : (category ? `/blog/category/${encodeURIComponent(category)}` : '/blog');
  const listCanonicalAbs = baseOrigin ? new URL(listCanonical, baseOrigin).toString() : listCanonical;
  const blogTitle = activeCategory
    ? `${activeCategory.title} | بلاگ ${brand.name}`
    : (tag ? `مطالب با برچسب ${tag} | بلاگ ${brand.name}` : `بلاگ ${brand.name} | آموزش، راهنما و اخبار خدمات`);
  const blogDescription = activeCategory
    ? `مطالب و آموزش‌های دسته ${activeCategory.title} در بلاگ ${brand.name}.`
    : (tag
      ? `مطالب مرتبط با ${tag} در بلاگ ${brand.name}.`
      : `تازه‌ترین آموزش‌ها، راهنمای خدمات و اخبار ${brand.name} را در بلاگ بخوانید.`);
  useSeo({
    title: blogTitle,
    description: blogDescription,
    canonical: listCanonical,
    type: 'website',
    noindex: hasFilter || isPreview,
    ogTitle: blogTitle,
    ogDescription: blogDescription,
    siteName: brand.name,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          '@id': `${listCanonicalAbs}#webpage`,
          url: listCanonicalAbs,
          name: blogTitle,
          description: blogDescription,
          inLanguage: 'fa-IR',
          isPartOf: baseOrigin ? { '@type': 'WebSite', name: brand.name, url: baseOrigin } : undefined,
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'خانه', item: baseOrigin ? `${baseOrigin}/` : '/' },
            { '@type': 'ListItem', position: 2, name: 'بلاگ', item: baseOrigin ? `${baseOrigin}/blog` : '/blog' },
            ...(activeCategory ? [{ '@type': 'ListItem', position: 3, name: activeCategory.title, item: listCanonicalAbs }] : []),
          ],
        },
      ],
    },
  });

  useEffect(() => {
    const url = isPreview ? '/api/blog/categories' : '/api/public/blog/categories';
    api.get<{ data: BlogCategory[] }>(url).then((r) => setCategories(r.data)).catch(() => undefined);
  }, [isPreview]);

  useEffect(() => {
    let active = true;
    setError('');
    if (isPreview) {
      // Admin list (all statuses) filtered client-side; preview is a small set.
      api.list<BlogPost>('/api/blog/posts', { page: 1, pageSize: 100 })
        .then((res) => {
          if (!active) return;
          let items = res.data;
          if (category) items = items.filter((p) => p.categorySlug === category);
          if (tag) items = items.filter((p) => (p.tags || []).includes(tag));
          if (query) {
            const needle = query.trim();
            items = items.filter((p) => `${p.title} ${p.subtitle ?? ''} ${p.excerpt}`.includes(needle));
          }
          const start = (page - 1) * PAGE_SIZE;
          setPosts(items.slice(start, start + PAGE_SIZE));
          setTotal(items.length);
        })
        .catch((err) => {
          if (!active) return;
          if (err instanceof ApiFailure && err.status === 401) {
            // Drafts need a staff session — take the visitor to the staff door
            // and bring them back to this exact preview URL after login.
            const here = window.location.pathname + window.location.search;
            navigate(`/login-admin?next=${encodeURIComponent(here)}`, { replace: true });
            return;
          }
          setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت مطالب');
        });
      return () => { active = false; };
    }
    api.list<BlogPost>('/api/public/blog/posts', {
      category: category || undefined, tag: tag || undefined, q: query || undefined, page, pageSize: PAGE_SIZE,
    }).then((res) => { if (active) { setPosts(res.data); setTotal(res.total); } })
      .catch((err) => { if (active) setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت مطالب'); });
    return () => { active = false; };
  }, [isPreview, category, tag, query, page]);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    if (key === 'category') {
      next.delete('category');
      navigateCategory({ pathname: value ? `/blog/category/${encodeURIComponent(value)}` : '/blog', search: next.toString() }, { replace: true });
    } else {
      setParams(next, { replace: true });
    }
  };

  // Featured = the flagged post (or simply the newest) on an unfiltered first page.
  const featured = useMemo(() => {
    if (!posts?.length || page !== 1 || query || tag) return null;
    return posts.find((p) => p.featured) ?? posts[0];
  }, [posts, page, query, tag]);
  const latest = useMemo(
    () => (featured ? (posts ?? []).filter((p) => p.id !== featured.id) : (posts ?? [])),
    [posts, featured],
  );
  const totalAll = categories.reduce((sum, c) => sum + (c.postsCount ?? 0), 0) || total;

  return (
    <PublicLayout>
      <main className="mx-auto w-full max-w-7xl px-4 pb-24 sm:px-6 lg:pb-16">
        {/* hero with search */}
        <section className="relative isolate mt-4 overflow-hidden rounded-[1.8rem] shadow-soft ring-1 ring-navy-900/5">
          <img src="/images/blog-hero.jpg" alt="" className="absolute inset-0 -z-20 h-full w-full object-cover object-left" />
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-l from-white/90 via-white/60 to-white/20 dark:from-[#060c17]/92 dark:via-[#060c17]/72 dark:to-[#060c17]/35" />
          <div className="relative mx-auto max-w-3xl px-5 py-10 text-center sm:py-14">
            <span className="chip-soft">بلاگ و آموزش</span>
            <h1 className="mt-3 text-3xl font-black leading-snug tracking-tight text-navy-900 sm:text-4xl">بلاگ {brand.name}</h1>
            <p className="mt-2 text-base font-bold text-navy-700">دانش، تجربه و نکات کاربردی برای موفقیت بیشتر</p>
            <p className="mx-auto mt-2 max-w-xl text-sm leading-7 text-navy-600">
              راهنمای قدم‌به‌قدم خدمات دولتی، اخبار و آموزش‌های کاربردی را اینجا بخوانید.
            </p>
            <form
              className="mx-auto mt-6 flex max-w-xl items-center gap-2 rounded-full border border-line bg-surface/95 py-1.5 pe-1.5 ps-5 shadow-soft backdrop-blur"
              onSubmit={(e) => { e.preventDefault(); setParam('q', searchInput.trim()); }}
              role="search"
            >
              <Search className="size-4 shrink-0 text-navy-400" />
              <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)}
                placeholder="جستجوی مقاله در بلاگ…" aria-label="جستجو در مقالات"
                className="min-w-0 flex-1 bg-transparent py-2 text-sm text-navy-900 outline-none placeholder:text-navy-400" />
              <button type="submit" aria-label="جستجو"
                className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-600 text-white transition hover:bg-brand-700">
                <Search className="size-4" />
              </button>
            </form>
          </div>
        </section>

        {(tag || query || activeCategory) && (
          <p className="mt-4 flex flex-wrap items-center gap-2 text-xs text-navy-500">
            نتیجه برای:
            {activeCategory && <span className="rounded-full bg-brand-50 px-2.5 py-1 font-bold text-brand-800">دستهٔ {activeCategory.title}</span>}
            {tag && <span className="flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 font-bold text-brand-800"><Tag className="size-3" /> {tag}</span>}
            {query && <span className="rounded-full bg-brand-50 px-2.5 py-1 font-bold text-brand-800">«{query}»</span>}
            <button type="button" className="font-bold text-brand-700 hover:underline"
              onClick={() => { setParams(new URLSearchParams(), { replace: true }); setSearchInput(''); }}>
              پاک کردن فیلترها
            </button>
          </p>
        )}

        {!isPreview && user && user.kind !== 'customer' && (
          <div className="mt-4 flex justify-end">
            <Link
              to={`${typeof window !== 'undefined' ? window.location.pathname : '/blog'}?${
                (() => { const p = new URLSearchParams(params); p.set('preview', '1'); return p.toString(); })()
              }`}
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/70 bg-amber-50 px-3.5 py-1.5 text-xs font-black text-amber-800 transition hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
              <Star className="size-3.5" /> پیش‌نمایش پیش‌نویس‌ها
            </Link>
          </div>
        )}

        <div id="articles" className="mt-7 grid scroll-mt-28 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            {isPreview && !error && (
              <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-300/70 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                <strong>پیش‌نمایش پیش‌نویس‌ها</strong>
                <span>این فهرست شامل مقالات منتشرنشده است؛ فقط دارندگان مجوز blog.view آن را می‌بینند.</span>
              </div>
            )}
            {error && <ErrorState message={error} />}
            {!posts && !error && <Loading rows={4} />}
            {posts?.length === 0 && (
              <EmptyState title={isPreview ? 'پیش‌نویسی برای نمایش نیست' : 'هنوز مقاله‌ای اینجا نیست'}
                description={query || category || tag ? 'برای این فیلتر مطلبی پیدا نشد؛ فیلترها را تغییر دهید.' : isPreview ? 'پیش‌نویسی در این دسته ثبت نشده است.' : 'به‌زودی نخستین مطالب بلاگ منتشر می‌شود.'} />
            )}
            {featured && <FeaturedCard post={featured} />}

            {latest.length > 0 && (
              <section>
                <div className="mb-4 flex items-center justify-between gap-3">
                  <h2 className="flex items-center gap-2 text-lg font-black text-navy-900 sm:text-xl">
                    <Flame className="size-5 text-rose-500" /> جدیدترین مقالات
                  </h2>
                  <button type="button" onClick={() => { setParams(new URLSearchParams(), { replace: true }); setSearchInput(''); }}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-700 hover:underline">
                    مشاهده همه مقالات <ArrowLeft className="size-3.5" />
                  </button>
                </div>
                <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                  {latest.map((post) => <PostCard key={post.id} post={post} />)}
                </div>
              </section>
            )}

            {total > PAGE_SIZE && (
              <div className="mt-7 flex justify-end">
                <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={(p) => setParam('page', String(p))} />
              </div>
            )}
          </div>

          <aside className="space-y-5">
            <CategoriesPanel categories={categories} active={category} totalAll={totalAll}
              onPick={(slug) => setParam('category', slug)} />
            <NewsletterCard />
          </aside>
        </div>

        <SupportBanner />
      </main>
    </PublicLayout>
  );
}

/* ------------------------------------------------------------- post page */

function CommentNode({ comment, onReply, depth = 0 }: { comment: BlogComment; onReply: (c: BlogComment) => void; depth?: number }) {
  return (
    <li className={clsx(depth > 0 && 'me-6 border-r-2 border-brand-100 pe-4')}>
      <div className="rounded-2xl bg-surface-3/70 px-4 py-3 ring-1 ring-navy-900/5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="grid size-8 place-items-center rounded-full bg-brand-50 text-xs font-black text-brand-700">
            {comment.authorName.trim().charAt(0) || '؟'}
          </span>
          <span className="text-[13px] font-bold text-navy-900">{comment.authorName}</span>
          {comment.isStaff && <span className="rounded-full bg-brand-700 px-2 py-0.5 text-[10px] font-bold text-white">تیم پیشخوان</span>}
          <span className="text-[11px] text-navy-400">{relative(comment.createdAt)}</span>
          <button type="button" onClick={() => onReply(comment)} className="ms-auto text-[11px] font-bold text-brand-700 hover:underline">پاسخ</button>
        </div>
        <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-navy-700">{comment.body}</p>
      </div>
      {comment.replies && comment.replies.length > 0 && (
        <ul className="mt-2 space-y-2">
          {comment.replies.map((reply) => <CommentNode key={reply.id} comment={reply} onReply={onReply} depth={depth + 1} />)}
        </ul>
      )}
    </li>
  );
}

/* ------------------------------------------------------- table of contents */

interface TocItem { id: string; text: string; level: number }

/** Scans the rendered article for h2/h3, assigns anchor ids and tracks the active heading. */
function useToc(contentHtml: string): { items: TocItem[]; active: string } {
  const [items, setItems] = useState<TocItem[]>([]);
  const [active, setActive] = useState('');
  useEffect(() => {
    const root = document.getElementById('article-body');
    if (!root) { setItems([]); setActive(''); return undefined; }
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h2, h3'));
    const built: TocItem[] = [];
    const seen = new Set<string>();
    headings.forEach((h, i) => {
      const text = (h.textContent ?? '').trim();
      if (!text) return;
      let anchorId = `sec-${i}`;
      while (seen.has(anchorId)) anchorId = `${anchorId}-x`;
      seen.add(anchorId);
      h.id = anchorId;
      built.push({ id: anchorId, text, level: h.tagName === 'H3' ? 3 : 2 });
    });
    setItems(built);
    setActive(built[0]?.id ?? '');
    // Highlight-on-scroll is progressive enhancement (jsdom/old engines lack it).
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) setActive(entry.target.id);
    }, { rootMargin: '-90px 0px -65% 0px', threshold: 0 });
    headings.forEach((h) => observer.observe(h));
    return () => observer.disconnect();
  }, [contentHtml]);
  return { items, active };
}

function TocList({ items, active }: { items: TocItem[]; active: string }) {
  return (
    <ol className="space-y-1">
      {items.map((item, i) => (
        <li key={item.id}>
          <a href={`#${item.id}`}
            className={clsx('flex items-start gap-2.5 rounded-xl px-2 py-1.5 text-[13px] leading-6 transition',
              item.level === 3 && 'ps-6',
              active === item.id ? 'bg-brand-50 font-black text-brand-800' : 'font-bold text-navy-600 hover:bg-surface-3 hover:text-navy-900')}>
            <span className={clsx('mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-black',
              active === item.id ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-700')}>
              {faNum(i + 1)}
            </span>
            <span className="min-w-0">{item.text}</span>
          </a>
        </li>
      ))}
    </ol>
  );
}

function TableOfContents({ items, active }: { items: TocItem[]; active: string }) {
  if (items.length < 2) return null;
  return (
    <>
      {/* desktop: sticky sidebar */}
      <nav aria-label="فهرست مطالب" className="sticky top-6 hidden rounded-[1.4rem] bg-surface p-5 shadow-soft ring-1 ring-navy-900/5 lg:block">
        <h3 className="mb-4 flex items-center gap-2 font-black text-navy-900">
          <LayoutGrid className="size-5 text-brand-600" /> فهرست مطالب
        </h3>
        <TocList items={items} active={active} />
      </nav>
      {/* mobile: collapsible */}
      <details className="group rounded-[1.4rem] bg-surface p-4 shadow-soft ring-1 ring-navy-900/5 lg:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-black text-navy-900">
          <span className="flex items-center gap-2"><LayoutGrid className="size-5 text-brand-600" /> فهرست مطالب</span>
          <ChevronDown className="size-4 text-navy-400 transition group-open:rotate-180" />
        </summary>
        <div className="mt-3">
          <TocList items={items} active={active} />
        </div>
      </details>
    </>
  );
}

/* ------------------------------------------- structured article sections */

function ServiceCtaBox({ cta }: { cta: PostCta }) {
  return (
    <section className="flex flex-col gap-4 rounded-[1.4rem] bg-gradient-to-l from-brand-50 via-surface-2 to-brand-100/70 p-6 ring-1 ring-brand-100 sm:flex-row sm:items-center">
      <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-brand-600 text-white shadow-lg shadow-brand-600/25">
        <ClipboardCheck className="size-7" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-black leading-7 text-navy-900 sm:text-lg">{cta.title}</h2>
        {cta.body && <p className="mt-1 text-sm leading-6 text-navy-600">{cta.body}</p>}
      </div>
      <Link to={`/services/${encodeURIComponent(cta.serviceSlug)}`}
        className="inline-flex shrink-0 items-center gap-2 rounded-full bg-surface px-5 py-3 text-sm font-black text-brand-700 shadow-soft ring-1 ring-brand-200 transition hover:bg-white dark:hover:bg-surface-2">
        {cta.buttonText || 'مشاهده خدمت'} <ArrowLeft className="size-4" />
      </Link>
    </section>
  );
}

function FaqSection({ faq }: { faq: PostFaqItem[] }) {
  if (faq.length === 0) return null;
  return (
    <section className="rounded-[1.4rem] bg-surface p-5 shadow-soft ring-1 ring-navy-900/5">
      <h2 className="flex items-center gap-2 text-lg font-black text-navy-900">
        <CircleHelp className="size-5 text-brand-600" /> سؤالات متداول
      </h2>
      <div className="mt-3 divide-y divide-line">
        {faq.map((item, i) => (
          <details key={i} className="group py-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-bold text-navy-800">
              {item.q}
              <ChevronDown className="size-4 shrink-0 text-navy-400 transition group-open:rotate-180" />
            </summary>
            <p className="mt-2.5 whitespace-pre-wrap text-sm leading-7 text-navy-600">{item.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function TipsBox({ tips }: { tips: string[] }) {
  if (tips.length === 0) return null;
  return (
    <aside className="rounded-[1.4rem] bg-gradient-to-b from-amber-50 to-orange-50 p-5 ring-1 ring-amber-200/70">
      <h2 className="flex items-center gap-2 font-black text-amber-900">
        <Lightbulb className="size-5 text-amber-500" /> نکات مهم
      </h2>
      <ul className="mt-3 space-y-2.5">
        {tips.map((tip, i) => (
          <li key={i} className="flex items-start gap-2 text-sm leading-7 text-amber-950/85">
            <span className="mt-1.5 grid size-4 shrink-0 place-items-center rounded-full bg-amber-400 text-[9px] font-black text-amber-950">✓</span>
            {tip}
          </li>
        ))}
      </ul>
    </aside>
  );
}

function SourcesCard({ sources, reviewDate }: { sources: PostSource[]; reviewDate?: string | null }) {
  if (sources.length === 0 && !reviewDate) return null;
  return (
    <section className="rounded-[1.4rem] bg-surface-3 p-5 ring-1 ring-line">
      <h2 className="flex items-center gap-2 font-black text-navy-900">
        <ShieldCheck className="size-5 text-emerald-600" /> منابع و مراجع
      </h2>
      {sources.length > 0 && (
        <ol className="mt-3 space-y-2">
          {sources.map((source, i) => (
            <li key={i} className="flex gap-2 text-sm leading-7">
              <span className="shrink-0 font-black text-navy-400">{faNum(i + 1)}.</span>
              <a href={source.url} target="_blank" rel="noopener noreferrer"
                className="break-all font-bold text-brand-700 underline-offset-4 hover:underline">
                {source.title}
              </a>
            </li>
          ))}
        </ol>
      )}
      {reviewDate && (
        <p className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-xs font-bold text-navy-500">
          <CalendarDays className="size-4 text-emerald-600" />
          تاریخ راستی‌آزمایی مطالب: {faDate(reviewDate)}
        </p>
      )}
    </section>
  );
}

function RelatedRow({ related }: { related: BlogPost[] }) {
  if (related.length === 0) return null;
  return (
    <section>
      <h2 className="flex items-center gap-2 text-lg font-black text-navy-900 sm:text-xl">
        <Flame className="size-5 text-rose-500" /> مقالات مرتبط
      </h2>
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        {related.map((p) => (
          <Link key={p.id} to={`/blog/${encodeURIComponent(p.slug)}`}
            className="group flex gap-3 rounded-2xl bg-surface p-3 shadow-soft ring-1 ring-navy-900/5 transition hover:ring-brand-200">
            <div className="min-w-0 flex-1">
              <h3 className="line-clamp-2 text-[13px] font-black leading-6 text-navy-900 transition group-hover:text-brand-700">{p.title}</h3>
              <span className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-black text-brand-700">
                مطالعه مقاله <ArrowLeft className="size-3" />
              </span>
            </div>
            <PostCover post={p} className="h-16 w-20 shrink-0 rounded-xl" glyphClassName="size-5" />
          </Link>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------- post page */

export function BlogPostPage() {
  const { slug = '' } = useParams();
  const brand = useBrand();
  const { user } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState<{ post: BlogPost; related: BlogPost[]; comments: BlogComment[] } | null>(null);
  const [error, setError] = useState('');
  const [popular, setPopular] = useState<BlogPost[]>([]);
  const [form, setForm] = useState({ name: '', email: '', body: '' });
  const [replyTo, setReplyTo] = useState<BlogComment | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const load = () => {
    setError('');
    // ?preview=1 → authenticated studio preview of a draft/archived post
    // (same payload shape as the public endpoint, rendered identically).
    const isPreview = typeof window !== 'undefined'
      && new URLSearchParams(window.location.search).get('preview') === '1';
    const req = isPreview
      ? api.get<{ data: any }>(`/api/blog/posts/${encodeURIComponent(slug)}/preview`)
      : api.get<{ data: any }>(`/api/public/blog/posts/${encodeURIComponent(slug)}`);
    req
      .then((r) => setData(r.data))
      .catch((err) => {
        if (err instanceof ApiFailure && err.status === 401
            && new URLSearchParams(window.location.search).get('preview') === '1') {
          const here = window.location.pathname + window.location.search;
          navigate(`/login-admin?next=${encodeURIComponent(here)}`, { replace: true });
          return;
        }
        setError(err instanceof ApiFailure ? err.message : 'خطا در دریافت مطلب');
      });
  };
  useEffect(load, [slug]);
  useEffect(() => {
    api.get<{ data: BlogPost[] }>('/api/public/blog/popular?limit=5').then((r) => setPopular(r.data)).catch(() => undefined);
  }, []);

  const post = data?.post;
  const safeContent = useMemo(() => sanitizeHtml(post?.content ?? ''), [post?.content]);
  const { items: tocItems, active: tocActive } = useToc(safeContent);
  const blogBase = typeof window !== 'undefined' ? window.location.origin : '';
  const postCanonical = post?.canonicalUrl || (post ? `/blog/${encodeURIComponent(post.slug)}` : undefined);
  const postCanonicalAbs = postCanonical && blogBase ? ( /^https?:\/\//i.test(postCanonical) ? postCanonical : new URL(postCanonical, blogBase).toString() ) : postCanonical;
  const postImageAbs = post?.coverUrl ? (/^https?:\/\//i.test(post.coverUrl) ? post.coverUrl : (blogBase ? new URL(post.coverUrl, blogBase).toString() : post.coverUrl)) : undefined;
  const postTitle = post ? (post.seoTitle || `${post.title} | بلاگ ${brand.name}`) : '';
  const postDesc = post ? (post.seoDescription || post.subtitle || post.excerpt || '') : '';
  const updatedDifferent = Boolean(
    post?.publishedAt && post?.updatedAt && post.updatedAt.slice(0, 10) !== post.publishedAt.slice(0, 10),
  );
  useSeo(post ? {
    title: postTitle,
    description: postDesc,
    keywords: (post.tags || []).filter(Boolean).join(', ') || undefined,
    canonical: postCanonical,
    image: postImageAbs,
    type: 'article',
    noindex: post.noindex,
    ogTitle: postTitle,
    ogDescription: postDesc,
    siteName: brand.name,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Article',
          headline: post.title,
          description: postDesc || undefined,
          image: postImageAbs ? [postImageAbs] : undefined,
          datePublished: post.publishedAt ?? post.createdAt,
          dateModified: post.updatedAt,
          author: { '@type': 'Person', name: post.authorName ?? brand.name },
          publisher: { '@type': 'Organization', name: brand.name, url: blogBase || undefined },
          mainEntityOfPage: postCanonicalAbs || (typeof window !== 'undefined' ? window.location.href.split('#')[0] : undefined),
          inLanguage: 'fa-IR',
          keywords: (post.tags || []).filter(Boolean).length ? (post.tags || []).filter(Boolean).join(', ') : undefined,
          articleSection: post.categoryTitle || undefined,
        },
        // Real Q&A only — emitted when the article genuinely carries FAQ items.
        ...(post.faq && post.faq.length > 0 ? [{
          '@type': 'FAQPage',
          mainEntity: post.faq.map((f) => ({
            '@type': 'Question',
            name: f.q,
            acceptedAnswer: { '@type': 'Answer', text: f.a },
          })),
        }] : []),
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'خانه', item: blogBase ? `${blogBase}/` : '/' },
            { '@type': 'ListItem', position: 2, name: 'بلاگ', item: blogBase ? `${blogBase}/blog` : '/blog' },
            ...(post.categoryTitle ? [{ '@type': 'ListItem', position: 3, name: post.categoryTitle, item: blogBase ? `${blogBase}/blog/category/${encodeURIComponent(post.categorySlug ?? '')}` : `/blog/category/${encodeURIComponent(post.categorySlug ?? '')}` }] : []),
            { '@type': 'ListItem', position: post.categoryTitle ? 4 : 3, name: post.title, item: postCanonicalAbs || `/blog/${encodeURIComponent(post.slug)}` },
          ],
        },
      ],
    },
  } : null);

  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      notify('پیوند مطلب کپی شد.', 'success');
    } catch {
      notify('کپی پیوند ممکن نشد.', 'error');
    }
  };

  const submitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`/api/public/blog/posts/${encodeURIComponent(slug)}/comments`, {
        name: user ? undefined : form.name || undefined,
        email: form.email || undefined,
        body: form.body,
        parentId: replyTo?.id,
      });
      setSent(true);
      setForm({ name: '', email: '', body: '' });
      setReplyTo(null);
      notify('نظر شما ثبت شد و پس از تأیید مدیر نمایش داده می‌شود.', 'success');
    } catch (err) {
      notify(err instanceof ApiFailure ? err.message : 'ثبت نظر ناموفق بود.', 'error');
    } finally { setBusy(false); }
  };

  const faq = post?.faq ?? [];
  const tips = post?.tips ?? [];
  const sources = post?.sources ?? [];
  const isPreview = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('preview') === '1';

  return (
    <PublicLayout>
      <main className="mx-auto w-full max-w-7xl px-4 pb-24 sm:px-6 lg:pb-16">
        {error && <div className="mt-8"><ErrorState message={error} onRetry={load} /></div>}
        {!post && !error && <div className="mt-8"><Loading rows={6} /></div>}
        {post && data && (
          <>
            {isPreview && (
              <div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-amber-300/70 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                <Eye className="size-4 shrink-0" />
                <strong>پیش‌نمایش پیش‌نویس</strong>
                <span>
                  این مطلب هنوز منتشر نشده است ({post.statusLabel})؛ فقط دارندگان مجوز blog.view آن را می‌بینند.
                </span>
              </div>
            )}
            {/* hero: breadcrumb + title + meta + cover */}
            <section className="mt-4 overflow-hidden rounded-[1.8rem] bg-gradient-to-l from-brand-50 via-surface to-surface ring-1 ring-navy-900/5 shadow-soft">
              <div className="p-5 sm:p-8">
                <nav aria-label="مسیر" className="flex flex-wrap items-center gap-1.5 text-xs text-navy-400">
                  <Link to="/" className="hover:text-navy-700">خانه</Link>
                  <ChevronLeft className="size-3.5" />
                  <Link to="/blog" className="hover:text-navy-700">بلاگ</Link>
                  {post.categorySlug && (
                    <>
                      <ChevronLeft className="size-3.5" />
                      <Link to={`/blog/category/${encodeURIComponent(post.categorySlug)}`} className="hover:text-navy-700">{post.categoryTitle}</Link>
                    </>
                  )}
                  <ChevronLeft className="size-3.5" />
                  <span className="max-w-64 truncate font-medium text-navy-600">{post.title}</span>
                </nav>

                <div className="mt-5 grid gap-6 md:grid-cols-[1.3fr_1fr] md:items-center">
                  <div className="min-w-0">
                    {post.categoryTitle && (
                      <Link to={`/blog/category/${encodeURIComponent(post.categorySlug ?? '')}`}
                        className="inline-flex rounded-full bg-brand-50 px-3 py-1 text-xs font-black text-brand-800 ring-1 ring-brand-100">
                        {post.categoryTitle}
                      </Link>
                    )}
                    <h1 className="mt-3 text-2xl font-black leading-snug tracking-tight text-navy-900 sm:text-3xl lg:text-4xl">{post.title}</h1>
                    {post.subtitle && <p className="mt-3 text-sm font-medium leading-8 text-navy-600 sm:text-base">{post.subtitle}</p>}

                    <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-bold text-navy-500">
                      <span className="flex items-center gap-1.5"><Clock3 className="size-4 text-brand-600" /> {faNum(post.readingMinutes)} دقیقه مطالعه</span>
                      <span className="flex items-center gap-1.5"><CalendarDays className="size-4 text-brand-600" /> منتشر شده: {faDate(post.publishedAt ?? post.createdAt)}</span>
                      {updatedDifferent && (
                        <span className="flex items-center gap-1.5"><ShieldCheck className="size-4 text-emerald-600" /> به‌روزرسانی: {faDate(post.updatedAt)}</span>
                      )}
                      <span className="flex items-center gap-1.5"><Eye className="size-4 text-brand-600" /> {faNum(post.viewsCount)} بازدید</span>
                      <span className="flex items-center gap-1.5"><User className="size-4 text-brand-600" /> {post.authorName ?? brand.name}</span>
                      <button type="button" onClick={() => void share()} className="flex items-center gap-1.5 font-black text-brand-700 hover:underline">
                        <Link2 className="size-4" /> اشتراک‌گذاری
                      </button>
                    </div>
                  </div>
                  {post.coverUrl && (
                    <img src={post.coverUrl} alt={post.coverAlt ?? post.title}
                      className="max-h-72 w-full rounded-[1.4rem] object-cover shadow-soft ring-1 ring-navy-900/5" />
                  )}
                </div>
              </div>
            </section>

            <div className="mt-8 grid gap-8 lg:grid-cols-3">
              <article className="min-w-0 space-y-8 lg:col-span-2">
                <div id="article-body" className="blog-content text-[15.5px] leading-9 text-navy-800" dangerouslySetInnerHTML={{ __html: safeContent }} />

                {post.tags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag className="size-4 text-navy-400" />
                    {post.tags.map((t) => (
                      <button key={t} type="button" onClick={() => navigate(`/blog?tag=${encodeURIComponent(t)}`)}
                        className="rounded-full bg-surface-3 px-3 py-1.5 text-xs font-bold text-navy-700 ring-1 ring-line transition hover:bg-brand-50 hover:text-brand-800">
                        {t}
                      </button>
                    ))}
                  </div>
                )}

                {post.cta && <ServiceCtaBox cta={post.cta} />}

                {(faq.length > 0 || tips.length > 0) && (
                  <div className="grid gap-5 md:grid-cols-3">
                    <div className="min-w-0 md:col-span-2"><FaqSection faq={faq} /></div>
                    <div className="min-w-0"><TipsBox tips={tips} /></div>
                  </div>
                )}

                <SourcesCard sources={sources} reviewDate={post.reviewDate} />

                <RelatedRow related={data.related} />

                {/* comments */}
                <section>
                  <h2 className="flex items-center gap-2 text-xl font-black text-navy-900">
                    <MessageSquare className="size-5 text-accent" /> دیدگاه‌ها
                    <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-black text-brand-700">{faNum(post.commentsCount)}</span>
                  </h2>

                  {post.allowComments ? (
                    <form onSubmit={submitComment} className="card card-pad mt-4">
                      <p className="font-bold text-navy-900">{replyTo ? `پاسخ به ${replyTo.authorName}` : 'نظر شما چیست؟'}</p>
                      {replyTo && (
                        <button type="button" onClick={() => setReplyTo(null)} className="mt-1 text-[11px] font-bold text-rose-700 hover:underline">
                          لغو پاسخ
                        </button>
                      )}
                      {!user && (
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="نام و نام خانوادگی *" aria-label="نام" />
                          <Input type="email" dir="ltr" className="text-left" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="ایمیل (اختیاری)" aria-label="ایمیل" />
                        </div>
                      )}
                      <Textarea required rows={4} className="mt-3" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })}
                        placeholder="دیدگاهتان را بنویسید…" aria-label="متن نظر" />
                      {sent && <p className="mt-2 text-xs font-bold text-emerald-700">نظرتان ثبت شد و پس از تأیید مدیر همین‌جا دیده می‌شود.</p>}
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-navy-400">
                          {user ? `با نام ${user.fullName} نظر می‌دهید.` : 'نظرات پس از تأیید مدیر منتشر می‌شوند.'}
                        </p>
                        <Button type="submit" loading={busy} className="btn-gradient"><Send className="size-4" /> ثبت دیدگاه</Button>
                      </div>
                    </form>
                  ) : (
                    <p className="card card-pad mt-4 text-sm text-navy-500">ثبت دیدگاه برای این مطلب بسته است.</p>
                  )}

                  {data.comments.length === 0 ? (
                    <p className="mt-5 text-sm text-navy-400">هنوز دیدگاهی برای این مطلب ثبت نشده است؛ اولین نفر باشید.</p>
                  ) : (
                    <ul className="mt-5 space-y-3">
                      {data.comments.map((c) => <CommentNode key={c.id} comment={c} onReply={(cm) => { setReplyTo(cm); window.scrollBy({ top: -400, behavior: 'smooth' }); }} />)}
                    </ul>
                  )}
                </section>
              </article>

              <aside className="space-y-5">
                <TableOfContents items={tocItems} active={tocActive} />

                <section className="rounded-[1.4rem] bg-surface p-5 shadow-soft ring-1 ring-navy-900/5">
                  <h3 className="mb-4 flex items-center gap-2 font-black text-navy-900"><Flame className="size-5 text-rose-500" /> محبوب‌ترین مطالب</h3>
                  <ol className="space-y-3">
                    {popular.filter((p) => p.id !== post.id).slice(0, 5).map((p, i) => (
                      <li key={p.id}>
                        <Link to={`/blog/${encodeURIComponent(p.slug)}`} className="group flex items-center gap-3">
                          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-black text-brand-700">{faNum(i + 1)}</span>
                          <PostCover post={p} className="h-11 w-16 shrink-0 rounded-xl" glyphClassName="size-5" />
                          <span className="line-clamp-2 text-[13px] font-bold leading-6 text-navy-800 transition group-hover:text-brand-700">{p.title}</span>
                        </Link>
                      </li>
                    ))}
                  </ol>
                </section>

                <NewsletterCard />
              </aside>
            </div>
          </>
        )}
      </main>
    </PublicLayout>
  );
}
