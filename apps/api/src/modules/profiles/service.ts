import { nowIso, one, q, run } from '../../db/index.js';
import { forbidden } from '../../http/errors.js';
export function validNationalId(input: string): boolean {
 const code = String(input).replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
 if (!/^\d{10}$/.test(code) || /^(\d)\1{9}$/.test(code)) return false;
 const sum = [...code.slice(0,9)].reduce((n,d,i) => n + Number(d)*(10-i),0) % 11;
 return Number(code[9]) === (sum < 2 ? sum : 11-sum);
}
/**
 * Split a single-line «نام و نام خانوادگی» into its two halves.
 *
 * Registration — on the web and in the Android app — asks for ONE name field,
 * while the profile stores two columns. Before this helper existed the two
 * halves were never written, so every customer who had just typed their full
 * name was told their profile was missing "نام" and "نام خانوادگی" and had to
 * type the same thing again. The given name is the first token and the family
 * name is everything after it, because Iranian surnames are frequently two
 * words ("محمدی نیا") and re-joining the parts always reproduces the original.
 */
export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = String(fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

/**
 * Keep profile row shape stable. We intentionally do NOT auto-split full_name
 * into first/last because multi-word Persian names are ambiguous and splitting
 * produces wrong results. The product uses a single full_name field.
 */
export function withDerivedNames<T extends { full_name?: string | null; first_name?: string | null; last_name?: string | null }>(row: T): T {
  return row;
}

export async function profileState(userId: string) {
 const row = await one<any>(`SELECT p.*, u.full_name, u.mobile, u.national_id FROM users u LEFT JOIN customer_profiles p ON p.user_id=u.id WHERE u.id=?`, [userId]);
 const profile = row ? withDerivedNames(row) : null;
 const missing: string[] = [];
 const fullName = String(profile?.full_name ?? row?.full_name ?? '').trim();
 const hasLegacySplit = Boolean(profile?.first_name?.trim()) && Boolean(profile?.last_name?.trim());
 if (fullName.length < 2 && !hasLegacySplit) missing.push('نام و نام خانوادگی');
 if (!/^09\d{9}$/.test(profile?.mobile ?? '')) missing.push('موبایل');
 if (!validNationalId(profile?.national_id ?? '')) missing.push('کد ملی معتبر');
 if (!profile?.city_id || !await one('SELECT id FROM cities WHERE id=? AND is_active=1',[profile.city_id])) missing.push('شهر');
 return { complete: missing.length === 0, missing, profile };
}
export async function requireCompleteProfile(userId: string) {
 const state = await profileState(userId);
 if (!state.complete) throw forbidden(`ابتدا پروفایل را تکمیل کنید: ${state.missing.join('، ')}`);
 return state.profile;
}
export async function requireCoverage(serviceId: string, customerId: string) {
 const s = await one<any>('SELECT coverage FROM services WHERE id=?',[serviceId]);
 if (s?.coverage !== 'cities') return;
 const allowed = await one(`SELECT sc.city_id FROM service_cities sc JOIN customer_profiles p ON p.city_id=sc.city_id WHERE sc.service_id=? AND p.user_id=?`,[serviceId,customerId]);
 if (!allowed) throw forbidden('این خدمت در شهر محل سکونت شما ارائه نمی‌شود.');
}

/**
 * Legacy no-op: we no longer auto-split full_name into first/last because
 * multi-word Persian names are ambiguous. Kept for boot/import compatibility.
 */
export async function backfillProfileNames(
  _log: (msg: string) => void = () => undefined,
  _limit = 2000,
): Promise<{ updated: number; scanned: number }> {
  return { updated: 0, scanned: 0 };
}
