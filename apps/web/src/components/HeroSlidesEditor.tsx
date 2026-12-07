import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from 'lucide-react';
import { api, ApiFailure } from '../lib/api';
import { DEFAULT_HERO_SLIDES, parseHeroSlides, safeHeroUrl, type HeroButton, type HeroButtonKind, type HeroSlide, type HeroLayer, type HeroLayerEffect } from '../lib/hero-slider';
import { Button, Field, Input, Select, Switch, Textarea, useToast } from './ui';

const HERO_JSON_EXAMPLE: HeroSlide[] = [{
  id: 'sample', imageUrl: '/images/hero-phone-cutout.webp', imageMode: 'cutout',
  title: 'نمونه اسلاید', description: 'توضیح کوتاه', enabled: true,
  layers: [{ id: 'sample-layer', imageUrl: '/images/hero-shield-cutout.webp', x: 80, y: 30, size: 18, rotation: 10, effect: 'float', style: 'glow' }],
  buttons: [{ label: 'مشاهده خدمات', kind: 'url', url: '/services', enabled: true }],
}];

const kindOptions = [
  { value: 'url', label: 'پیوند دلخواه' }, { value: 'direct', label: 'دانلود مستقیم اپ' },
  { value: 'bazaar', label: 'کافه‌بازار' }, { value: 'myket', label: 'مایکت' },
];

export function HeroSlidesEditor({ value, onChange, onImageUploaded }: { value: string; onChange: (value: string) => void; onImageUploaded: (id: string, url: string, layerId?: string) => void }) {
  const slides = parseHeroSlides(value);
  const { notify } = useToast();
  const [uploading, setUploading] = useState('');
  const [jsonInput, setJsonInput] = useState('');
  const [validating, setValidating] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const commit = (next: HeroSlide[]) => {
    const json = JSON.stringify(next);
    if (json.length > 200_000) { notify('حجم تنظیمات اسلایدر نباید بیش از ۲۰۰ هزار نویسه باشد.', 'error'); return; }
    onChange(json);
  };
  const importJson = async () => {
    const before = valueRef.current;
    setValidating(true);
    try {
      const result = await api.post<{ data: { value: string } }>('/api/settings/admin/validate-hero-slides', { value: jsonInput });
      if (valueRef.current !== before) { notify('تنظیمات حین بررسی تغییر کرد؛ دوباره JSON را بررسی کنید.', 'error'); return; }
      if (!window.confirm('فهرست موجود در ویرایشگر با JSON جایگزین شود؟ برای انتشار، ذخیره تنظیمات را نیز بزنید.')) return;
      onChange(result.data.value);
      notify('JSON معتبر است و در پیش‌نویس قرار گرفت؛ برای انتشار ذخیره کنید.', 'success');
    } catch (error) { notify(error instanceof Error ? error.message : 'بررسی JSON ناموفق بود.', 'error'); }
    finally { setValidating(false); }
  };
  const update = (id: string, patch: Partial<HeroSlide>) => commit(slides.map((slide) => slide.id === id ? { ...slide, ...patch } : slide));
  const updateButton = (slide: HeroSlide, i: number, patch: Partial<HeroButton>) => update(slide.id, { buttons: slide.buttons.map((button, n) => n === i ? { ...button, ...patch } : button) });
  const move = (index: number, delta: number) => { const next = [...slides]; const target = index + delta; if (target < 0 || target >= next.length) return; [next[index], next[target]] = [next[target]!, next[index]!]; commit(next); };
  const upload = async (id: string, file: File, layerId?: string) => {
    if (!file.type.startsWith('image/')) { notify('یک فایل تصویری انتخاب کنید.', 'error'); return; }
    setUploading(id);
    try {
      const res = await api.upload<{ data: { url: string; isPublic: boolean; mime: string } }>('/api/files/upload', file, { purpose: 'landing_hero', public: true });
      if (!res.data.isPublic || !res.data.mime.startsWith('image/')) throw new Error('تصویر عمومی آماده نشد.');
      onImageUploaded(id, res.data.url, layerId);
      notify('تصویر بارگذاری شد؛ برای انتشار، تنظیمات را ذخیره کنید.', 'success');
    } catch (error) { notify(error instanceof ApiFailure || error instanceof Error ? error.message : 'بارگذاری تصویر ناموفق بود.', 'error'); }
    finally { setUploading(''); }
  };
  return (
    <section className="space-y-4 rounded-2xl border border-line bg-surface-2 p-4" aria-label="مدیریت اسلایدر صفحه اصلی">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h3 className="font-bold text-navy-900">اسلایدر تصویر صفحهٔ اصلی</h3><p className="mt-1 text-xs leading-6 text-navy-600">ترتیب نمایش مطابق فهرست است. پس از ویرایش، دکمهٔ «ذخیره تنظیمات» را بزنید. با نبود اسلاید فعال، تصویر اصلی نمایش داده می‌شود.</p></div>
        <Button size="sm" disabled={Boolean(uploading) || validating} onClick={() => commit([...slides, { id: crypto.randomUUID(), imageUrl: '', imageMode: 'cutout', layers: [], title: '', description: '', enabled: true, buttons: [] }])}><Plus className="size-4" /> اسلاید جدید</Button>
      </div>
      <div className="rounded-xl border border-line bg-surface p-3 text-sm leading-7">
        <p>برای نصب‌هایی که اسلاید سفارشی ذخیره کرده‌اند، طرح جدید خودکار جایگزین نمی‌شود. می‌توانید اسلایدهای جدید را به ابتدای فهرست اضافه کنید؛ اسلایدهای قبلی حفظ می‌شوند و قابل ویرایش یا غیرفعال‌کردن هستند.</p>
        <Button type="button" variant="soft" size="sm" disabled={Boolean(uploading) || validating} onClick={() => {
          if (!window.confirm('سه اسلاید طرح جدید به ابتدای پیش‌نویس اضافه شوند؟ اسلایدهای موجود حفظ می‌شوند. برای انتشار، تنظیمات را ذخیره کنید.')) return;
          const added = structuredClone(DEFAULT_HERO_SLIDES).map((slide) => ({ ...slide, id: crypto.randomUUID() }));
          commit([...added, ...slides]);
        }}>افزودن طرح جدید بدون حذف اسلایدهای قبلی</Button>
      </div>
      <div className="text-xs leading-6 text-navy-600">{slides.length} اسلاید · {JSON.stringify(slides).length.toLocaleString('fa-IR')} از ۲۰۰٬۰۰۰ نویسهٔ تنظیمات استفاده شده است. تعداد اسلاید سقف عددی ندارد؛ حجم کل تنظیمات برای کارایی و امنیت محدود است.</div>
      <details className="rounded-xl border border-line bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-bold text-navy-900">راهنمای ساخت اسلاید و قالب JSON</summary>
        <div className="mt-3 space-y-3 leading-7 text-navy-700">
          <ol className="list-decimal space-y-1 pr-5"><li>«اسلاید جدید» را بزنید، عنوان و توضیح را وارد کنید و نمایش آن را روشن بگذارید.</li><li>تصویر اصلی را بارگذاری و حالت «تصویر شفاف و شناور» را انتخاب کنید. برای هر عنصر مستقل از «افزودن لایه» استفاده کنید؛ جای افقی از چپ، جای عمودی از بالا و اندازه برحسب درصد است.</li><li>برای لایه‌ها حرکت و جلوه انتخاب کنید. در بخش دکمه‌ها، متن و پیوند یا روش نصب اپ را مشخص کنید؛ پیوندهای اپ از تنظیمات همین صفحه خوانده می‌شوند.</li><li>با فلش‌ها ترتیب را تغییر دهید، زمان تعویض را در تنظیم «زمان تعویض اسلاید» تعیین و در پایان «ذخیره تنظیمات» را بزنید. نمایش را در هر دو پوسته و موبایل بررسی کنید.</li></ol>
          <p>PNG یا WebP شفاف استفاده کنید؛ حذف پس‌زمینه خودکار نیست. حداکثر ۶ لایه و ۵ دکمه در هر اسلاید مجاز است. نشانی‌ها باید مسیر داخلی، لنگر یا HTTP/HTTPS باشند. با کاهش حرکت دستگاه، چرخش خودکار و افکت‌ها متوقف می‌شوند.</p>
          <p>JSON اختیاری است: آرایه‌ای از اسلایدها با شناسه‌های یکتا؛ ترتیب آرایه ترتیب نمایش است. <code>imageMode</code> می‌تواند <code>cutout</code>، <code>photo</code> یا <code>layers</code> و افکت لایه <code>none</code>، <code>float</code>، <code>drift</code> یا <code>pulse</code> باشد. <code>null</code> پیش‌فرض‌ها و <code>[]</code> تصویر جایگزین را نمایش می‌دهد. داده پس از بررسی، فقط پیش‌نویس را جایگزین می‌کند و تا ذخیره منتشر نمی‌شود.</p>
          <details className="rounded-lg border border-line p-3"><summary className="cursor-pointer font-semibold">مشخصات کامل فیلدهای JSON</summary>
            <ul className="mt-2 list-disc space-y-1 pr-5 text-xs leading-6">
              <li>هر اسلاید: <code>id</code> یکتا تا ۸۰ نویسه؛ <code>imageUrl</code> تا ۱۰۰۰؛ <code>title</code> تا ۱۰۰؛ <code>description</code> تا ۲۴۰؛ <code>enabled</code> مقدار true یا false؛ و آرایهٔ <code>buttons</code>. متن اختیاری دکمهٔ دانلود <code>downloadLabel</code> تا ۵۰ نویسه است.</li>
              <li>هر لایه: <code>id</code> یکتا در اسلاید، <code>imageUrl</code>، <code>x</code> و <code>y</code> از ۰ تا ۱۰۰، <code>size</code> از ۵ تا ۱۰۰، <code>rotation</code> از ۱۸۰- تا ۱۸۰، و <code>effect</code>. جلوهٔ اختیاری <code>style</code> یکی از <code>original</code>، <code>glow</code> یا <code>glass</code> است.</li>
              <li>هر دکمه: <code>label</code> تا ۵۰ نویسه، <code>kind</code> از <code>url</code>، <code>direct</code>، <code>bazaar</code> یا <code>myket</code>، همچنین <code>url</code> و <code>enabled</code>. برای انواع اپ، آدرس از تنظیمات اپ خوانده می‌شود.</li>
              <li>آدرس‌ها باید خالی، مسیر داخلی، لنگر یا HTTP/HTTPS بدون اطلاعات ورود باشند؛ کلیدهای اضافی، شناسهٔ تکراری و دادهٔ Base64 پذیرفته نمی‌شوند.</li>
            </ul>
          </details>
          <div className="flex flex-wrap gap-2"><Button variant="soft" size="sm" type="button" onClick={() => setJsonInput(JSON.stringify(slides, null, 2))}>نمایش JSON اسلایدهای فعلی</Button><Button variant="soft" size="sm" type="button" onClick={() => setJsonInput(JSON.stringify(HERO_JSON_EXAMPLE, null, 2))}>نمونه JSON</Button></div>
          <Field label="JSON اسلایدر" hint="برای نسخه پشتیبان، متن را انتخاب و کپی کنید. برای ورود، JSON را اینجا قرار دهید."><Textarea dir="ltr" rows={10} value={jsonInput} onChange={(e) => setJsonInput(e.target.value)} className="font-mono text-xs" /></Field>
          <Button variant="soft" size="sm" type="button" disabled={!jsonInput.trim() || validating || Boolean(uploading)} onClick={() => void importJson()}>{validating ? 'در حال بررسی…' : 'بررسی و جایگزینی پیش‌نویس'}</Button>
        </div>
      </details>
      {slides.length === 0 && <p className="text-sm text-navy-600">اسلایدی ثبت نشده است؛ تصویر پیش‌فرض نمایش داده می‌شود.</p>}
      {slides.map((slide, index) => (
        <div key={slide.id} className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-sm text-navy-900">اسلاید {index + 1}{slide.title ? ` — ${slide.title}` : ''}</strong>
            <div className="flex items-center gap-1"><Button variant="ghost" size="sm" aria-label={`تکثیر اسلاید ${index + 1}`} disabled={Boolean(uploading)} onClick={() => { const copy = { ...slide, id: crypto.randomUUID(), layers: slide.layers?.map((layer) => ({ ...layer, id: crypto.randomUUID() })) }; const next = [...slides]; next.splice(index + 1, 0, copy); commit(next); }}><Copy className="size-4" /></Button><Button variant="ghost" size="sm" aria-label={`بالا بردن اسلاید ${index + 1}`} disabled={index === 0 || Boolean(uploading)} onClick={() => move(index, -1)}><ArrowUp className="size-4" /></Button><Button variant="ghost" size="sm" aria-label={`پایین بردن اسلاید ${index + 1}`} disabled={index === slides.length - 1 || Boolean(uploading)} onClick={() => move(index, 1)}><ArrowDown className="size-4" /></Button><Button variant="ghost" size="sm" aria-label={`حذف اسلاید ${index + 1}`} disabled={Boolean(uploading)} onClick={() => { if (window.confirm('این اسلاید حذف شود؟')) commit(slides.filter((x) => x.id !== slide.id)); }}><Trash2 className="size-4 text-rose-700" /></Button></div>
          </div>
          <Switch label="نمایش اسلاید" checked={slide.enabled} onChange={(enabled) => update(slide.id, { enabled })} />
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="عنوان اسلاید"><Input maxLength={100} value={slide.title} onChange={(e) => update(slide.id, { title: e.target.value })} /></Field>
            <Field label="نشانی تصویر" hint="خالی: تصویر اصلی موجود. تصویر بیرونی به سیاست امنیتی سایت وابسته است."><Input dir="ltr" value={slide.imageUrl} maxLength={1000} onChange={(e) => update(slide.id, { imageUrl: e.target.value })} /></Field>
          </div>
          <Field label="نوع تصویر اصلی" hint="برای تصویر بدون پس‌زمینه، فایل PNG یا WebP شفاف انتخاب کنید؛ پس‌زمینهٔ فایل به‌صورت خودکار حذف نمی‌شود. در حالت فقط لایه‌ها، تصویر اصلی استفاده نمی‌شود."><Select value={slide.imageMode ?? 'photo'} options={[{ value: 'cutout', label: 'تصویر شفاف و شناور' }, { value: 'photo', label: 'تصویر معمولی با محوشدن لبه‌ها' }, { value: 'layers', label: 'فقط ترکیب لایه‌ها (بدون تصویر اصلی)' }]} onChange={(e) => update(slide.id, { imageMode: e.target.value as 'cutout' | 'photo' | 'layers' })} /></Field>
          <Field label="توضیح کوتاه"><Textarea maxLength={240} rows={2} value={slide.description} onChange={(e) => update(slide.id, { description: e.target.value })} /></Field>
          <label className="flex flex-wrap items-center gap-2 text-xs text-navy-700">بارگذاری تصویر عمومی <input type="file" accept="image/png,image/jpeg,image/webp" disabled={Boolean(uploading)} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(slide.id, file); event.currentTarget.value = ''; }} />{uploading === slide.id && <span>در حال بارگذاری…</span>}</label>
          {safeHeroUrl(slide.imageUrl) && <img src={safeHeroUrl(slide.imageUrl)} alt="پیش‌نمایش تصویر اسلاید" className="h-24 w-32 rounded-xl object-cover" />}
          <div className="space-y-3 border-t border-line pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><div><span className="text-sm font-semibold">لایه‌های تصویری شناور</span><p className="text-xs text-navy-500">PNG یا WebP شفاف انتخاب کنید. ترتیب فهرست، ترتیب قرارگیری از پشت به جلو است؛ در چیدمان فقط‌لایه‌ای اندازه و جای عمودی روی موبایل متناسب می‌شود.</p></div><Button variant="soft" size="sm" disabled={(slide.layers?.length ?? 0) >= 6 || Boolean(uploading)} onClick={() => update(slide.id, { layers: [...(slide.layers ?? []), { id: crypto.randomUUID(), imageUrl: '', x: 50, y: 40, size: 20, rotation: 0, effect: 'float' }] })}><Plus className="size-4" /> افزودن لایه</Button></div>
            {(slide.layers ?? []).map((layer, layerIndex) => {
              const updateLayer = (patch: Partial<HeroLayer>) => update(slide.id, { layers: (slide.layers ?? []).map((item) => item.id === layer.id ? { ...item, ...patch } : item) });
              const moveLayer = (delta: number) => { const next = [...(slide.layers ?? [])]; const target = layerIndex + delta; if (target < 0 || target >= next.length) return; [next[layerIndex], next[target]] = [next[target]!, next[layerIndex]!]; update(slide.id, { layers: next }); };
              const number = (key: 'x' | 'y' | 'size' | 'rotation', min: number, max: number, raw: string) => updateLayer({ [key]: Math.max(min, Math.min(max, Number(raw) || 0)) });
              return <div key={layer.id} className="space-y-3 rounded-xl bg-surface-2 p-3">
                <div className="flex items-center justify-between gap-2"><strong className="text-sm">لایه {layerIndex + 1}</strong><div className="flex gap-1"><Button variant="ghost" size="sm" aria-label={`لایه ${layerIndex + 1} عقب‌تر`} disabled={layerIndex === 0 || Boolean(uploading)} onClick={() => moveLayer(-1)}><ArrowUp className="size-4" /></Button><Button variant="ghost" size="sm" aria-label={`لایه ${layerIndex + 1} جلوتر`} disabled={layerIndex === (slide.layers?.length ?? 0) - 1 || Boolean(uploading)} onClick={() => moveLayer(1)}><ArrowDown className="size-4" /></Button><Button variant="ghost" size="sm" aria-label={`حذف لایه ${layerIndex + 1}`} disabled={Boolean(uploading)} onClick={() => update(slide.id, { layers: (slide.layers ?? []).filter((item) => item.id !== layer.id) })}><Trash2 className="size-4 text-rose-700" /></Button></div></div>
                <Field label={`نشانی تصویر لایه ${layerIndex + 1}`}><Input dir="ltr" maxLength={1000} value={layer.imageUrl} onChange={(e) => updateLayer({ imageUrl: e.target.value })} /></Field>
                <label className="flex flex-wrap items-center gap-2 text-xs text-navy-700">بارگذاری تصویر لایه {layerIndex + 1} <input type="file" accept="image/png,image/webp" disabled={Boolean(uploading)} onChange={(e) => { const file = e.target.files?.[0]; if (file) void upload(slide.id, file, layer.id); e.currentTarget.value = ''; }} />{uploading === slide.id && <span>در حال بارگذاری…</span>}</label>
                {safeHeroUrl(layer.imageUrl) && <img src={safeHeroUrl(layer.imageUrl)} alt={`پیش‌نمایش لایه ${layerIndex + 1}`} className="h-16 w-16 rounded-lg object-contain" />}
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                  <Field label="جای افقی (٪)"><Input type="number" min={0} max={100} value={layer.x} onChange={(e) => number('x', 0, 100, e.target.value)} /></Field>
                  <Field label="جای عمودی (٪)"><Input type="number" min={0} max={100} value={layer.y} onChange={(e) => number('y', 0, 100, e.target.value)} /></Field>
                  <Field label="اندازه (٪)"><Input type="number" min={5} max={100} value={layer.size} onChange={(e) => number('size', 5, 100, e.target.value)} /></Field>
                  <Field label="چرخش (درجه)"><Input type="number" min={-180} max={180} value={layer.rotation} onChange={(e) => number('rotation', -180, 180, e.target.value)} /></Field>
                </div>
                <Field label="جلوهٔ تصویر"><Select value={layer.style ?? 'original'} options={[{value:'original',label:'تصویر اصلی'}, {value:'glow',label:'درخشش ملایم'}, {value:'glass',label:'سطح شیشه‌ای بالشتی'}]} onChange={(e) => updateLayer({ style: e.target.value as HeroLayer['style'] })} /></Field>
                <Field label="افکت لایه"><Select value={layer.effect} options={[{value:'none',label:'بدون حرکت'}, {value:'float',label:'شناور'}, {value:'drift',label:'حرکت ملایم'}, {value:'pulse',label:'تپش آرام'}]} onChange={(e) => updateLayer({ effect: e.target.value as HeroLayerEffect })} /></Field>
              </div>;
            })}
          </div>
          <div className="space-y-2 border-t border-line pt-3"><div className="flex items-center justify-between gap-2"><span className="text-sm font-semibold">دکمه‌های اسلاید</span><Button variant="soft" size="sm" disabled={slide.buttons.length >= 5 || Boolean(uploading)} onClick={() => update(slide.id, { buttons: [...slide.buttons, { label: '', kind: 'url', url: '', enabled: true }] })}><Plus className="size-4" /> دکمه</Button></div>
            {slide.buttons.some((button) => button.kind !== 'url') && <Field label="متن دکمهٔ دانلود" hint="با کلیک، روش‌های فعال دانلود زیر این دکمه باز می‌شوند."><Input maxLength={50} value={slide.downloadLabel ?? ''} placeholder="دانلود نسخه اندروید" onChange={(e) => update(slide.id, { downloadLabel: e.target.value })} /></Field>}
            {slide.buttons.map((button, i) => <div key={i} className="grid gap-2 rounded-xl bg-surface-2 p-3 sm:grid-cols-2">
              <Field label={`متن دکمه ${i + 1}`}><Input maxLength={50} value={button.label} onChange={(e) => updateButton(slide, i, { label: e.target.value })} /></Field>
              <Field label={`عملکرد دکمه ${i + 1}`}><Select value={button.kind} options={kindOptions} onChange={(e) => updateButton(slide, i, { kind: e.target.value as HeroButtonKind })} /></Field>
              {button.kind === 'url' && <Field label={`پیوند دکمه ${i + 1}`}><Input dir="ltr" maxLength={1000} value={button.url} onChange={(e) => updateButton(slide, i, { url: e.target.value })} /></Field>}
              {button.kind !== 'url' && <p className="text-xs leading-6 text-navy-500">از پیوند اپ در همین تنظیمات استفاده می‌شود؛ اگر خالی باشد دکمه نمایش داده نمی‌شود.</p>}
              <div className="flex items-center justify-between gap-2"><Switch label="دکمه فعال" checked={button.enabled} onChange={(enabled) => updateButton(slide, i, { enabled })} /><Button variant="ghost" size="sm" aria-label={`حذف دکمه ${i + 1}`} onClick={() => update(slide.id, { buttons: slide.buttons.filter((_, n) => n !== i) })}><Trash2 className="size-4 text-rose-700" /></Button></div>
            </div>)}
          </div>
        </div>
      ))}
    </section>
  );
}
