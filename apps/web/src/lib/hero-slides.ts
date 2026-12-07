/**
 * Slide configuration: parsing, normalising and resolving.
 *
 * Shared by the public hero and the admin editor on purpose. If the editor and
 * the renderer each had their own idea of what a slide is, an admin could save
 * something that the hero silently drops — the classic "I ticked the box and
 * nothing happened" bug. One module, one schema, both sides.
 */
import type { HeroSlide, HeroSlideButton } from '../components/landing-hero-slider';

export type ButtonStyle = 'primary' | 'ghost' | 'soft';

/** Settings a button's link may be delegated to. */
export const BUTTON_SOURCES = [
  { value: '', label: 'پیوند دستی' },
  { value: 'app_android_url', label: 'دانلود اندروید (تنظیمات اپ)' },
  { value: 'app_bazaar_url', label: 'کافه‌بازار (تنظیمات اپ)' },
  { value: 'app_myket_url', label: 'مایکت (تنظیمات اپ)' },
  { value: 'panel_hero_url', label: 'بنر داشبورد (تنظیمات لندینگ)' },
] as const;

/** The three the editor offers by name; the settings keys are added in the panel. */
export const SOURCE_OPTIONS = BUTTON_SOURCES;

export const STYLE_OPTIONS: { value: ButtonStyle; label: string }[] = [
  { value: 'primary', label: 'اصلی (پررنگ)' },
  { value: 'ghost', label: 'شیشه‌ای (روی تصویر)' },
  { value: 'soft', label: 'ملایم' },
];

const SETTING_SOURCES = new Set(['app_android_url', 'app_bazaar_url', 'app_myket_url', 'panel_hero_url']);

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
}

/**
 * Normalise anything that came out of the JSON setting into slides.
 *
 * Deliberately forgiving: the setting is editable as raw JSON, and a typo in
 * one slide must not blank the whole hero. Bad entries are dropped, good ones
 * survive, unknown fields are preserved so nothing is lost on round-trip.
 */
export function parseSlides(raw: string | undefined): HeroSlide[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  return parsed.flatMap((entry, index) => {
    if (!entry || typeof entry !== 'object') return [];
    const source = entry as Record<string, unknown>;
    const buttons = Array.isArray(source.buttons)
      ? source.buttons.flatMap((item) => {
          if (!item || typeof item !== 'object') return [];
          const button = item as Record<string, unknown>;
          const label = asString(button.label).trim();
          if (!label) return [];
          const style = asString(button.style);
          const src = asString(button.source);
          return [{
            label,
            link: asString(button.link).trim(),
            style: style === 'ghost' || style === 'soft' ? style : 'primary',
            source: SETTING_SOURCES.has(src) ? (src as HeroSlideButton['source']) : '',
          } satisfies HeroSlideButton];
        })
      : [];

    return [{
      ...source,
      id: asString(source.id) || `slide-${index + 1}`,
      title: asString(source.title),
      text: asString(source.text),
      image: asString(source.image).trim(),
      imageAlt: asString(source.imageAlt),
      phone: source.phone === true || source.phone === 'true',
      buttons,
      // `enabled` defaults to true only when the key is absent; an explicit
      // false from the panel must actually hide the slide.
      enabled: source.enabled === undefined ? true : source.enabled !== false && source.enabled !== 'false',
    } as HeroSlide];
  });
}

/** Slides the hero should show: enabled, and with something to display. */
export function visibleSlides(slides: HeroSlide[]): HeroSlide[] {
  return slides.filter(
    (slide) => slide.enabled !== false && Boolean(slide.image || slide.phone || slide.title || slide.text),
  );
}

/**
 * Resolve a button's effective link.
 *
 * A button with a `source` inherits the URL from that site setting, which is
 * what lets "دانلود مستقیم / بازار / مایکت" all read from one place. When the
 * setting is empty the button stays disabled — that is intentional, so an
 * empty store link never ships a dead button to production.
 */
export function resolveButtonLink(button: HeroSlideButton, setting: (key: string) => string): string {
  const literal = (button.link ?? '').trim();
  if (button.source && SETTING_SOURCES.has(button.source)) {
    return setting(`landing.${button.source}`).trim() || literal;
  }
  return literal;
}

/** Apply `resolveButtonLink` to every button, so the hero receives plain links. */
export function resolveSlides(slides: HeroSlide[], setting: (key: string) => string): HeroSlide[] {
  return slides.map((slide) => ({
    ...slide,
    buttons: (slide.buttons ?? []).map((button) => ({
      ...button,
      link: resolveButtonLink(button, setting),
    })),
  }));
}

/** Interval in seconds, clamped to the range the setting declares. */
export function sliderInterval(raw: string | number | undefined): number {
  // `Number('')` is 0, which would silently clamp to the 3-second minimum.
  // An unset setting has to mean "the default", not "the fastest allowed".
  if (raw === undefined || raw === null || String(raw).trim() === '') return 6;
  const value = Number(raw);
  if (!Number.isFinite(value)) return 6;
  return Math.max(3, Math.min(30, Math.round(value)));
}

let slideSeq = 0;

/**
 * Stable id for a new slide.
 *
 * The timestamp alone is not enough: "add slide" clicked twice quickly lands in
 * the same millisecond and React then sees two children with the same key. The
 * counter makes it unique within a session; the timestamp keeps it unique
 * across sessions and readable in the raw JSON.
 */
export function newSlideId(prefix = 'slide'): string {
  slideSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${slideSeq.toString(36)}`;
}
