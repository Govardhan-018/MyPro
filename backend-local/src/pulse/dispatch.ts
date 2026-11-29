import { createHash } from 'node:crypto';
import { articleId } from '../research/query-healing';

/**
 * The proactive dispatch log's rules. Pure.
 *
 * Two fingerprints per unprompted message:
 *
 *   - **url**   — this exact story. Never sent twice, ever (within the log's
 *                 60-day retention), whichever signal found it.
 *   - **topic** — anything about this subject. Not twice within 24 hours, so
 *                 a busy news day on one topic is one message, not four.
 *
 * Interest findings (`interest_findings`) already dedupe per followed
 * interest; this sits above every signal, so the same story cannot arrive as
 * an interest update in the morning and a discovery in the afternoon.
 */

export const TOPIC_WINDOW_MS = 24 * 3600_000;

export interface DispatchKey {
  scope: 'url' | 'topic';
  fingerprint: string;
}

export interface DispatchRow extends DispatchKey {
  created_at: string;
}

export function topicFingerprint(topic: string): string {
  const key = topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return createHash('sha256').update(`topic:${key}`).digest('hex').slice(0, 24);
}

/** The keys one message would claim. */
export function dispatchKeys(subject: { url?: string; title?: string; topic?: string }): DispatchKey[] {
  const keys: DispatchKey[] = [];
  if (subject.url) keys.push({ scope: 'url', fingerprint: articleId(subject.url, subject.title ?? '') });
  if (subject.topic) keys.push({ scope: 'topic', fingerprint: topicFingerprint(subject.topic) });
  return keys;
}

/** Would sending this repeat something? `rows` are prior dispatches matching any key. */
export function alreadyDispatched(
  keys: readonly DispatchKey[],
  rows: readonly DispatchRow[],
  now: number,
): { blocked: boolean; reason?: 'same_story' | 'same_topic_24h' } {
  for (const key of keys) {
    for (const row of rows) {
      if (row.fingerprint !== key.fingerprint || row.scope !== key.scope) continue;
      if (key.scope === 'url') return { blocked: true, reason: 'same_story' };
      const age = now - Date.parse(row.created_at);
      if (Number.isFinite(age) && age < TOPIC_WINDOW_MS) {
        return { blocked: true, reason: 'same_topic_24h' };
      }
    }
  }
  return { blocked: false };
}

/**
 * Is this article about the topic? Looser than `mentions` (interest-check),
 * because a profile topic is the user's phrase ("india cricket"), not a
 * headline's: "India slump in Christchurch" is about it without saying
 * "cricket". The search already matched; this only rejects the stray result
 * that shares no meaningful word at all.
 */
export function aboutTopic(article: { title: string; snippet?: string }, topic: string): boolean {
  const hay = ` ${`${article.title} ${article.snippet ?? ''}`.toLowerCase()} `;
  const words = topic
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter((w) => w.length >= 3);
  if (!words.length) return hay.includes(topic.toLowerCase());
  return words.some((w) => hay.includes(w));
}
