import { q, run, one, nowIso } from '../../../db/index.js';
import { id } from '../../../lib/crypto.js';

/**
 * Notification templates and the sound library.
 *
 * The engine needs three facts about a notice that the caller does not know and
 * should not have to repeat: which sound this category plays, how high it ranks
 * in the queue, and whether the category is allowed to reach a device at all.
 * They live in one table so the panel can change them and the engine can read
 * them, instead of being hard-coded in the Dart channel table, the Kotlin channel
 * definitions and the settings card simultaneously.
 *
 * Two rules keep templates from becoming a second source of truth for *content*:
 *
 *  1. An empty `title`/`body` means "keep the text the code built". The code
 *     knows the case, the stage and the customer's name; a template that
 *     overrides it would have to re-derive all of that from placeholders.
 *  2. A template can mute the buzz, never the record. `enabled = 0` skips device
 *     delivery for that category; the in-app notice is still written, because a
 *     customer opening the app must still find out what happened.
 */

export const DEFAULT_SOUND = 'notify_warm_rise';

export type TemplateChannel = 'push' | 'in_app' | 'sms' | 'email';
export type TemplateAudience = 'customer' | 'staff' | 'admin' | 'any';

export interface TemplateRow {
  id: string;
  event_key: string;
  audience: string;
  channel: string;
  title: string;
  body: string;
  sound: string;
  priority: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface ResolvedTemplate {
  eventKey: string;
  audience: string;
  channel: string;
  title: string;
  body: string;
  sound: string;
  priority: number;
  /** False when the operator muted this category: no device delivery. */
  deliver: boolean;
  /** True when a row exists (as opposed to the built-in defaults). */
  stored: boolean;
}

/**
 * Which audience a person belongs to.
 *
 * The split matters because the same event sounds different to the two sides of
 * the office door: a new case is a queue ping for staff and a receipt for the
 * customer.
 */
export function audienceForUserKind(kind: string | null | undefined): 'customer' | 'staff' | 'admin' {
  const value = String(kind ?? '').toLowerCase();
  if (value === 'customer') return 'customer';
  if (value === 'admin') return 'admin';
  return 'staff';
}

const fallback = (eventKey: string, audience: string, channel: string): ResolvedTemplate => ({
  eventKey,
  audience,
  channel,
  title: '',
  body: '',
  sound: DEFAULT_SOUND,
  priority: 5,
  deliver: true,
  stored: false,
});

/**
 * Look up the template for one event and audience.
 *
 * A row for the exact audience wins over `any`; a missing row is not an error —
 * it means "use the defaults", which is what every event did before templates
 * existed. That ordering is why adding this table cannot change the behaviour of
 * an event nobody has configured.
 */
export async function resolveTemplate(
  eventKey: string,
  audience: string,
  channel: TemplateChannel = 'push',
): Promise<ResolvedTemplate> {
  const key = String(eventKey ?? '').trim();
  if (!key) return fallback('', audience, channel);
  const rows = await q<TemplateRow>(
    `SELECT * FROM notification_templates WHERE event_key = ? AND channel = ? AND audience IN (?, 'any')`,
    [key, channel, audience],
  ).catch(() => [] as TemplateRow[]);
  const row = rows.find((item) => item.audience === audience) ?? rows[0];
  if (!row) return fallback(key, audience, channel);
  return {
    eventKey: key,
    audience: row.audience,
    channel: row.channel,
    title: row.title ?? '',
    body: row.body ?? '',
    sound: row.sound || DEFAULT_SOUND,
    priority: Number(row.priority ?? 5),
    deliver: Number(row.enabled ?? 1) === 1,
    stored: true,
  };
}

/**
 * Substitute `{{name}}` placeholders.
 *
 * Only known keys are replaced and an unknown placeholder is left untouched —
 * silently blanking half a sentence is worse than showing the operator that the
 * template referenced something nothing provides.
 */
export function renderTemplate(text: string, variables: Record<string, string | number> = {}): string {
  return String(text ?? '').replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (match, name: string) => {
    const value = variables[name];
    return value === undefined || value === null ? match : String(value);
  });
}

/** Sounds the operator can choose from, with their on/off state. */
export async function soundLibrary(): Promise<
  { key: string; label: string; platform: string; enabled: boolean; inUse: number }[]
> {
  const sounds = await q<{ key: string; label: string; platform: string; enabled: number }>(
    'SELECT key, label, platform, enabled FROM notification_sounds ORDER BY platform DESC, key ASC',
  ).catch(() => []);
  const usage = await q<{ sound: string; c: number | string }>(
    'SELECT sound, COUNT(*) AS c FROM notification_templates WHERE sound <> \'\' GROUP BY sound',
  ).catch(() => []);
  return sounds.map((sound) => ({
    key: sound.key,
    label: sound.label,
    platform: sound.platform,
    enabled: Number(sound.enabled ?? 1) === 1,
    inUse: Number(usage.find((row) => row.sound === sound.key)?.c ?? 0),
  }));
}

export async function setSoundEnabled(key: string, enabled: boolean): Promise<boolean> {
  const result = await run('UPDATE notification_sounds SET enabled = ? WHERE key = ?', [enabled ? 1 : 0, String(key)]);
  return Number(result.changes ?? 0) > 0;
}

/**
 * `eventKey → sound` for one audience, in a single query.
 *
 * The feed is rendered per notice; asking the database once per row would turn a
 * 30-item bell into 30 queries. This map is cheap (a couple of dozen rows) and is
 * only used to attach a sound key to a payload the app already renders.
 */
export async function soundsForAudience(audience: string): Promise<Record<string, string>> {
  const rows = await q<TemplateRow>(
    `SELECT * FROM notification_templates WHERE channel = 'push' AND enabled = 1 AND audience IN (?, 'any')`,
    [audience],
  ).catch(() => [] as TemplateRow[]);
  const map: Record<string, string> = {};
  for (const row of rows) {
    // An audience-specific row wins over `any`, whichever order they arrive in.
    if (row.audience === 'any' && map[row.event_key]) continue;
    map[row.event_key] = row.sound || DEFAULT_SOUND;
  }
  return map;
}

/** Every template, for the panel's list. */
export async function listTemplates(): Promise<TemplateRow[]> {
  return q<TemplateRow>('SELECT * FROM notification_templates ORDER BY audience ASC, event_key ASC').catch(() => []);
}

export interface TemplatePatch {
  sound?: string;
  priority?: number;
  enabled?: boolean;
  title?: string;
  body?: string;
}

/**
 * Create or update one template.
 *
 * Only the fields the operator actually sent are touched: a panel that edits the
 * sound of a category must not silently blank the text override somebody set last
 * month.
 */
export async function saveTemplate(
  eventKey: string,
  audience: TemplateAudience,
  channel: TemplateChannel,
  patch: TemplatePatch,
): Promise<TemplateRow> {
  const key = String(eventKey ?? '').trim();
  if (!key) throw new Error('event key is required');
  const now = nowIso();
  const existing = await one<TemplateRow>(
    'SELECT * FROM notification_templates WHERE event_key = ? AND audience = ? AND channel = ?',
    [key, audience, channel],
  );
  if (!existing) {
    const row: TemplateRow = {
      id: id('tpl'),
      event_key: key,
      audience,
      channel,
      title: patch.title ?? '',
      body: patch.body ?? '',
      sound: patch.sound ?? DEFAULT_SOUND,
      priority: patch.priority ?? 5,
      enabled: patch.enabled === false ? 0 : 1,
      created_at: now,
      updated_at: now,
    };
    await run(
      `INSERT INTO notification_templates (id, event_key, audience, channel, title, body, sound, priority, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.event_key, row.audience, row.channel, row.title, row.body, row.sound, row.priority, row.enabled, now, now],
    );
    return row;
  }
  const next: TemplateRow = {
    ...existing,
    title: patch.title ?? existing.title,
    body: patch.body ?? existing.body,
    sound: patch.sound ?? existing.sound,
    priority: patch.priority ?? existing.priority,
    enabled: patch.enabled === undefined ? existing.enabled : patch.enabled ? 1 : 0,
    updated_at: now,
  };
  await run(
    `UPDATE notification_templates
        SET title = ?, body = ?, sound = ?, priority = ?, enabled = ?, updated_at = ?
      WHERE id = ?`,
    [next.title, next.body, next.sound, next.priority, next.enabled, now, next.id],
  );
  return next;
}

/**
 * The sound a device should play, or '' when the category is muted.
 *
 * A sound the office switched off in the library is treated as silence rather
 * than falling back to the default: the switch exists to stop the noise.
 */
export async function soundFor(template: ResolvedTemplate): Promise<string> {
  if (!template.sound || template.sound === 'silent') return '';
  const row = await one<{ enabled: number }>('SELECT enabled FROM notification_sounds WHERE key = ?', [template.sound])
    .catch(() => null);
  if (row && Number(row.enabled ?? 1) === 0) return '';
  return template.sound;
}
