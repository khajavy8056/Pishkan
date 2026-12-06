/** Shared by invitation landing and auth, without eagerly loading either page. */
export const isValidReferral = (token: string) => /^[A-Za-z0-9_-]{16,128}$/.test(token);

export function saveReferral(token: string) {
  if (isValidReferral(token)) sessionStorage.setItem('pishkan.referral', token);
  else sessionStorage.removeItem('pishkan.referral');
}

export function getReferral() {
  const token = sessionStorage.getItem('pishkan.referral') ?? '';
  return isValidReferral(token) ? token : '';
}

export function clearReferral() {
  sessionStorage.removeItem('pishkan.referral');
}
