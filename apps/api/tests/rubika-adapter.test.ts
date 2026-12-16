import { afterEach, describe, expect, it, vi } from 'vitest';
import { RubikaAdapter } from '../src/modules/messages/messengers/rubika.js';

describe('RubikaAdapter', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('registers a Rubika ReceiveUpdate webhook using the v3 endpoint contract', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'OK', data: { status: 'Done' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new RubikaAdapter('test-token');

    const response = await adapter.call('updateBotEndpoints', {
      url: 'https://example.test/api/webhooks/messenger/rubika',
      type: 'ReceiveUpdate',
    });

    expect(response.data.status).toBe('Done');
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://botapi.rubika.ir/v3/test-token/updateBotEndpoints');
    expect(JSON.parse(String(init.body))).toEqual({
      url: 'https://example.test/api/webhooks/messenger/rubika',
      type: 'ReceiveUpdate',
    });
  });

  it('rejects API errors returned with HTTP 200 instead of reporting a false connection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'INVALID_TOKEN', status_det: 'توکن نامعتبر است' }), { status: 200 })));
    const adapter = new RubikaAdapter('never-include-token-in-error');

    await expect(adapter.call('getMe', { getMe: true })).rejects.toThrow('توکن نامعتبر است');
  });

  it('parses StartedBot start_id as the one-time account-link code', () => {
    const adapter = new RubikaAdapter('test-token');

    expect(adapter.parseWebhook({
      update: {
        type: 'StartedBot',
        chat_id: 'rubika-chat-id',
        new_message: {
          message_id: 'msg-1',
          sender_id: 'rubika-user-id',
          aux_data: { start_id: '12345678' },
        },
      },
    })).toMatchObject([{
      provider: 'rubika',
      kind: 'start',
      chatId: 'rubika-chat-id',
      startArg: '12345678',
      externalMessageId: 'msg-1',
    }]);
  });

  it('continues to parse ordinary Rubika messages', () => {
    const adapter = new RubikaAdapter('test-token');

    expect(adapter.parseWebhook({
      update: {
        type: 'NewMessage',
        chat_id: 'rubika-chat-id',
        new_message: { message_id: 'msg-2', text: 'سلام' },
      },
    })).toMatchObject([{
      kind: 'text',
      chatId: 'rubika-chat-id',
      text: 'سلام',
      externalMessageId: 'msg-2',
    }]);
  });
});
