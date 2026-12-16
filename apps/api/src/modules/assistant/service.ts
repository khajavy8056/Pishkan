/**
 * Assistant orchestration.
 *
 * One entry point for both clients. The order of authority is deliberate:
 *   1. Session → the only source of a `customerId` (staff sessions are guests
 *      here, so an employee token can never read a customer's account).
 *   2. Action → an explicit confirm/cancel is handled before any model runs,
 *      because a language model must not be able to accept a confirmation.
 *   3. Live catalogue + scoped account tools → the only facts.
 *   4. Language model (optional) with tool calling → falls back to the
 *      built-in engine on any failure.
 */
import type { AuthContext } from '../auth/types.js';
import { getBool, getNumber, getString } from '../settings/service.js';
import { loadAssistantCatalog } from './catalog.js';
import { loadCustomerSnapshot } from './customer.js';
import { draftService, loadDraftState, publicDraft, refresh, saveDraftState, type DraftState } from './drafts.js';
import { builtinConfirm, builtinRespond, isConfirmation } from './builtin.js';
import { llmRespond } from './llm.js';
import { cancelDraftTool, type AssistantContext } from './tools.js';
import { toServiceCard } from './catalog.js';
import { conversationKey, emptyMemory, loadMemory, saveMemory, recordTurn, type AssistantMemory } from './memory.js';
import { emptyReply, type AssistantDraft, type AssistantInfo, type AssistantReply } from './types.js';
import type { ServiceDTO } from '../catalog/service.js';

export type AssistantAction = 'message' | 'confirm' | 'cancel' | 'preview';

export interface AssistantRequest {
  message?: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  action?: AssistantAction;
  draftId?: string;
  /** Client-held conversation id (web localStorage / Android prefs). */
  conversationId?: string;
  /** Device id the app already keeps; used for guests without a conversationId. */
  deviceId?: string;
  /**
   * Hidden context sent by clients when a follow-up/action button is tapped:
   * the service the button belonged to and a short description of what the
   * customer is looking at. It is guidance for the engine, never shown as a
   * customer message and never trusted as a fact about the catalogue.
   */
  context?: { serviceSlug?: string; serviceTitle?: string; hint?: string };
  auth?: AuthContext;
  ip?: string;
}

async function buildContext(
  customerId: string | undefined,
  accountAccess: boolean,
  requestSubmission: boolean,
  existingDraft?: DraftState | null,
  memory: AssistantMemory | null = null,
): Promise<{ ctx: AssistantContext; draftService: ServiceDTO | null }> {
  const catalog = await loadAssistantCatalog(customerId);
  let draftState = existingDraft ?? null;
  if (customerId && !draftState) draftState = await loadDraftState(customerId).catch(() => null);
  let service: ServiceDTO | null = null;
  if (draftState) service = await draftService(draftState).catch(() => null);
  return {
    ctx: {
      customerId,
      customerName: undefined,
      catalog,
      snapshot: null,
      draftState,
      draftService: service,
      accountAccess,
      requestSubmission,
      toolsUsed: [],
      cards: [],
      memory,
    },
    draftService: service,
  };
}

function messageForMemory(input: AssistantRequest): string {
  const action = input.action && input.action !== 'message' ? `[${input.action}] ` : '';
  const context = input.context?.serviceTitle ? ` (${input.context.serviceTitle})` : '';
  return `${action}${input.message ?? ''}${context}`.trim() || input.action || 'message';
}

function withDefaults(reply: AssistantReply, options: { authenticated: boolean; disclaimer: string }): AssistantReply {
  return { ...reply, authenticated: options.authenticated, disclaimer: options.disclaimer };
}

export async function assistantRespond(input: AssistantRequest): Promise<AssistantReply> {
  const disclaimer = await getString('assistant.disclaimer');
  const customerId = input.auth?.user.kind === 'customer' ? input.auth.user.id : undefined;
  const authenticated = Boolean(customerId);

  if (!(await getBool('assistant.enabled'))) {
    return emptyReply({
      reply: 'دستیار هوشمند در حال حاضر غیرفعال است. می‌توانید از جست‌وجوی خدمات یا ارسال پیام به دفتر استفاده کنید.',
      intent: 'unknown',
      handoffSuggested: true,
      disclaimer,
      authenticated,
      actions: [{ id: 'open-support', label: 'گفت‌وگو با دفتر', kind: 'link', route: '/app/support' }],
    });
  }

  const accountAccess = authenticated ? await getBool('assistant.account_access') : false;
  const requestSubmission = authenticated ? await getBool('assistant.request_submission') : false;

  // Conversation memory: the customer id is the key for signed-in users; a
  // guest is remembered by the conversation/device id the client sends. A
  // hidden `context.serviceSlug` (from a tapped button) seeds the focus when
  // this is the first turn.
  const memoryId = conversationKey({
    customerId,
    conversationId: input.conversationId,
    deviceId: input.deviceId,
  });
  const memory = (await loadMemory(memoryId)) ?? (memoryId ? emptyMemory(memoryId) : null);
  if (input.context?.serviceSlug && memory) {
    memory.focusServiceSlug = input.context.serviceSlug;
    memory.recentServiceSlugs = [input.context.serviceSlug, ...memory.recentServiceSlugs.filter((slug) => slug !== input.context!.serviceSlug)].slice(0, 8);
  }
  const { ctx, draftService: currentDraftService } = await buildContext(customerId, accountAccess, requestSubmission, undefined, memory);
  const persistMemory = async (reply: AssistantReply) => {
    if (!memory) return;
    const replySlugs = [
      ...(input.context?.serviceSlug ? [input.context.serviceSlug] : []),
      ...(reply.draft?.serviceSlug ? [reply.draft.serviceSlug] : []),
      ...reply.suggestions.map((service) => service.slug),
      ...reply.cards.filter((card): card is Extract<typeof card, { type: 'service' }> => card.type === 'service').map((card) => card.service.slug),
    ].filter(Boolean);
    recordTurn(memory, { role: 'user', content: messageForMemory(input), services: input.context?.serviceSlug ? [input.context.serviceSlug] : undefined });
    recordTurn(memory, { role: 'assistant', content: reply.reply, services: replySlugs, intent: reply.intent });
    await saveMemory(memory);
  };

  /* ------------------------- explicit lifecycle actions --------------------- */
  if (input.action === 'cancel') {
    if (!authenticated) {
      return emptyReply({
        reply: 'برای لغو یک پیش‌نویس باید وارد حساب خود شوید.',
        intent: 'collect_field', handoffSuggested: false, disclaimer, authenticated,
      });
    }
    const cancelled = await cancelDraftTool(ctx);
    return emptyReply({
      reply: cancelled?.cancelled
        ? 'پیش‌نویس درخواست لغو شد و هیچ چیزی ثبت نشد.'
        : 'پیش‌نویس فعالی برای لغو وجود نداشت.',
      intent: 'collect_field',
      handoffSuggested: false,
      disclaimer,
      authenticated,
      actions: [{ id: 'open-services', label: 'مشاهده خدمات', kind: 'link', route: '/app/services' }],
      draft: ctx.draftState && currentDraftService ? publicDraft(ctx.draftState, currentDraftService) : null,
    });
  }

  if (input.action === 'confirm') {
    if (!authenticated) {
      return emptyReply({
        reply: 'برای ثبت درخواست باید وارد حساب خود شوید.',
        intent: 'preview_request', handoffSuggested: false, disclaimer, authenticated,
        actions: [{ id: 'login', label: 'ورود / ثبت‌نام', kind: 'login', route: '/login' }],
      });
    }
    if (!ctx.draftState) {
      return emptyReply({
        reply: 'پیش‌نویس فعالی برای تأیید وجود ندارد. ابتدا خدمت را انتخاب کنید و پیش‌نمایش را ببینید.',
        intent: 'preview_request', handoffSuggested: false, disclaimer, authenticated,
        actions: [{ id: 'open-services', label: 'انتخاب خدمت', kind: 'link', route: '/app/services' }],
      });
    }
    const service = await draftService(ctx.draftState);
    if (!service) {
      return emptyReply({
        reply: 'خدمت این پیش‌نویس دیگر در دسترس نیست. از کاتالوگ، خدمت را دوباره انتخاب کنید.',
        intent: 'preview_request', handoffSuggested: false, disclaimer, authenticated,
      });
    }
    const result = await builtinConfirm({
      message: input.message ?? '',
      history: input.history ?? [],
      customerId,
      catalog: ctx.catalog,
      draftState: ctx.draftState,
      draftService: service,
      accountAccess,
      requestSubmission,
      memory,
      context: input.context,
    }, { id: input.auth!.user.id, name: input.auth!.user.fullName, ip: input.ip });
    const reply = withDefaults(result.reply, { authenticated, disclaimer });
    await persistMemory(reply);
    return reply;
  }

  if (input.action === 'preview') {
    if (!authenticated || !ctx.draftState) {
      return emptyReply({
        reply: 'پیش‌نویس فعالی وجود ندارد. ابتدا یک خدمت را انتخاب کنید.',
        intent: 'preview_request', handoffSuggested: false, disclaimer, authenticated,
        actions: [{ id: 'open-services', label: 'انتخاب خدمت', kind: 'link', route: '/app/services' }],
      });
    }
    const service = await draftService(ctx.draftState);
    if (!service) {
      return emptyReply({
        reply: 'خدمت این پیش‌نویس دیگر در دسترس نیست. از کاتالوگ دوباره انتخاب کنید.',
        intent: 'preview_request', handoffSuggested: false, disclaimer, authenticated,
      });
    }
    ctx.draftState = await refresh(customerId!, ctx.draftState, service);
    await saveDraftState(customerId!, ctx.draftState);
    const draft = publicDraft(ctx.draftState, service);
    return emptyReply({
      reply: draft.missingFields.length || draft.missingDocuments.length
        ? 'این موارد هنوز کامل نیست:\n'
          + [...draft.missingFields.map((label) => `• ${label}`), ...draft.missingDocuments.map((label) => `• بارگذاری «${label}»`)].join('\n')
        : 'پیش‌نمایش کامل است. در صورت تأیید، دکمهٔ «تأیید و ثبت درخواست» را بزنید.',
      intent: 'preview_request',
      disclaimer,
      authenticated,
      draft,
      actions: draft.actions,
      cards: [{ type: 'service', service: toServiceCard(service) }],
    });
  }

  const message = String(input.message ?? '').trim();
  if (!message) {
    return emptyReply({
      reply: 'چطور می‌توانم کمک کنم؟ می‌توانم خدمت مناسب را پیدا کنم، هزینه و مدارک را بگویم یا وضعیت پرونده‌تان را بررسی کنم.',
      intent: 'greeting', disclaimer, authenticated,
      followUpQuestions: ['چه خدماتی دارید؟', 'وضعیت پرونده‌های من را بگو'],
    });
  }

  /* ------------------------- typed confirmation phrase --------------------- */
  // A typed confirmation is only honoured when the server already has a draft
  // in `awaiting_confirmation`; the preview must have been produced first.
  if (authenticated && ctx.draftState && isConfirmation(message)) {
    const service = await draftService(ctx.draftState);
    if (service && ctx.draftState.draft.stage === 'awaiting_confirmation') {
      const result = await builtinConfirm({
        message, history: input.history ?? [], customerId, catalog: ctx.catalog,
        draftState: ctx.draftState, draftService: service, accountAccess, requestSubmission,
        memory, context: input.context,
      }, { id: input.auth!.user.id, name: input.auth!.user.fullName, ip: input.ip });
      const reply = withDefaults(result.reply, { authenticated, disclaimer });
      await persistMemory(reply);
      return reply;
    }
    if (service && ctx.draftState.draft.stage !== 'submitted') {
      return emptyReply({
        reply: 'هنوز پیش‌نمایش کامل نشده است، پس چیزی ثبت نمی‌کنم. ابتدا اطلاعات و مدارک ناقص را کامل کنید؛ بعد تأیید کنید.',
        intent: 'preview_request', disclaimer, authenticated,
        draft: publicDraft(ctx.draftState, service),
        actions: [{ id: 'edit-draft', label: 'تکمیل اطلاعات', kind: 'edit', draftId: ctx.draftState.draft.id }],
      });
    }
  }

  /* ------------------------------- model first ----------------------------- */
  const llm = await llmRespond({
    message,
    history: input.history ?? [],
    ctx,
    customerName: input.auth?.user.fullName,
    disclaimer,
    context: input.context,
  }).catch(() => null);
  if (llm) {
    const reply = withDefaults(llm, { authenticated, disclaimer });
    await persistMemory(reply);
    return reply;
  }

  /* ------------------------------- fallback ------------------------------- */
  const builtin = await builtinRespond({
    message,
    history: input.history ?? [],
    customerId,
    customerName: input.auth?.user.fullName,
    catalog: ctx.catalog,
    draftState: ctx.draftState,
    draftService: currentDraftService,
    accountAccess,
    requestSubmission,
    memory,
    context: input.context,
  });
  const reply = withDefaults(builtin.reply, { authenticated, disclaimer });
  await persistMemory(reply);
  return reply;
}

/** Everything the client needs before the first message. */
export async function assistantInfo(auth?: AuthContext): Promise<AssistantInfo> {
  const customerId = auth?.user.kind === 'customer' ? auth.user.id : undefined;
  const [enabled, name, welcome, disclaimer, catalogOnly, accountAccess, requestSubmission, profileAutofill] = await Promise.all([
    getBool('assistant.enabled'),
    getString('assistant.name'),
    getString('assistant.welcome'),
    getString('assistant.disclaimer'),
    getBool('assistant.catalog_only'),
    customerId ? getBool('assistant.account_access') : Promise.resolve(false),
    customerId ? getBool('assistant.request_submission') : Promise.resolve(false),
    customerId ? getBool('assistant.profile_autofill') : Promise.resolve(false),
  ]);
  let draft: AssistantDraft | null = null;
  if (customerId) {
    const state = await loadDraftState(customerId).catch(() => null);
    if (state) {
      const service = await draftService(state).catch(() => null);
      if (service) draft = publicDraft(state, service);
    }
  }
  return {
    enabled,
    name,
    welcome,
    disclaimer,
    catalogOnly,
    capabilities: {
      accountAccess,
      requestSubmission,
      profileAutofill,
      tools: true,
    },
    authenticated: Boolean(customerId),
    draft,
  };
}

