export type HeroButtonKind = 'url' | 'direct' | 'bazaar' | 'myket';
export interface HeroButton { label: string; kind: HeroButtonKind; url: string; enabled: boolean }
export type HeroLayerEffect = 'none' | 'float' | 'drift' | 'pulse';
export interface HeroLayer { id: string; imageUrl: string; x: number; y: number; size: number; rotation: number; effect: HeroLayerEffect; style?: 'original' | 'glow' | 'glass' }
export interface HeroSlide { id: string; imageUrl: string; title: string; description: string; enabled: boolean; buttons: HeroButton[]; imageMode?: 'cutout' | 'photo' | 'layers'; layers?: HeroLayer[]; downloadLabel?: string }


/** null means not configured yet; [] means deliberately empty and falls back to the building. */
export const DEFAULT_HERO_SLIDES: HeroSlide[] = [
  { id: 'building', imageUrl: '', imageMode: 'cutout', title: 'کارهای اداری‌تان را به ما بسپارید', description: 'درخواستتان را ثبت کنید و قدم‌به‌قدم پیگیر آن باشید.', enabled: true,
    buttons: [{ label: 'مشاهده خدمات', kind: 'url', url: '/services', enabled: true }], layers: [
      { id: 'building-shield', imageUrl: '/images/hero-shield-cutout.webp', x: 86, y: 28, size: 18, rotation: 12, effect: 'float' },
      { id: 'building-doc', imageUrl: '/images/hero-doc-cutout.webp', x: 14, y: 48, size: 19, rotation: -12, effect: 'drift' },
      { id: 'building-bell', imageUrl: '/images/hero-bell-cutout.webp', x: 23, y: 22, size: 10, rotation: -8, effect: 'pulse' },
    ] },
  { id: 'android', imageUrl: '/images/hero-phone-cutout.webp', imageMode: 'cutout', layers: [
    { id: 'app-doc', imageUrl: '/images/hero-doc-cutout.webp', x: 19, y: 34, size: 22, rotation: -12, effect: 'float' },
    { id: 'app-shield', imageUrl: '/images/hero-shield-cutout.webp', x: 80, y: 54, size: 21, rotation: 10, effect: 'drift' },
    { id: 'app-bell', imageUrl: '/images/hero-bell-cutout.webp', x: 76, y: 21, size: 13, rotation: 13, effect: 'pulse' },
  ], title: 'اپلیکیشن پیشخوان، همیشه همراه شما', description: 'ثبت و پیگیری درخواست‌ها، تنها چند لمس دورتر', enabled: true, buttons: [
    { label: 'دانلود مستقیم', kind: 'direct', url: '', enabled: true },
    { label: 'کافه‌بازار', kind: 'bazaar', url: '', enabled: true },
    { label: 'مایکت', kind: 'myket', url: '', enabled: true },
  ] },
  { id: 'services', imageUrl: '', imageMode: 'layers', title: 'خدمات متنوع، یک پیشخوان', description: 'از بیمه و مالیات تا امور بانکی و اداری', enabled: true,
    buttons: [{ label: 'آشنایی با خدمات', kind: 'url', url: '/services', enabled: true }], layers: [
      { id: 'services-id', imageUrl: '/images/hero-services-id-cutout.webp', x: 25, y: 25, size: 34, rotation: -9, effect: 'float' },
      { id: 'services-health', imageUrl: '/images/hero-services-health-cutout.webp', x: 76, y: 26, size: 26, rotation: 9, effect: 'drift' },
      { id: 'services-document', imageUrl: '/images/hero-doc-cutout.webp', x: 49, y: 39, size: 31, rotation: -2, effect: 'float' },
      { id: 'services-finance', imageUrl: '/images/hero-services-finance-cutout.webp', x: 26, y: 59, size: 33, rotation: 7, effect: 'drift' },
      { id: 'services-shield', imageUrl: '/images/hero-shield-cutout.webp', x: 75, y: 57, size: 22, rotation: 10, effect: 'pulse' },
    ] },
];
export const FALLBACK_HERO_SLIDE: HeroSlide = { id: 'fallback', imageUrl: '', title: '', description: '', enabled: true, buttons: [] };

export function parseHeroSlides(raw: string): HeroSlide[] {
  if (!raw || raw === 'null') return structuredClone(DEFAULT_HERO_SLIDES);
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data.filter((x): x is HeroSlide => x && typeof x === 'object' && typeof x.id === 'string' && typeof x.imageUrl === 'string' && typeof x.title === 'string' && typeof x.description === 'string' && typeof x.enabled === 'boolean' && Array.isArray(x.buttons)).map((slide) => slide.imageUrl === '/images/hero-app-slide.webp' ? { ...slide, imageUrl: '/images/hero-phone-cutout.webp', imageMode: 'cutout' } : slide) : structuredClone(DEFAULT_HERO_SLIDES);
  } catch { return structuredClone(DEFAULT_HERO_SLIDES); }
}

/** Never pass dangerous schemes or protocol-relative URLs into a link or image. */
export function safeHeroUrl(value: string): string {
  const url = value.trim();
  if (url.startsWith('/') && !url.startsWith('//') && !url.includes('\\') && !/[\u0000-\u001f]/.test(url)) return url;
  if (url.startsWith('#') && !/[\s\u0000-\u001f]/.test(url)) return url;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : '';
  } catch { return ''; }
}
