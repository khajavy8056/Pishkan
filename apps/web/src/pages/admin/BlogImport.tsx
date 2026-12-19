import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { api } from '../../lib/api';

type Post = { title: string; slug: string; content: string; excerpt?: string; categoryId?: string; coverAlt?: string; seoTitle?: string; seoDescription?: string; coverUrl?: string };
type Entry = { post: Post; cover?: File };
const imageTypes: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const limit = 20 * 1024 * 1024;

async function readPackage(file: File): Promise<Entry[]> {
  if (file.size > limit) throw new Error('حجم بسته نباید بیش از ۲۰ مگابایت باشد.');
  const seen = new Set<string>();
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (entry) => {
    if (seen.size >= 41 || seen.has(entry.name) || entry.compression !== 0 || entry.size !== entry.originalSize ||
        !/^(manifest\.json|covers\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp))$/.test(entry.name)) {
      throw new Error('ساختار ZIP معتبر نیست. از قالب نمونه و حالت بدون فشرده‌سازی استفاده کنید.');
    }
    seen.add(entry.name);
    return true;
  } });
  if (!Object.hasOwn(files, 'manifest.json')) throw new Error('فایل manifest.json در بسته نیست.');
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['manifest.json']));
  if (manifest?.version !== 1 || !Array.isArray(manifest.posts) || !manifest.posts.length || manifest.posts.length > 20) {
    throw new Error('بسته باید نسخهٔ ۱ و شامل ۱ تا ۲۰ مقاله باشد.');
  }
  return manifest.posts.map((item: Post & { cover?: string }) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || 'coverUrl' in item) throw new Error('ساختار مقاله معتبر نیست.');
    const { cover, ...post } = item;
    if (cover === undefined) return { post };
    if (typeof cover !== 'string' || !cover.startsWith('covers/') || !Object.hasOwn(files, cover) || !files[cover].length) throw new Error('فایل کاور در بسته وجود ندارد.');
    return { post, cover: new File([new Uint8Array(files[cover])], cover.split('/')[1], { type: imageTypes[cover.split('.').pop()!] }) };
  });
}

function CoverPreview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url ? <img src={url} alt="پیش‌نمایش کاور" className="my-2 max-h-40 rounded-lg object-contain" /> : null;
}

export function BlogImport({ base }: { base: string }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<(Post & { id: string })[]>([]);
  const [categories, setCategories] = useState<Record<string, string>>({});
  const sample = () => {
    const data = zipSync({ 'manifest.json': strToU8(JSON.stringify({ version: 1, posts: [{ title: 'عنوان نمونه', slug: 'example-article', excerpt: 'چکیدهٔ نمونه', content: '<h2>تیتر بخش</h2><p>متن مقاله و <a href="/services">لینک خدمت</a></p>', seoTitle: 'عنوان سئو', seoDescription: 'توضیح سئو' }] }, null, 2)) }, { level: 0 });
    const url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: 'application/zip' }));
    const link = document.createElement('a'); link.href = url; link.download = 'pishkan-blog-template.zip'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const load = async (file: File) => {
    setEntries([]); setCreated([]); setError(''); setBusy(true);
    try {
      const rows = await readPackage(file);
      const result = await api.post<{ data: Post[] }>('/api/blog/draft-import', { preview: true, posts: rows.map(x => x.post) });
      const cats = await api.get<{ data: { id: string; title: string }[] }>('/api/blog/categories');
      setCategories(Object.fromEntries(cats.data.map(c => [c.id, c.title])));
      setEntries(rows.map((row, i) => ({ ...row, post: result.data[i] })));
    } catch (err) { setError(err instanceof Error ? err.message : 'بررسی بسته ناموفق بود.'); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError('');
    try {
      const posts: Post[] = [];
      for (const { post, cover } of entries) {
        if (!cover) { posts.push(post); continue; }
        const result = await api.upload<{ data: { id: string } }>('/api/files/upload', cover, { purpose: 'blog' });
        posts.push({ ...post, coverUrl: `/api/public/blog/media/${result.data.id}` });
      }
      const result = await api.post<{ data: (Post & { id: string })[] }>('/api/blog/draft-import', { preview: false, posts });
      setCreated(result.data); setEntries([]);
    } catch (err) { setError(err instanceof Error ? err.message : 'ثبت پیش‌نویس‌ها ناموفق بود.'); }
    finally { setBusy(false); }
  };
  return <section className="space-y-4 rounded-2xl border border-line bg-surface p-5">
    <h2 className="text-lg font-bold">ورود مقاله‌ها از فایل</h2>
    <p>بستهٔ ZIP را انتخاب کنید. تا ثبت پیش‌نویس‌ها چیزی ذخیره یا منتشر نمی‌شود.</p>
    <button type="button" className="btn-ghost btn-md" onClick={sample}>دانلود قالب نمونه</button>
    <input aria-label="بستهٔ مقالات" type="file" accept=".zip" disabled={busy} onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void load(file); }} />
    {busy && <p role="status">در حال پردازش…</p>}
    {error && <p role="alert">{error}</p>}
    {entries.map(({ post, cover }) => <details key={post.slug} className="rounded-xl border border-line p-3">
      <summary className="cursor-pointer font-bold">{post.title} — {post.slug}</summary>
      <p>{post.excerpt}</p><p>دسته: {post.categoryId ? categories[post.categoryId] : 'بدون دسته'}</p>
      <p>کاور: {cover?.name ?? 'ندارد'}</p>{cover && <CoverPreview file={cover} />}<p>عنوان سئو: {post.seoTitle}</p><p>توضیح سئو: {post.seoDescription}</p>
      <iframe title={`پیش‌نمایش ${post.title}`} sandbox="" className="mt-2 h-56 w-full rounded bg-white" srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><body dir="rtl">${post.content}`} />
    </details>)}
    {!!entries.length && <button type="button" className="btn-gradient btn-md" disabled={busy} onClick={() => void save()}>ثبت پیش‌نویس‌ها ({entries.length})</button>}
    {!!created.length && <div role="status"><p>پیش‌نویس‌ها ثبت شدند؛ هیچ مقاله‌ای منتشر نشد.</p>{created.map(p => <p key={p.id}><Link to={`${base}/${p.id}/edit`}>{p.title}</Link></p>)}</div>}
  </section>;
}
