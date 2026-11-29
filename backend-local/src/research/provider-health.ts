/**
 * Not calling providers that cannot answer. Pure state + clock, unit-tested.
 *
 * Two mechanisms, both about requests we can know in advance are wasted:
 *
 *  - **Circuit breaker** (`ProviderHealth`): a provider that just said 429 will
 *    say it again for a while; one that rejected the key or reported the
 *    account suspended will say it for hours. Until its cooldown passes, the
 *    waterfall skips it without a request and goes straight to the next tier.
 *    One success closes the circuit.
 *
 *  - **Daily quota** (`recordRequest` / `requestsToday`): free tiers count
 *    requests per day (NewsAPI 100, API-Sports 100). Every request is counted
 *    per host, and a provider that declares a quota is skipped once it is
 *    spent — and, for background work (the Pulse), once 70% is spent, so the
 *    last 30% is always there for a question the user actually asked.
 *
 * In-memory: a restart forgets, which errs towards trying a provider again.
 */

export interface Cooldown {
  until: number;
  reason: string;
}

const MIN = 60_000;

/**
 * How long a failure should keep a provider out of the chain, or null when
 * it says nothing about the provider's next answer. Exported for tests.
 *
 * A plan restriction on one parameter ("Free plans do not have access to the
 * Next parameter") is about that request, not the provider: no cooldown.
 */
export function cooldownFor(message: string, strikes: number): { ms: number; reason: string } | null {
  const m = message.toLowerCase();
  if (/suspend|invalid (api )?key|api key|unauthori[sz]ed|\b401\b|\b403\b|forbidden|access refused|apikeyinvalid/.test(m)) {
    return { ms: 6 * 60 * MIN, reason: 'access refused' };
  }
  if (/\bplan\b|parameter|season/.test(m)) return null;
  if (/\b429\b|rate.?limit|too many requests|request limit|ratelimited/.test(m)) {
    return { ms: 5 * MIN, reason: 'rate-limited' };
  }
  // Flaky, not dead: only after it has failed twice in a row.
  if (/timeout|timed out|\b5\d\d\b|network|unreachable|dns_failed|fetch failed/.test(m)) {
    return strikes >= 2 ? { ms: 2 * MIN, reason: 'unreachable' } : null;
  }
  return null;
}

export class ProviderHealth {
  private readonly state = new Map<string, { strikes: number; cooldown?: Cooldown }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** The active cooldown for a provider, or null when it may be called. */
  blocked(id: string): Cooldown | null {
    const s = this.state.get(id);
    if (!s?.cooldown) return null;
    if (s.cooldown.until <= this.now()) {
      s.cooldown = undefined;
      return null;
    }
    return s.cooldown;
  }

  success(id: string): void {
    this.state.delete(id);
  }

  failure(id: string, message: string): Cooldown | null {
    const s = this.state.get(id) ?? { strikes: 0 };
    s.strikes += 1;
    const verdict = cooldownFor(message, s.strikes);
    if (verdict) s.cooldown = { until: this.now() + verdict.ms, reason: verdict.reason };
    this.state.set(id, s);
    return s.cooldown ?? null;
  }
}

// ---- daily request counts, per host ------------------------------------

const counts = new Map<string, { day: string; n: number }>();
const today = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Count one outbound request to a host. Called by the HTTP layer. */
export function recordRequest(host: string, now = Date.now()): void {
  const key = host.toLowerCase();
  const d = today(now);
  const entry = counts.get(key);
  if (!entry || entry.day !== d) counts.set(key, { day: d, n: 1 });
  else entry.n += 1;
}

/** Requests made to a host since UTC midnight. */
export function requestsToday(host: string, now = Date.now()): number {
  const entry = counts.get(host.toLowerCase());
  return entry && entry.day === today(now) ? entry.n : 0;
}

/** For tests. */
export function resetRequestCounts(): void {
  counts.clear();
}

/** Share of a daily quota background work may spend. */
export const BACKGROUND_QUOTA_SHARE = 0.7;

export type Priority = 'user' | 'background';

/** Would another call to this provider overspend its quota? Pure over the count. */
export function quotaExhausted(
  quota: { host: string; perDay: number } | undefined,
  priority: Priority,
  used: number,
): string | null {
  if (!quota) return null;
  const cap = priority === 'background' ? Math.floor(quota.perDay * BACKGROUND_QUOTA_SHARE) : quota.perDay;
  if (used < cap) return null;
  return priority === 'background' && used < quota.perDay
    ? `daily quota reserved for your questions (${used}/${quota.perDay})`
    : `daily quota used (${used}/${quota.perDay})`;
}
