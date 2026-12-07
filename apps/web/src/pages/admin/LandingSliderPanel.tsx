/**
 * Admin editor for the landing hero slider.
 *
 * The settings page already stores the slider as JSON (`landing.slider_slides`),
 * but asking a non-technical admin to hand-edit JSON is how a working feature
 * ends up unused. This panel is the actual management surface: add, delete,
 * reorder, enable, upload an image, and edit each slide's text and buttons.
 *
 * It writes into the same `draft` object the settings page already tracks, so
 * saving is the existing "ذخیره تنظیمات" button — no second save path, no way
 * for the two to disagree, and the unsaved-changes badge keeps working.
 */
import { useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ImagePlus, Images, Loader2, Phone, Plus, Trash2, Type, Upload, ExternalLink,
} from 'lucide-react';
import clsx from 'clsx';
import { Badge, Button, Card, Field, Input, Select, Switch, Textarea } from '../../components/ui';
import { api, ApiFailure } from '../../lib/api';
import { useSite } from '../../lib/site';
import {
  newSlideId, parseSlides, resolveButtonLink, SOURCE_OPTIONS, STYLE_OPTIONS,
  type ButtonStyle,
} from '../../lib/hero-slides';
import type { HeroSlide, HeroSlideButton } from '../../components/landing-hero-slider';

interface Props {
  /** Raw JSON string currently in the settings draft. */
  raw: string;
  /** Called with the new JSON string whenever anything changes. */
  onChange: (raw: string) => void;
  notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function LandingSliderPanel({ raw, onChange, notify }: Props) {
  const { setting } = useSite();
  const slides = useMemo(() => parseSlides(raw), [raw]);
  const [busyIndex, setBusyIndex] = useState<number | null>(null);
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  /** Persist an edited list back into the draft as JSON. */
  const commit = (next: HeroSlide[]) => onChange(JSON.stringify(next));

  const patchSlide = (index: number, patch: Partial<HeroSlide>) => {
    commit(slides.map((slide, i) => (i === index ? { ...slide, ...patch } : slide)));
  };

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= slides.length) return;
    const next = slides.slice();
    [next[index], next[target]] = [next[target], next[index]];
    commit(next);
    setOpenIndex(target);
  };

  const remove = (index: number) => {
    const slide = slides[index];
    const name = slide.title?.trim() || `اسلاید ${index + 1}`;
    if (!window.confirm(`«${name}» حذف شود؟ این کار پس از ذخیرهٔ تنظیمات قطعی است.`)) return;
    commit(slides.filter((_, i) => i !== index));
    setOpenIndex(null);
  };

  const addSlide = () => {
    const next: HeroSlide = {
      id: newSlideId(),
      enabled: true,
      image: '',
      title: 'اسلاید جدید',
      text: '',
      imageAlt: '',
      phone: false,
      buttons: [],
    };
    commit([...slides, next]);
    setOpenIndex(slides.length);
  };

  return (
    <Card>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold text-navy-900">
          <Images className="size-4 text-accent" /> اسلایدهای بخش ابتدایی صفحه
        </h2>
        <Button size="sm" variant="ghost" onClick={addSlide}>
          <Plus className="size-4" /> افزودن اسلاید
        </Button>
      </div>
      <p className="mb-4 text-[11px] leading-5 text-navy-500">
        هر اسلاید یک تصویر (یا قاب گوشی) با عنوان، متن و چند دکمه است. ترتیب همین فهرست، ترتیب نمایش است.
        تغییرها ابتدا در همین صفحه ذخیره می‌شوند؛ برای اعمال نهایی، دکمهٔ «ذخیره تنظیمات» بالای صفحه را بزنید.
      </p>

      {slides.length === 0 && (
        <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-xs text-navy-500">
          اسلایدی تعریف نشده است؛ صفحهٔ اصلی همان تصویر ثابت قبلی را نشان می‌دهد.
        </div>
      )}

      <ol className="space-y-3">
        {slides.map((slide, index) => {
          const open = openIndex === index;
          const heading = slide.title?.trim() || `اسلاید ${index + 1}`;
          return (
            <li key={slide.id || index} className="overflow-hidden rounded-xl border border-line bg-surface">
              {/* header row */}
              <div className="flex items-center gap-2 px-3 py-2.5">
                <button
                  type="button"
                  onClick={() => setOpenIndex(open ? null : index)}
                  aria-expanded={open}
                  className="flex min-w-0 flex-1 items-center gap-2 text-right"
                >
                  <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-surface-3 text-navy-500">
                    {slide.image ? (
                      <img src={slide.image} alt="" className="size-full object-cover" />
                    ) : slide.phone ? (
                      <Phone className="size-4" />
                    ) : (
                      <ImagePlus className="size-4" />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-bold text-navy-900">{heading}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1">
                      <Badge tone={slide.enabled === false ? 'default' : 'success'}>
                        {slide.enabled === false ? 'غیرفعال' : 'فعال'}
                      </Badge>
                      {slide.phone && <Badge tone="info">قاب گوشی</Badge>}
                      {(slide.buttons?.length ?? 0) > 0 && <Badge tone="default">{slide.buttons!.length} دکمه</Badge>}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button type="button" onClick={() => move(index, -1)} disabled={index === 0}
                    aria-label="جابه‌جایی به بالا" className="icon-btn disabled:opacity-30">
                    <ArrowUp className="size-4" />
                  </button>
                  <button type="button" onClick={() => move(index, 1)} disabled={index === slides.length - 1}
                    aria-label="جابه‌جایی به پایین" className="icon-btn disabled:opacity-30">
                    <ArrowDown className="size-4" />
                  </button>
                  <button type="button" onClick={() => remove(index)} aria-label="حذف اسلاید"
                    className="icon-btn text-rose-700 hover:bg-rose-50">
                    <Trash2 className="size-4" />
                  </button>
                </div>
              </div>

              {open && (
                <div className="space-y-3 border-t border-line bg-surface-2 px-3 py-3">
                  <SlideFields
                    slide={slide}
                    setting={setting}
                    busy={busyIndex === index}
                    onPatch={(patch) => patchSlide(index, patch)}
                    onNotify={notify}
                    onBusy={setBusyIndex}
                    index={index}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/*                              per-slide fields                              */
/* -------------------------------------------------------------------------- */

function SlideFields({
  slide, setting, busy, onPatch, onNotify, onBusy, index,
}: {
  slide: HeroSlide;
  setting: (key: string) => string;
  busy: boolean;
  onPatch: (patch: Partial<HeroSlide>) => void;
  onNotify: (message: string, tone?: 'success' | 'error' | 'info') => void;
  onBusy: (index: number | null) => void;
  index: number;
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      onNotify('فقط فایل تصویری قابل بارگذاری است.', 'error');
      return;
    }
    onBusy(index);
    try {
      // `public=true` matters: the hero is a public page, so the file must be
      // served from /uploads/public rather than behind auth.
      const res = await api.upload<{ data: { url: string } }>('/api/files/upload', file, {
        purpose: 'slide', public: true,
      });
      const url = res.data.url;
      onPatch({ image: url });
      onNotify('تصویر اسلاید بارگذاری شد. برای انتشار، تنظیمات را ذخیره کنید.', 'success');
    } catch (err) {
      onNotify(err instanceof ApiFailure ? err.message : 'بارگذاری تصویر ناموفق بود.', 'error');
    } finally {
      onBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const patchButton = (buttonIndex: number, patch: Partial<HeroSlideButton>) => {
    const buttons = (slide.buttons ?? []).map((b, i) => (i === buttonIndex ? { ...b, ...patch } : b));
    onPatch({ buttons });
  };

  const addButton = () => {
    onPatch({
      buttons: [...(slide.buttons ?? []), { label: 'مشاهده', link: '', style: 'primary', source: '' }],
    });
  };

  const removeButton = (buttonIndex: number) => {
    onPatch({ buttons: (slide.buttons ?? []).filter((_, i) => i !== buttonIndex) });
  };

  return (
    <>
      <Switch
        checked={slide.enabled !== false}
        onChange={(enabled) => onPatch({ enabled })}
        label="نمایش این اسلاید"
        hint="اسلاید غیرفعال پاک نمی‌شود؛ فقط در صفحهٔ اصلی نمایش داده نمی‌شود."
      />

      <Field label="تصویر اسلاید" hint="ترجیحاً افقی و حدود ۱۶۰۰×۱۰۰۰ پیکسل. اگر خالی بماند، تصویر اصلی هیرو نمایش داده می‌شود.">
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
            }}
          />
          <Button size="sm" variant="ghost" loading={busy} onClick={() => fileRef.current?.click()}>
            <Upload className="size-4" /> بارگذاری تصویر
          </Button>
          {slide.image && (
            <Button size="sm" variant="ghost" onClick={() => onPatch({ image: '' })}>
              <Trash2 className="size-4" /> حذف تصویر
            </Button>
          )}
          <Input
            value={slide.image ?? ''}
            onChange={(event) => onPatch({ image: event.target.value })}
            placeholder="/uploads/public/… یا https://…"
            dir="ltr"
            className="min-w-0 flex-1 text-left text-xs"
            aria-label="نشانی تصویر اسلاید"
          />
        </div>
      </Field>

      {slide.image && (
        <div className="overflow-hidden rounded-xl bg-surface-3 p-2">
          <img src={slide.image} alt="" className="mx-auto max-h-36 rounded-lg object-contain" />
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="عنوان اسلاید" hint="خالی یعنی بدون عنوان.">
          <Input value={slide.title ?? ''} onChange={(event) => onPatch({ title: event.target.value })} />
        </Field>
        <Field label="متن جایگزین تصویر (برای دسترس‌پذیری)">
          <Input value={slide.imageAlt ?? ''} onChange={(event) => onPatch({ imageAlt: event.target.value })} />
        </Field>
      </div>

      <Field label="توضیح کوتاه" hint="یک یا دو جمله؛ روی تصویر زیر عنوان نمایش داده می‌شود.">
        <Textarea
          value={slide.text ?? ''}
          onChange={(event) => onPatch({ text: event.target.value })}
          className="min-h-20"
        />
      </Field>

      <Switch
        checked={slide.phone === true}
        onChange={(phone) => onPatch({ phone })}
        label="نمایش در قاب گوشی"
        hint="برای معرفی اپلیکیشن اندروید. اگر تصویری بارگذاری کنید، داخل صفحهٔ گوشی نمایش داده می‌شود."
      />

      {/* ------------------------------- buttons ------------------------------- */}
      <div className="rounded-xl border border-line bg-surface p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-xs font-bold text-navy-900">دکمه‌های اسلاید</p>
          <Button size="sm" variant="ghost" onClick={addButton}>
            <Plus className="size-3.5" /> دکمه
          </Button>
        </div>

        {(slide.buttons?.length ?? 0) === 0 && (
          <p className="text-[11px] text-navy-500">بدون دکمه. برای افزودن، «دکمه» را بزنید.</p>
        )}

        <div className="space-y-3">
          {(slide.buttons ?? []).map((button, buttonIndex) => {
            const resolved = resolveButtonLink(button, setting);
            return (
              <div key={buttonIndex} className="rounded-lg border border-line bg-surface-2 p-2.5">
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    value={button.label}
                    onChange={(event) => patchButton(buttonIndex, { label: event.target.value })}
                    placeholder="متن دکمه"
                    aria-label="متن دکمه"
                  />
                  <Select
                    value={button.style ?? 'primary'}
                    onChange={(event) => patchButton(buttonIndex, { style: event.target.value as ButtonStyle })}
                    options={STYLE_OPTIONS}
                    aria-label="سبک دکمه"
                  />
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Select
                    value={button.source ?? ''}
                    onChange={(event) => patchButton(buttonIndex, { source: event.target.value as HeroSlideButton['source'] })}
                    options={SOURCE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                    aria-label="منبع پیوند دکمه"
                  />
                  <Input
                    value={button.link ?? ''}
                    onChange={(event) => patchButton(buttonIndex, { link: event.target.value })}
                    placeholder={button.source ? 'در صورت خالی بودن تنظیمات، از این پیوند استفاده می‌شود' : '/app/services یا https://…'}
                    dir="ltr"
                    className="text-left text-xs"
                    aria-label="پیوند دکمه"
                  />
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1 text-[11px] text-navy-500">
                    {resolved ? (
                      <><ExternalLink className="size-3" /> پیوند نهایی: <span dir="ltr" className="font-mono">{resolved}</span></>
                    ) : (
                      <span className="text-amber-700">
                        بدون پیوند — این دکمه در سایت غیرفعال (کم‌رنگ) نمایش داده می‌شود.
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeButton(buttonIndex)}
                    className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                  >
                    <Trash2 className="size-3.5" /> حذف دکمه
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
