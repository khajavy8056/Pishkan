/**
 * Customer sign-up and the profile use one canonical `full_name` value.
 *
 * The profile schema retains legacy first/last columns, but Persian family
 * names can contain several words and the product deliberately does not guess
 * a split. These tests protect the single-name contract, including for legacy
 * rows and the boot-time compatibility hook.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, registerCustomerViaOtp } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { backfillProfileNames, splitFullName, withDerivedNames } from '../src/modules/profiles/service.js';

let server: Awaited<ReturnType<typeof app>>;

async function registerWith(fullName: string) {
  const mobile = `0935${Math.floor(1000000 + Math.random() * 8999999)}`;
  const registration = await registerCustomerViaOtp(mobile, fullName);
  const cookie = registration.session.cookie;
  const me = await request(server).get('/api/auth/me').set('Cookie', cookie).expect(200);
  return { cookie, id: me.body.data.id as string, me: me.body.data };
}

describe('profile names use the canonical full name', () => {
  beforeAll(async () => {
    server = await app();
  });

  it('stores and returns the full sign-up name without guessing profile columns', async () => {
    const { id, me } = await registerWith('سارا محمدی نیا');
    const state = me.profileState;
    expect(state.profile.full_name).toBe('سارا محمدی نیا');
    expect(state.profile.first_name).toBeNull();
    expect(state.profile.last_name).toBeNull();
    expect(state.missing).not.toContain('نام و نام خانوادگی');
    // The full name is persisted on the account; the legacy split columns are
    // deliberately left blank rather than storing a guessed interpretation.
    const row = await one<any>(
      'SELECT u.full_name, p.first_name, p.last_name FROM users u JOIN customer_profiles p ON p.user_id = u.id WHERE u.id = ?',
      [id],
    );
    expect(row).toMatchObject({ full_name: 'سارا محمدی نیا', first_name: null, last_name: null });
  });

  it('keeps a legacy full name intact without deriving ambiguous split columns', async () => {
    const { id, cookie } = await registerWith('کاوه رضایی');
    await run('UPDATE customer_profiles SET first_name = NULL, last_name = NULL WHERE user_id = ?', [id]);

    const me = await request(server).get('/api/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body.data.profileState.profile.full_name).toBe('کاوه رضایی');
    expect(me.body.data.profileState.profile.first_name).toBeNull();
    expect(me.body.data.profileState.profile.last_name).toBeNull();
    expect(me.body.data.profileState.missing).not.toContain('نام و نام خانوادگی');
  });

  it('keeps the legacy backfill hook a no-op instead of rewriting names on boot', async () => {
    const { id } = await registerWith('نگار احمدی');
    await run('UPDATE customer_profiles SET first_name = NULL, last_name = NULL WHERE user_id = ?', [id]);
    const result = await backfillProfileNames();
    expect(result).toEqual({ updated: 0, scanned: 0 });
    const row = await one<any>('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', [id]);
    expect(row).toMatchObject({ first_name: null, last_name: null });

    // A single-word full name is still present and valid; the application does
    // not invent or request a family name in the legacy split columns.
    const single = await registerWith('میلاد');
    await run('UPDATE customer_profiles SET first_name = NULL, last_name = NULL WHERE user_id = ?', [single.id]);
    await backfillProfileNames();
    const after = await request(server).get('/api/auth/me').set('Cookie', single.cookie).expect(200);
    expect(after.body.data.profileState.profile.full_name).toBe('میلاد');
    expect(after.body.data.profileState.missing).not.toContain('نام و نام خانوادگی');
  });

  it('never overwrites names an office already edited', async () => {
    const { id, cookie } = await registerWith('علی محمدی');
    await request(server).patch('/api/auth/profile').set('Cookie', cookie)
      .send({ firstName: 'علی‌رضا', lastName: 'محمدی‌پور' }).expect(200);
    await backfillProfileNames();
    const row = await one<any>('SELECT first_name, last_name FROM customer_profiles WHERE user_id = ?', [id]);
    expect(row).toMatchObject({ first_name: 'علی‌رضا', last_name: 'محمدی‌پور' });
  });

  it('keeps the legacy split helper deterministic but never derives stored columns', () => {
    expect(splitFullName('  علی   محمدی ')).toEqual({ firstName: 'علی', lastName: 'محمدی' });
    expect(splitFullName('میلاد')).toEqual({ firstName: 'میلاد', lastName: '' });
    expect(splitFullName('')).toEqual({ firstName: '', lastName: '' });
    expect(withDerivedNames({ full_name: 'سارا محمدی نیا', first_name: '', last_name: '' }))
      .toMatchObject({ full_name: 'سارا محمدی نیا', first_name: '', last_name: '' });
    expect(withDerivedNames({ full_name: 'سارا محمدی', first_name: 'بی‌نام', last_name: '' }))
      .toMatchObject({ full_name: 'سارا محمدی', first_name: 'بی‌نام', last_name: '' });
  });
});
