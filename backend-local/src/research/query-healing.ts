import { createHash } from 'node:crypto';

/**
 * Query hygiene for the research chains. Pure, so every rule is unit-tested.
 *
 * Two problems, both seen in real use:
 *
 *  1. **Queries arrive as speech.** "latest updates on Indian cricket team
 *     squad match today please" is how people ask, and it is a terrible
 *     search: news APIs AND every word together, so the filler words alone
 *     can take a busy story to zero results. `sanitizeQuery` strips the
 *     conversational shell and keeps the subject.
 *
 *  2. **A specific query can be right and still find nothing.** When every
 *     provider has come back empty, `healQuery` broadens to the two or three
 *     terms that carry the subject, and the chain is tried once more. Only
 *     once: a broadened query that also finds nothing really has nothing.
 *
 * Deliberately no model call. This runs on every lookup, including the
 * Pulse's background ones, and a heuristic that is right most of the time at
 * zero cost beats a model call per query on a free tier.
 */

/** Conversational shells, removed as whole phrases before words are looked at. */
const FILLER_PHRASES = [
  'can you please', 'could you please', 'would you please', 'can you', 'could you',
  'would you', 'i want to know', 'i would like to know', "i'd like to know",
  'let me know', 'tell me about', 'tell me', 'give me', 'show me', 'find me',
  'look up', 'search for', 'search the web for', 'any news on', 'any news about',
  'any updates on', 'any update on', 'latest updates on', 'latest update on',
  'latest news on', 'latest news about', 'latest on', 'updates on', 'update on',
  'news on', 'news about', "what's the latest on", 'what is the latest on',
  "what's happening with", 'what is happening with', "what's going on with",
  'what is going on with', 'right now', 'as of now', 'these days', 'for me',
];

/** Single words that carry no subject in a search. */
const FILLER_WORDS = new Set([
  'please', 'pls', 'plz', 'kindly', 'hey', 'hi', 'thanks', 'thank', 'you', 'me', 'my',
  'i', 'we', 'us', 'the', 'a', 'an', 'some', 'any', 'today', "today's", 'tonight',
  'currently', 'now', 'just', 'really', 'actually', 'basically',
]);

/**
 * Words that describe the *kind* of result wanted rather than the subject.
 * Kept by the sanitiser (they can be the point: "India squad"), dropped by the
 * healer, which is only reached when being specific has already failed.
 */
const GENERIC_NOUNS = new Set([
  'latest', 'news', 'update', 'updates', 'headline', 'headlines', 'live', 'score',
  'scores', 'report', 'reports', 'info', 'information', 'details', 'detail', 'story',
  'stories', 'team', 'squad', 'match', 'matches', 'game', 'games', 'result', 'results',
  'highlights', 'recent', 'new', 'breaking', 'current', 'today', 'yesterday', 'week',
  'this', 'that', 'what', 'who', 'when', 'where', 'why', 'how', 'is', 'are', 'was',
  'were', 'about', 'on', 'of', 'for', 'in', 'at', 'to', 'and', 'or', 'with', 'from',
  'by', 'vs', 'v', 'versus', 'there', 'their', 'it', 'its', 'be', 'been', 'do', 'does',
  'did', 'has', 'have', 'had', 'will', 'all', 'everything', 'anything', 'something',
  'say', 'says', 'said', 'think', 'thinks', 'upcoming', 'next', 'last', 'previous', 'else',
]);

const MAX_QUERY_WORDS = 12;
const MAX_HEALED_TERMS = 3;

/**
 * Strip the conversational shell, normalise punctuation and whitespace.
 * Never returns empty for a non-empty input: if everything was filler, the
 * original (trimmed) wins, because a bad query beats no query.
 */
export function sanitizeQuery(raw: string): string {
  const original = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  let q = ` ${original.toLowerCase()} `
    // Smart quotes and stray punctuation runs: "india!!!" / "what??"
    .replace(/[‘’]/g, "'")
    .replace(/[“”"]/g, ' ')
    .replace(/([!?.,;:])\1+/g, '$1');

  // Longest first, so "what's the latest on" is not pre-empted by "latest on".
  for (const phrase of [...FILLER_PHRASES].sort((a, b) => b.length - a.length)) {
    q = q.split(` ${phrase} `).join(' ');
  }

  // Sentence punctuation is noise to a search API; keep in-word marks such
  // as "covid-19", "o'brien", "c++" and "5.5".
  q = q.replace(/[?!;:,]+/g, ' ').replace(/(^|\s)[.'-]+|[.'-]+(\s|$)/g, ' ');

  // Lowercased filtering, but give back the user's own casing: "IPL" and
  // "Bumrah" are better search terms than "ipl" and "bumrah" for some APIs.
  const casing = new Map(
    original
      .replace(/[?!;:,"“”]+/g, ' ')
      .split(/\s+/)
      .map((w) => [w.toLowerCase().replace(/^[.'-]+|[.'-]+$/g, ''), w.replace(/^[.'-]+|[.'-]+$/g, '')]),
  );

  const words = q
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !FILLER_WORDS.has(w))
    .slice(0, MAX_QUERY_WORDS)
    .map((w) => casing.get(w) ?? w);

  const out = words.join(' ').trim();
  return out || original;
}

/**
 * The broader query to retry with once a specific one has found nothing, or
 * null when there is nothing broader to try.
 *
 * Keeps the subject-bearing words, preferring proper nouns (capitalised in
 * the user's own text) and then longer words, but **in their original
 * order** — "Indian cricket", not "cricket Indian".
 */
export function healQuery(raw: string): string | null {
  const sanitized = sanitizeQuery(raw);
  const words = sanitized.split(/\s+/).filter(Boolean);

  const core = words
    .map((word, index) => ({ word, index, key: word.toLowerCase() }))
    .filter(({ key }) => key.length > 1 && !GENERIC_NOUNS.has(key) && !FILLER_WORDS.has(key));

  if (!core.length) return null;

  const ranked = [...core].sort((a, b) => {
    const proper = Number(/^[A-Z0-9]/.test(b.word)) - Number(/^[A-Z0-9]/.test(a.word));
    if (proper) return proper;
    return b.word.length - a.word.length || a.index - b.index;
  });

  const kept = ranked
    .slice(0, MAX_HEALED_TERMS)
    .sort((a, b) => a.index - b.index)
    .map((x) => x.word);

  const healed = kept.join(' ');
  // Nothing broader than what was already tried — do not spend a retry on it.
  if (!healed || healed.toLowerCase() === sanitized.toLowerCase()) return null;
  return healed;
}

/**
 * A stable id for a story: its URL with the tracking noise removed, hashed.
 * The same article reached through two providers gets the same id.
 */
export function articleId(url: string, title = ''): string {
  let key = title.trim().toLowerCase();
  if (url) {
    try {
      const parsed = new URL(url);
      for (const param of [...parsed.searchParams.keys()]) {
        if (/^(utm_|fbclid|gclid|ref|ref_src|igshid|amp|oc)$|^utm_/i.test(param)) {
          parsed.searchParams.delete(param);
        }
      }
      key = `${parsed.hostname.replace(/^www\./, '')}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
    } catch {
      key = url.trim().toLowerCase();
    }
  }
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

/**
 * The words that identify a headline, for near-duplicate detection.
 *
 * Aggregators append the publisher ("… - Rediff.com", "… | BBC Sport"), and
 * the same wire story runs under trivially different punctuation, so those
 * are removed before comparing.
 */
export function headlineTokens(title: string): Set<string> {
  let t = (title ?? '').trim();
  // A short trailing " - Publisher" / " | Publisher" segment is attribution.
  const tail = t.match(/\s+[-|–—]\s+([^-|–—]{2,40})$/);
  if (tail && tail[1].split(/\s+/).length <= 5) t = t.slice(0, tail.index);

  return new Set(
    t
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !GENERIC_NOUNS.has(w) && !FILLER_WORDS.has(w)),
  );
}

/**
 * Do two headlines report the same thing? Jaccard similarity of their
 * identifying words. 0.75 catches re-punctuated and re-attributed copies of
 * one story without merging two different stories about the same subject.
 */
export function sameStory(a: string, b: string, threshold = 0.75): boolean {
  const x = headlineTokens(a);
  const y = headlineTokens(b);
  // Too short to judge: "Live updates" on two sites is two stories. Only a
  // headline with enough identifying words can be matched by its words.
  if (x.size < 3 || y.size < 3) return false;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / (x.size + y.size - shared) >= threshold;
}
