import { afterEach, describe, expect, it } from 'vitest';
import { clearReferral, getReferral, isValidReferral, saveReferral } from '../src/lib/referral';

afterEach(() => sessionStorage.removeItem('pishkan.referral'));

describe('shared invitation storage', () => {
  it('preserves a valid code and clears it after use', () => {
    const token = 'abcd_1234567890-ABCD';
    saveReferral(token);
    expect(getReferral()).toBe(token);
    clearReferral();
    expect(getReferral()).toBe('');
  });
  it('rejects invalid codes and removes an older valid one', () => {
    saveReferral('valid_123456789012345');
    saveReferral('bad token');
    expect(getReferral()).toBe('');
    expect(isValidReferral('a'.repeat(16))).toBe(true);
    expect(isValidReferral('a'.repeat(128))).toBe(true);
    expect(isValidReferral('a'.repeat(15))).toBe(false);
    expect(isValidReferral('a'.repeat(129))).toBe(false);
  });
});
