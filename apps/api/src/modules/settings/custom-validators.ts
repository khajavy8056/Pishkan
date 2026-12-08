/**
 * Per-key setting validators beyond the generic type checks.
 *
 * Keys here are validated (and for Enamad, rewritten to a safe canonical
 * form) at write time, so everything stored is already safe to serve.
 */
import { z } from 'zod';
import { sanitizeEnamadSetting } from './enamad.js';

type Validator = (value: string) => string;

function fail(message: string): never {
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = 400;
  throw err;
}

export const CUSTOM_VALIDATORS: Record<string, Validator> = {
  'backup.sftp_host_fingerprint': (value) => {
    const v = value.trim();
    if (v && (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(v) || Buffer.from(v.slice(7), 'base64').length !== 32)) fail('اثر انگشت باید SHA256 معتبر کلید میزبان SFTP باشد.');
    return v.replace(/=$/, '');
  },
  'sms.urgent_recipients': (value) => {
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { return fail('فهرست گیرندگان معتبر نیست.'); }
    if (!Array.isArray(parsed) || parsed.length > 200 || parsed.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id))) return fail('فهرست گیرندگان معتبر نیست.');
    return JSON.stringify([...new Set(parsed)]);
  },
  'broadcast.site_link': (value) => {
    const v = value.trim();
    if (v && (!v.startsWith('/') || v.startsWith('//') || /[\\\u0000-\u0020]/.test(v))) fail('مقصد اطلاعیه باید مسیر داخلی امن سایت باشد.');
    return v;
  },
  'broadcast.app_link': (value) => {
    const allowed = ['', '/app/services', '/app/requests', '/app/documents', '/app/wallet', '/app/payments', '/app/support', '/app/notifications', '/app/profile'];
    if (!allowed.includes(value)) fail('مقصد اطلاعیه در اپ پشتیبانی نمی‌شود.');
    return value;
  },
  'landing.hero_slides': (value) => {
    if (value.length > 200000) return fail('فهرست اسلایدها بیش از ۲۰۰ هزار نویسه است.');
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { return fail('فهرست اسلایدها معتبر نیست.'); }
    if (parsed === null) return 'null';
    const safeUrl = (v: string) => {
      if (!v) return true;
      if ((v.startsWith('/') && !v.startsWith('//') && !v.includes('\\') || v.startsWith('#')) && !/[\u0000-\u0020]/.test(v)) return true;
      try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; }
    };
    const button = z.object({ label: z.string().max(50), kind: z.enum(['url', 'direct', 'bazaar', 'myket']), url: z.string().max(1000).refine(safeUrl), enabled: z.boolean() }).strict();
    const layer = z.object({ id: z.string().min(1).max(80), imageUrl: z.string().max(1000).refine(safeUrl), x: z.number().min(0).max(100), y: z.number().min(0).max(100), size: z.number().min(5).max(100), rotation: z.number().min(-180).max(180), style: z.enum(['original', 'glow', 'glass']).optional(), effect: z.enum(['none', 'float', 'drift', 'pulse']) }).strict();
    const slide = z.object({ downloadLabel: z.string().max(50).optional(), imageMode: z.enum(['cutout', 'photo', 'layers']).optional(), layers: z.array(layer).max(6).refine((items) => new Set(items.map((item) => item.id)).size === items.length).optional(), id: z.string().min(1).max(80), imageUrl: z.string().max(1000).refine(safeUrl), title: z.string().max(100), description: z.string().max(240), enabled: z.boolean(), buttons: z.array(button).max(5) }).strict();
    const result = z.array(slide).safeParse(parsed);
    if (!result.success || new Set(result.data.map((s) => s.id)).size !== result.data.length) return fail('اسلایدها، دکمه‌ها یا نشانی‌های آنها معتبر نیستند.');
    return JSON.stringify(result.data);
  },

  'site.enamad_code': (value) => {
    try {
      return sanitizeEnamadSetting(value);
    } catch (error) {
      return fail(error instanceof Error ? error.message : 'کد اینماد معتبر نیست.');
    }
  },
  'seo.ga_measurement_id': (value) => {
    const v = value.trim();
    if (v && !/^G-[A-Z0-9]{6,12}$/.test(v)) fail('شناسهٔ Google Analytics باید قالب G-XXXXXXXXXX داشته باشد.');
    return v;
  },
  'seo.gtm_container_id': (value) => {
    const v = value.trim();
    if (v && !/^GTM-[A-Z0-9]{4,10}$/.test(v)) fail('شناسهٔ Google Tag Manager باید قالب GTM-XXXXXXX داشته باشد.');
    return v;
  },
  'seo.google_site_verification': (value) => {
    const v = value.trim();
    if (v && !/^[A-Za-z0-9_-]{8,120}$/.test(v)) fail('توکن تأیید Search Console فقط شامل حروف، عدد، خط تیره و زیرخط است.');
    return v;
  },
  'seo.bing_site_verification': (value) => {
    const v = value.trim();
    if (v && !/^[A-Za-z0-9_-]{8,120}$/.test(v)) fail('توکن تأیید Bing معتبر نیست.');
    return v;
  },
  'seo.canonical_base': (value) => {
    const v = value.trim().replace(/\/+$/, '');
    if (v && !/^https:\/\/[^\s/]+(\.[^\s/]+)+(:\d+)?$/.test(v)) fail('نشانیٔ Canonical باید https://domain باشد (بدون مسیر).');
    return v;
  },
  'seo.robots_extra': (value) => {
    const v = value.trim();
    if (v.length > 4000) fail('متن robots.txt بیش از حد طولانی است.');
    // Only directive lines; never allow HTML or script fragments into a text/plain file.
    for (const line of v.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      if (!/^(User-agent|Disallow|Allow|Sitemap|Crawl-delay|Host)\s*:/i.test(t) && !t.startsWith('#')) {
        fail(`خط «${t.slice(0, 60)}» یک دستور معتبر robots.txt نیست.`);
      }
    }
    return v;
  },
  'seo.org_json_ld': (value) => {
    const v = value.trim();
    if (!v) return '';
    let parsed: unknown;
    try { parsed = JSON.parse(v); } catch { return fail('JSON-LD باید JSON معتبر باشد.'); }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) fail('JSON-LD باید یک آبجکت باشد.');
    if (v.length > 8000) fail('JSON-LD بیش از حد طولانی است.');
    return v;
  },
  'sms.provider': (value) => {
    const v = value.trim();
    if (!['payam_resan', 'melipayamak', 'console'].includes(v)) fail('ارائه‌دهنده پیامک معتبر نیست.');
    // The simulator "sends" by writing to the server log; in production that
    // would silently swallow every login code. The provider itself refuses to
    // load there, this stops it from being selected in the first place.
    if (v === 'console' && process.env.NODE_ENV === 'production') {
      fail('شبیه‌ساز پیامک فقط برای محیط توسعه است؛ در تولید یک ارائه‌دهندهٔ واقعی انتخاب کنید.');
    }
    return v;
  },
  'guard.sms_events': (value) => {
    const v = value.trim();
    if (!v) return '[]';
    let parsed: unknown;
    try { parsed = JSON.parse(v); } catch { return fail('فهرست رویدادهای پیامکی باید JSON معتبر باشد.'); }
    if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== 'string' || !/^[a-z_]{2,40}$/.test(x))) {
      fail('فهرست رویدادهای پیامکی باید آرایه‌ای از نام kindها باشد، مثل ["auth_bruteforce","suspicious_upload"].');
    }
    return JSON.stringify(parsed);
  },
  'guard.trusted_ips': (value) => {
    const v = value.trim();
    if (!v) return '';
    const parts = v.split(',').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (!/^[0-9a-fA-F:.]{3,45}$/.test(part)) fail(`«${part}» یک IP معتبر نیست.`);
    }
    return parts.join(',');
  },
  'backup.external_path': (value) => {
    const v = value.trim() || 'pishkan-backups';
    if (v.includes('..') || /[\\<>"|?*]/.test(v) || v.length > 200) fail('مسیر مقصد بکاپ نامعتبر است.');
    return v;
  },
  'backup.gdrive_folder_id': (value) => {
    const v = value.trim();
    if (v && !/^[A-Za-z0-9_-]{10,80}$/.test(v)) fail('شناسهٔ پوشه Google Drive معتبر نیست.');
    return v;
  },
};
