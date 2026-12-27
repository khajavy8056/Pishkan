import { describe, expect, it } from 'vitest';
import { describeWebhookState, readWebhookState } from '../src/modules/messages/messengers/webhook-state.js';

/**
 * The panel must never report "connected" because `getMe` said the token is
 * valid: a bot with no webhook (or one still pointing at the old server) is
 * exactly the state that silently drops every customer message.
 */
const EXPECTED = 'https://takpishkhan.com/api/webhooks/messenger/telegram';

describe('messenger webhook state', () => {
  it('treats a missing webhook as not registered', () => {
    const state = readWebhookState(EXPECTED, { ok: true, result: { url: '', pending_update_count: 0 } });
    expect(state.registered).toBe(false);
    expect(state.pendingUpdates).toBe(0);
    expect(describeWebhookState(state, { registeredNow: false })).toContain('وب‌هوک ثبت نشد');
  });

  it('rejects a webhook pointing at the previous deployment', () => {
    const state = readWebhookState(EXPECTED, {
      ok: true,
      result: { url: 'https://old-france.example/api/webhooks/messenger/telegram', pending_update_count: 41 },
    });
    expect(state.registered).toBe(false);
    expect(describeWebhookState(state, { registeredNow: false })).toContain('old-france.example');
  });

  it('accepts the expected URL with or without a trailing slash', () => {
    expect(readWebhookState(EXPECTED, { result: { url: `${EXPECTED}/` } }).registered).toBe(true);
  });

  it('surfaces pending updates and the last delivery error separately', () => {
    const state = readWebhookState(EXPECTED, {
      result: {
        url: EXPECTED,
        pending_update_count: 7,
        last_error_date: 1766620800,
        last_error_message: 'Wrong response from the webhook: 502 Bad Gateway',
      },
    });
    expect(state.registered).toBe(true);
    expect(state.pendingUpdates).toBe(7);
    expect(state.lastErrorDate).toBe(new Date(1766620800 * 1000).toISOString());
    const text = describeWebhookState(state, { registeredNow: false });
    expect(text).toContain('وب‌هوک از قبل ثبت شده بود');
    expect(text).toContain('صف پیام: 7');
    expect(text).toContain('502 Bad Gateway');
  });

  it('says a webhook was just registered, not that everything was always fine', () => {
    const state = readWebhookState(EXPECTED, { result: { url: EXPECTED } });
    expect(describeWebhookState(state, { registeredNow: true })).toContain('همین حالا ثبت شد');
  });

  it('never invents numbers from malformed responses', () => {
    const state = readWebhookState(EXPECTED, { result: { url: EXPECTED, pending_update_count: 'lots' } });
    expect(state.pendingUpdates).toBe(0);
    expect(state.lastErrorMessage).toBeNull();
  });
});
