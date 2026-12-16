/**
 * Assistant conversation memory.
 *
 * The problem this solves: the chat UI renders follow-up buttons like
 * «برای من ثبت کن» or «هزینه‌اش چقدر است؟» under an answer about a specific
 * service. When the customer taps one, the message itself carries no service
 * name — and the language model's `history` was trimmed to 8 short strings
 * where the assistant text often never contained the *slug*, while the
 * built-in engine did not read history at all. The assistant therefore asked
 * "which service do you mean?" right under a card for that very service.
 *
 * Fix: a small per-conversation memory on the server, keyed by a client-held
 * conversation id (signed-in customer id when available, otherwise the
 * device id the app already generates and stores):
 *
 *   - the last few **service slugs** the conversation was about (so «این
 *     خدمت», «همین را ثبت کن», «هزینه‌اش چقدر است؟» resolve to the service),
 *   - the last few **user messages** (so a follow-up question is answered in
 *     the context of what the customer actually said before),
 *   - a short rolling transcript of recent turns,
 *   - a `focus` record: the service the last answer was about, including the
 *     action it suggested (e.g. `start_request`).
 *
 * Memory is additive and best-effort: if writing fails the turn still
 * answers. It never stores credentials or personal field values — only slugs,
 * short texts and intents.
 */
import { one, run, nowIso, jsonStringify, jsonParse } from '../../db/index.js';
import { id } from '../../lib/crypto.js';

const MAX_TURNS = 12;
const MAX_SLUGS = 8;
const MAX_TEXT = 400;

export interface MemoryTurn {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  /** Service slugs this turn referred to (assistant turns only, usually). */
  services?: string[];
  intent?: string;
}

export interface AssistantMemory {
  /** Client-supplied conversation key, stable across turns. */
  conversationId: string;
  /** Service slugs recently discussed, newest first. */
  recentServiceSlugs: string[];
  /** The service the last assistant answer was about, if any. */
  focusServiceSlug: string | null;
  /** Last user messages (newest last), so "همان که گفتم" has an antecedent. */
  recentUserMessages: string[];
  /** Rolling transcript of recent turns. */
  turns: MemoryTurn[];
  lastIntent: string;
  updatedAt: string;
}

export function emptyMemory(conversationId: string): AssistantMemory {
  return {
    conversationId,
    recentServiceSlugs: [],
    focusServiceSlug: null,
    recentUserMessages: [],
    turns: [],
    lastIntent: 'unknown',
    updatedAt: nowIso(),
  };
}

/**
 * Derive the conversation key from the request.
 *
 * Signed-in customers get a stable key tied to their account (so the phone
 * and the website share memory for the same person). Guests use the
 * conversation id or device id the client sends — a client that sends
 * neither gets a per-turn anonymous key and simply has no cross-turn memory
 * beyond the `history` array it already sends.
 */
export function conversationKey(options: {
  customerId?: string;
  conversationId?: string;
  deviceId?: string;
}): string | null {
  if (options.conversationId && options.conversationId.trim()) {
    return `c:${options.conversationId.trim().slice(0, 80)}`;
  }
  if (options.customerId) return `u:${options.customerId}`;
  if (options.deviceId && options.deviceId.trim()) return `d:${options.deviceId.trim().slice(0, 80)}`;
  return null;
}

export async function loadMemory(key: string | null): Promise<AssistantMemory | null> {
  if (!key) return null;
  try {
    const row = await one<{ state: string }>(
      'SELECT state FROM assistant_conversations WHERE conversation_key = ?', [key],
    );
    if (!row) return null;
    const parsed = jsonParse<Partial<AssistantMemory>>(row.state, {});
    return {
      ...emptyMemory(key),
      ...parsed,
      conversationId: key,
      recentServiceSlugs: Array.isArray(parsed.recentServiceSlugs) ? parsed.recentServiceSlugs : [],
      recentUserMessages: Array.isArray(parsed.recentUserMessages) ? parsed.recentUserMessages : [],
      turns: Array.isArray(parsed.turns) ? parsed.turns : [],
      focusServiceSlug: typeof parsed.focusServiceSlug === 'string' ? parsed.focusServiceSlug : null,
      lastIntent: typeof parsed.lastIntent === 'string' ? parsed.lastIntent : 'unknown',
    };
  } catch {
    return null;
  }
}

export async function saveMemory(memory: AssistantMemory): Promise<void> {
  memory.updatedAt = nowIso();
  memory.turns = memory.turns.slice(-MAX_TURNS);
  memory.recentServiceSlugs = [...new Set(memory.recentServiceSlugs)].slice(0, MAX_SLUGS);
  memory.recentUserMessages = memory.recentUserMessages.slice(-6);
  try {
    await run(
      `INSERT INTO assistant_conversations (id, conversation_key, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (conversation_key) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
      [id('acv'), memory.conversationId, jsonStringify(memory), memory.updatedAt, memory.updatedAt],
    );
  } catch {
    // Memory is an enhancement; a failed write must never fail the turn.
  }
}

export function recordTurn(
  memory: AssistantMemory,
  turn: { role: 'user' | 'assistant'; content: string; services?: string[]; intent?: string },
): void {
  const content = String(turn.content ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!content) return;
  memory.turns.push({
    role: turn.role,
    content,
    at: nowIso(),
    ...(turn.services?.length ? { services: turn.services.slice(0, 4) } : {}),
    ...(turn.intent ? { intent: turn.intent } : {}),
  });
  if (turn.role === 'user') {
    memory.recentUserMessages.push(content);
    memory.recentUserMessages = memory.recentUserMessages.slice(-6);
  }
  if (turn.services?.length) {
    for (const slug of [...turn.services].reverse()) {
      memory.recentServiceSlugs = [slug, ...memory.recentServiceSlugs.filter((item) => item !== slug)].slice(0, MAX_SLUGS);
    }
    memory.focusServiceSlug = turn.services[0];
  }
  if (turn.intent) memory.lastIntent = turn.intent;
}

/**
 * Conversation context for the built-in engine and the model prompt.
 * Deliberately small: the model gets the rolling transcript plus the last
 * user messages and the focused service, not an unbounded log.
 */
export function memoryPromptBlock(memory: AssistantMemory | null): string {
  if (!memory || !memory.turns.length) return '';
  const lines: string[] = ['Conversation memory (earlier turns in this chat):'];
  for (const turn of memory.turns.slice(-8)) {
    const tag = turn.role === 'user' ? 'Customer' : 'Assistant';
    const services = turn.services?.length ? ` [services: ${turn.services.join(', ')}]` : '';
    lines.push(`${tag}: ${turn.content}${services}`);
  }
  if (memory.focusServiceSlug) lines.push(`The last answer was about service slug: ${memory.focusServiceSlug}`);
  return lines.join('\n');
}
