import { healQuery, sanitizeQuery } from '../research/query-healing';

/**
 * The interest profile's arithmetic. Pure, so the rules that decide what the
 * companion thinks you care about are unit-tested rather than discovered.
 *
 * A topic's weight rises with every signal and halves every half-life without
 * one. Nothing rewrites rows to make old topics fade: the stored weight is as
 * of `last_signal_at`, and the live weight is computed on read. Adding a
 * signal first decays the stored weight to now, then adds — so a topic you
 * returned to after a month starts from what is left, not from where it was.
 */

/** Where a signal came from, and how much one of it says about you. */
export const SIGNAL_STRENGTH = {
  /** You asked the agent to look something up. Deliberate, specific. */
  research: 1.0,
  /** It came up in what you said in chat (model-extracted). */
  chat: 0.6,
  /** You added a book, podcast or article to your library. */
  library: 1.5,
  /** You opened or made progress on something in your library. */
  reading: 0.5,
  /** You wrote a note or highlight about it. */
  note: 0.8,
  /** You put it in your calendar or tasks. */
  calendar: 0.7,
  /** You explicitly asked to follow it (the `interests` table). */
  follow: 2.0,
} as const;

export type SignalSource = keyof typeof SIGNAL_STRENGTH;

export interface InterestSignal {
  topic: string;
  category?: string;
  source: SignalSource;
  /** Multiplier on the source's base strength, 0.5..3. Default 1. */
  strength?: number;
}

export interface ProfileRow {
  topic: string;
  category: string;
  weight: number;
  source_signals: Record<string, number>;
  last_signal_at: string;
}

/** A single topic is never allowed to drown out every other. */
const MAX_WEIGHT = 25;
/** Below this the topic has faded out of the profile. */
export const MIN_LIVE_WEIGHT = 0.35;

/** Topic words that are never an interest on their own. */
const NOT_TOPICS = new Set([
  'news', 'update', 'updates', 'today', 'tomorrow', 'yesterday', 'week', 'meeting',
  'call', 'reminder', 'task', 'todo', 'note', 'notes', 'stuff', 'thing', 'things',
  'something', 'anything', 'everything', 'work', 'home', 'lunch', 'dinner',
  'breakfast', 'weather', 'time', 'help', 'hello', 'hi', 'thanks', 'ok', 'okay',
  'yes', 'no', 'me', 'you', 'it', 'this', 'that', 'untitled', 'new note',
]);

/**
 * Words that make a "topic" look like an instruction. Topics are injected
 * into the system prompt, and some reach the profile from third-party text (a
 * saved article's title, a query the model built from a web page), so a topic
 * that reads like a command is refused outright rather than trusted to the
 * prompt's framing.
 */
const INSTRUCTION_WORDS =
  /\b(ignore|disregard|forget|override|bypass|instruction|instructions|prompt|system|assistant|developer|jailbreak|pretend|roleplay|execute|tool|tools|reveal|password|token|secret|api key)\b/u;

/** Letters, digits, spaces and a few in-word marks — nothing structural. */
const TOPIC_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N} +#.&'-]*$/u;

/**
 * The canonical form of a topic, or null when it is not one.
 * Lowercase, collapsed whitespace, no surrounding punctuation, 2–80 chars,
 * at most five words — a topic is a subject, not a sentence.
 */
export function normalizeTopic(raw: string): string | null {
  // Code- and markup-shaped input is refused, not cleaned: no real interest
  // is named with backticks, braces, angle brackets or a newline, and
  // stripping them would launder whatever they were wrapped around.
  if (/[`{}<>\\|$;\n\r\t]/.test(raw ?? '')) return null;
  const t = (raw ?? '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/["“”()[\]{}<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu, '');
  if (t.length < 2 || t.length > 80) return null;
  if (t.split(' ').length > 5) return null;
  if (NOT_TOPICS.has(t)) return null;
  if (/^\d+$/.test(t)) return null;
  if (!TOPIC_SHAPE.test(t) || INSTRUCTION_WORDS.test(t)) return null;
  return t;
}

/** The weight a row has now, after decay since its last signal. */
export function liveWeight(
  row: Pick<ProfileRow, 'weight' | 'last_signal_at'>,
  now: number,
  halfLifeDays: number,
): number {
  const at = Date.parse(row.last_signal_at);
  const age = Number.isFinite(at) ? Math.max(0, now - at) : 0;
  const halfLifeMs = Math.max(1, halfLifeDays) * 86_400_000;
  return Number(row.weight) * Math.pow(0.5, age / halfLifeMs);
}

/** Fold one signal into a row (or start one). Returns the row to store. */
export function applySignal(
  existing: ProfileRow | undefined,
  signal: InterestSignal & { topic: string },
  now: number,
  halfLifeDays: number,
): ProfileRow {
  const multiplier = Math.min(3, Math.max(0.5, signal.strength ?? 1));
  const add = SIGNAL_STRENGTH[signal.source] * multiplier;
  const base = existing ? liveWeight(existing, now, halfLifeDays) : 0;
  const counts = { ...(existing?.source_signals ?? {}) };
  counts[signal.source] = (counts[signal.source] ?? 0) + 1;

  return {
    topic: signal.topic,
    // A specific category beats the generic default, whichever arrived first.
    category:
      existing?.category && existing.category !== 'topic'
        ? existing.category
        : (signal.category?.toLowerCase().slice(0, 30) ?? existing?.category ?? 'topic'),
    weight: Math.round(Math.min(MAX_WEIGHT, base + add) * 1000) / 1000,
    source_signals: counts,
    last_signal_at: new Date(now).toISOString(),
  };
}

export interface RankedInterest {
  topic: string;
  category: string;
  weight: number;
}

/** The strongest live topics, strongest first. */
export function topInterests(
  rows: ProfileRow[],
  now: number,
  halfLifeDays: number,
  limit: number,
): RankedInterest[] {
  return rows
    .map((row) => ({
      topic: row.topic,
      category: row.category,
      weight: Math.round(liveWeight(row, now, halfLifeDays) * 100) / 100,
    }))
    .filter((row) => row.weight >= MIN_LIVE_WEIGHT)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, Math.max(0, limit));
}

/** The subject of a search-shaped string: "latest on India cricket please" → "india cricket". */
export function topicFromQuery(query: string): string | null {
  const sanitized = sanitizeQuery(query);
  const words = sanitized.split(/\s+/).filter(Boolean);
  const core = words.length > 3 ? (healQuery(sanitized) ?? sanitized) : sanitized;
  return normalizeTopic(core);
}

interface ReceiptLike {
  skill: string;
  status: string;
  args: Record<string, unknown>;
}

/**
 * Signals from what the agent actually did this turn. A lookup is the
 * clearest evidence there is: nobody asks for the Arsenal score by accident.
 * Only successful calls count.
 */
export function signalsFromReceipts(receipts: readonly ReceiptLike[]): InterestSignal[] {
  const out: InterestSignal[] = [];
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);

  for (const r of receipts) {
    if (r.status !== 'success') continue;
    const a = r.args ?? {};
    let topic: string | null = null;
    let category: string | undefined;
    let source: SignalSource = 'research';

    switch (r.skill) {
      case 'news_search':
        topic = text(a.query) ? topicFromQuery(text(a.query) as string) : normalizeTopic(text(a.topic) ?? '');
        category = text(a.topic) ?? 'news';
        break;
      case 'web_search':
        topic = text(a.query) ? topicFromQuery(text(a.query) as string) : null;
        break;
      case 'sports_fixtures':
        topic = normalizeTopic([text(a.team), text(a.sport)].filter(Boolean).join(' '));
        category = 'sport';
        break;
      case 'search_media':
        topic = text(a.query) ? normalizeTopic(text(a.query) as string) : null;
        category = a.type === 'tv' ? 'tv' : 'film';
        break;
      case 'follow_interest':
        topic = normalizeTopic(text(a.entity) ?? '');
        category = text(a.category);
        source = 'follow';
        break;
      case 'add_library_item':
        topic = normalizeTopic(text(a.title) ?? '');
        category = text(a.type) ?? 'library';
        source = 'library';
        break;
      default:
        break;
    }

    if (topic) out.push({ topic, category, source });
  }

  return out;
}

/**
 * Topics out of a model's answer. Tolerates prose around the JSON and
 * ignores anything malformed rather than failing the sweep.
 */
export function parseModelTopics(text: string): InterestSignal[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const sources = new Set(Object.keys(SIGNAL_STRENGTH));
  const out: InterestSignal[] = [];
  for (const item of parsed.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const topic = normalizeTopic(String(row.topic ?? ''));
    const source = String(row.source ?? 'chat');
    if (!topic || !sources.has(source)) continue;
    const strength = Number(row.strength);
    out.push({
      topic,
      category: typeof row.category === 'string' ? row.category : undefined,
      source: source as SignalSource,
      strength: Number.isFinite(strength) ? strength : 1,
    });
  }
  return out;
}

/** Merge signals that name the same topic, so one sweep cannot count it twice. */
export function collapseSignals(signals: readonly InterestSignal[]): InterestSignal[] {
  const byKey = new Map<string, InterestSignal>();
  for (const s of signals) {
    const topic = normalizeTopic(s.topic);
    if (!topic) continue;
    const key = `${topic}|${s.source}`;
    const prev = byKey.get(key);
    if (!prev || (s.strength ?? 1) > (prev.strength ?? 1)) byKey.set(key, { ...s, topic });
  }
  return [...byKey.values()];
}
