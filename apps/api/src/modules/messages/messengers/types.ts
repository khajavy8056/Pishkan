export type MessengerProvider = 'telegram' | 'bale' | 'rubika';

export type InboundMessengerEvent = {
  provider: MessengerProvider;
  dedupeKey: string;
  kind: 'start' | 'text' | 'callback' | 'unknown';
  chatId: string;
  username?: string | null;
  text?: string | null;
  startArg?: string | null; // /start <arg>
  callbackData?: string | null;
  callbackId?: string | null;
  replyToExternalMessageId?: string | null;
  externalMessageId?: string | null;
  raw: any;
};

export type SendResult = { ok: boolean; externalMessageId?: string; raw?: any; error?: string };

export interface MessengerAdapter {
  provider: MessengerProvider;
  parseWebhook(body: any): InboundMessengerEvent[];
  sendMessage(input: { chatId: string; text: string; replyMarkup?: any; replyToMessageId?: string }): Promise<SendResult>;
  answerCallback?(input: { callbackId: string; text?: string }): Promise<void>;
  buildThreadKeyboard?(threadId: string): any;
  getBotLink?(username: string, startArg: string): string;
}
