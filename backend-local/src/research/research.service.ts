import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config/env';
import { ProviderRegistry } from './provider.registry';
import { ResearchCacheService } from './cache.service';
import { FetchRefused } from './http.service';
import type {
  AnswerResult,
  ExtractResult,
  FixtureDoc,
  MediaQuery,
  MediaResult,
  ProviderKind,
  SourceDoc,
  SportsResult,
  WeatherReport,
} from './provider.types';
import { articleId, healQuery, sameStory, sanitizeQuery } from './query-healing';
import {
  ProviderHealth,
  quotaExhausted,
  requestsToday,
  type Priority,
} from './provider-health';

/**
 * Research orchestration: cache, then the provider chain, with usage recorded
 * either way.
 *
 * Nothing above this file names a vendor. Everything it returns carries the
 * provider that answered and when it was fetched, because a source without a
 * provenance is not a source — it is a claim.
 *
 * Failure policy: a provider that throws is recorded and the chain continues.
 * Only when every provider in the chain has failed does this throw, and the
 * message names what was tried, so the model can tell the user something
 * true ("search is not configured" / "all three providers failed") instead of
 * inventing an answer.
 *
 * An EMPTY answer fails over too (the resilient waterfall). A provider that
 * returns nothing has not answered the question — its index may simply not
 * have the story yet — so the next tier is asked. Only when every tier was
 * reachable and empty is "nothing found" returned, and for search and news
 * that triggers one query-healing pass (`query-healing.ts`): the query is
 * broadened to its core terms and the waterfall runs once more. Empty
 * answers are never cached, and never mark a chain down — the providers
 * were reachable, they just had nothing.
 *
 * Queries are sanitised before any of this ("latest updates on India please"
 * → "India"), which also makes the cache hit far more often.
 */

export interface SearchOutcome {
  sources: SourceDoc[];
  provider: string;
  cached: boolean;
  /** Providers passed over before this one answered, with the reason. */
  failed_over?: string[];
  /** The query actually sent, when sanitising or healing changed it. */
  query_used?: string;
  /** Set when the original query found nothing and a broader one was used. */
  healed_from?: string;
}

export interface FixtureOutcome extends SportsResult {
  provider: string;
  cached: boolean;
  failed_over?: string[];
}

export interface MediaOutcome extends MediaResult {
  cached: boolean;
  failed_over?: string[];
}

export interface BriefOutcome {
  sources: SourceDoc[];
  /** Providers that contributed, search first. */
  providers: string[];
  /** Pages we tried to read in full but could not, with the reason. */
  unread: { url: string; reason: string }[];
}

class NoProvider extends Error {}

/**
 * How long a completely failed chain stays failed.
 *
 * Without this, a model that is told "search failed" simply tries again —
 * four times in one turn, in the first live run, each one a fresh 429 from a
 * provider that had already said no. Retrying a rate limit is the one thing
 * guaranteed not to clear it, and it burns the turn's step budget doing it.
 * Short enough that a transient blip recovers on the next question.
 */
const CHAIN_FAILURE_TTL_MS = 10 * 60_000;

@Injectable()
export class ResearchService {
  private readonly logger = new Logger(ResearchService.name);

  /** kind -> when the whole chain last failed, and why. In memory only. */
  private readonly chainDown = new Map<string, { at: number; reason: string }>();
  /** Identical lookups in flight right now, joined rather than repeated. */
  private readonly inflight = new Map<string, Promise<unknown>>();
  /** cacheKey → a recent "nothing found", so it is not re-asked every pass. */
  private readonly empties = new Map<string, { at: number; value: unknown }>();
  /** Per-provider cooldowns: who is not worth calling right now. */
  private readonly health = new ProviderHealth();

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly cache: ResearchCacheService,
  ) {}

  /** Is any provider configured for this kind? Skills check before promising. */
  available(kind: ProviderKind): boolean {
    return this.registry.chain(kind).length > 0;
  }

  providers() {
    return this.registry.readout();
  }

  // ---- the capabilities --------------------------------------------------
  //
  // Each one NORMALISES its request before building the cache key: the same
  // question asked with limit 5 or 6, over 2 days or 7, from "now" to the
  // millisecond or to the hour, is one lookup, not several. Providers are
  // asked for a fixed page; the caller's limit and window are applied after.

  async search(params: {
    q: string;
    limit: number;
    freshnessDays?: number;
    userId?: string;
    priority?: Priority;
  }): Promise<SearchOutcome> {
    const limit = clamp(params.limit, 1, 10);
    const fresh = bucketDays(params.freshnessDays);

    const attempt = (q: string) =>
      this.run(
        'search',
        this.cache.key('search', { q, fresh: fresh ?? '' }),
        params.userId,
        this.registry.searchChain(),
        async (p) => {
          const sources = await p.search({ q, limit: PAGE, freshnessDays: fresh });
          return { sources: dedupe(sources).slice(0, PAGE), provider: p.id, cached: false };
        },
        { isEmpty: (r) => r.sources.length === 0, priority: params.priority },
      ).then((o) => ({ ...o, sources: o.sources.slice(0, limit) }));

    return this.withHealing(params.q, attempt);
  }

  async news(params: {
    q?: string;
    topic?: string;
    limit: number;
    sinceDays?: number;
    /**
     * Relevance: keep only articles whose title or summary mentions at least
     * one of these. Applied per provider, so a tier whose results are all off
     * topic counts as empty and the waterfall asks the next one — a loose
     * keyword match ("India … match" → cricket) must not end the search.
     */
    mustMention?: string[];
    userId?: string;
    /** 'background' (the Pulse) leaves the last 30% of a daily quota alone. */
    priority?: Priority;
  }): Promise<SearchOutcome> {
    const limit = clamp(params.limit, 1, 10);
    const terms = (params.mustMention ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
    const since = bucketDays(params.sinceDays);
    // The exact window asked for, applied after the shared, bucketed lookup.
    const inWindow = (sources: SourceDoc[]) => withinDays(sources, params.sinceDays).slice(0, limit);

    const attempt = (q: string | undefined) =>
      this.run(
        'news',
        this.cache.key('news', {
          q: q ?? '',
          topic: params.topic ?? '',
          since: since ?? '',
          must: terms.join('|'),
        }),
        params.userId,
        this.registry.newsChain(),
        async (p) => {
          // A bigger page when filtering, so relevant ones survive the cut.
          const sources = await p.news({
            q,
            topic: params.topic,
            limit: terms.length ? 20 : PAGE,
            sinceDays: since,
          });
          const relevant = terms.length ? sources.filter((s) => mentionsAny(s, terms)) : sources;
          return { sources: dedupe(relevant), provider: p.id, cached: false };
        },
        { isEmpty: (r) => inWindow(r.sources).length === 0, priority: params.priority },
      ).then((o) => ({ ...o, sources: inWindow(o.sources) }));

    if (!params.q) return attempt(undefined);
    return this.withHealing(params.q, attempt);
  }

  async fixtures(params: {
    team?: string;
    league?: string;
    sport?: string;
    from?: string;
    to?: string;
    limit: number;
    userId?: string;
    priority?: Priority;
  }): Promise<FixtureOutcome> {
    const limit = clamp(params.limit, 1, 25);
    // `from` arrives as "now" to the millisecond, which made every fixtures
    // question a cache miss. To the hour (from) and the day (to) instead.
    const window = fixtureWindow(params.from, params.to);
    const key = this.cache.key('sports', {
      team: params.team ?? '',
      league: params.league ?? '',
      sport: params.sport ?? '',
      from: window.from ?? '',
      to: window.to ?? '',
    });

    const outcome = await this.run(
      'sports',
      key,
      params.userId,
      this.registry.sportsChain(),
      async (p) => {
        const result = await p.fixtures({ ...params, ...window, limit: 25 });
        return { ...result, provider: p.id, cached: false };
      },
      {
        // No fixtures from one provider is worth asking the next about:
        // API-Sports only knows football, TheSportsDB knows cricket.
        isEmpty: (r) => r.fixtures.length === 0,
        // When nobody has fixtures, the answer that at least recognised the
        // name is the honest one ("India: nothing scheduled" beats "who?").
        pickEmpty: (empties) => empties.find((r) => r.resolved) ?? empties[0],
        priority: params.priority,
      },
    );
    const exact=(f:FixtureDoc)=>(!params.from&&!params.to)||!!f.starts_at&&
      (!params.from||(f.time_unknown?f.starts_at.slice(0,10)>=params.from.slice(0,10):Date.parse(f.starts_at)>=Date.parse(params.from)))&&
      (!params.to||Date.parse(f.starts_at)<=Date.parse(params.to));
    const fixtures=outcome.fixtures.filter(exact).sort((a,b)=>(Date.parse(a.starts_at!)||Infinity)-(Date.parse(b.starts_at!)||Infinity));
    return { ...outcome, fixtures:fixtures.slice(0,limit) };
  }

  /** Can any configured provider answer a question directly? */
  canAnswer(): boolean {
    return this.registry.answerChain().length > 0;
  }

  /**
   * A direct answer with its sources ("when is India's next football match?").
   * Same waterfall, cache, breaker and quota as everything else; a provider
   * that returns neither an answer nor a source counts as empty.
   */
  async answer(params: {
    q: string;
    limit?: number;
    freshnessDays?: number;
    news?: boolean;
    userId?: string;
    priority?: Priority;
  }): Promise<AnswerResult & { cached: boolean; failed_over?: string[] }> {
    const q = sanitizeQuery(params.q) || params.q;
    const fresh = bucketDays(params.freshnessDays);
    const limit = clamp(params.limit ?? 5, 1, 10);
    const outcome = await this.run(
      'search',
      this.cache.key('search', { answer: q, fresh: fresh ?? '', news: params.news ? 1 : '' }),
      params.userId,
      this.registry.answerChain(),
      async (p) => {
        const result = await (p.answer as NonNullable<typeof p.answer>)({
          q,
          limit: PAGE,
          freshnessDays: fresh,
          news: params.news,
        });
        return { ...result, sources: dedupe(result.sources), cached: false };
      },
      {
        isEmpty: (r) => !r.answer && r.sources.length === 0,
        priority: params.priority,
        memoKey: 'answer',
      },
    );
    return { ...outcome, sources: outcome.sources.slice(0, limit) };
  }

  /** Movies and TV: search, discover by language, trending, or one title in full. */
  async media(params: {
    mode: MediaQuery['mode'];
    q?: string;
    type?: MediaQuery['type'];
    id?: number;
    region?: string;
    originalLanguage?: string;
    sort?: MediaQuery['sort'];
    limit: number;
    userId?: string;
    priority?: Priority;
  }): Promise<MediaOutcome> {
    const limit = clamp(params.limit, 1, 10);
    const region = (params.region ?? env().DEFAULT_NEWS_COUNTRY).toUpperCase();
    const q = params.q ? sanitizeQuery(params.q) : undefined;
    const key = this.cache.key('media', {
      mode: params.mode,
      q: q ?? '',
      type: params.type ?? '',
      id: params.id ?? '',
      region,
      lang: params.originalLanguage ?? '',
      sort: params.sort ?? '',
      // Discover answers change daily ("latest" moves); keep the date in the key.
      day: params.mode === 'discover' ? new Date().toISOString().slice(0, 10) : '',
    });

    const outcome = await this.run(
      'media',
      key,
      params.userId,
      this.registry.mediaChain(),
      async (p) => ({
        ...(await p.media({
          mode: params.mode,
          q,
          type: params.type,
          id: params.id,
          region,
          originalLanguage: params.originalLanguage,
          sort: params.sort,
          language: env().DEFAULT_NEWS_LANGUAGE,
          limit: PAGE,
        })),
        cached: false,
      }),
      { isEmpty: (r) => r.items.length === 0, priority: params.priority },
    );
    return { ...outcome, items: outcome.items.slice(0, limit) };
  }

  async fetchPage(params: {
    url: string;
    maxChars?: number;
    userId?: string;
  }): Promise<ExtractResult & { cached: boolean }> {
    const maxChars = clamp(params.maxChars ?? env().RESEARCH_MAX_PAGE_CHARS, 500, 40_000);
    const key = this.cache.key('extract', { url: params.url, maxChars });

    return this.run('extract', key, params.userId, this.registry.extractChain(), async (p) => {
      const result = await p.extract(params.url, maxChars);
      // An extractor that returns nothing has not succeeded; fall through to
      // the next one (that is what the Firecrawl fallback is for).
      if (!result.text.trim()) throw new Error('no readable content');
      return { ...result, cached: false };
    });
  }

  async weather(params: {
    place?: string;
    latitude?: number;
    longitude?: number;
    days: number;
    timezone?: string;
    userId?: string;
    priority?: Priority;
  }): Promise<WeatherReport & { cached: boolean }> {
    const days = clamp(params.days, 1, 16);
    // A 7-day forecast answers every 1–7 day question; one call, not seven.
    const fetchDays = days <= 7 ? 7 : 16;
    const key = this.cache.key('weather', {
      place: params.place ?? '',
      lat: params.latitude ?? '',
      lon: params.longitude ?? '',
      days: fetchDays,
      tz: params.timezone ?? '',
    });

    const report = await this.run(
      'weather',
      key,
      params.userId,
      this.registry.weatherChain(),
      async (p) => ({ ...(await p.forecast({ ...params, days: fetchDays })), cached: false }),
      // A forecast is stale quickly; cache it for minutes, not hours.
      { ttlMinutes: env().RESEARCH_WEATHER_TTL_MINUTES, priority: params.priority },
    );
    return { ...report, days: report.days.slice(0, days) };
  }

  /**
   * Search, then read the most promising pages in full.
   *
   * This exists so a research question costs the agent **one** tool step
   * instead of one search plus N fetches: the model asks once, and gets
   * sources with real content and real citations back. `pages` comes from the
   * effort budget, so Light reads none and Deep reads several.
   */
  async brief(params: {
    q: string;
    limit: number;
    pages: number;
    freshnessDays?: number;
    userId?: string;
  }): Promise<BriefOutcome> {
    const found = await this.search(params);
    const providers = [found.provider];
    const unread: { url: string; reason: string }[] = [];

    const wanted = clamp(params.pages, 0, 5);
    if (!wanted) return { sources: found.sources, providers, unread };

    const sources = [...found.sources];
    // Sequential on purpose: the HTTP layer serialises per host anyway, and
    // reading three pages at once is how a research tool looks like a scraper.
    for (let i = 0; i < sources.length && i < wanted; i++) {
      try {
        const page = await this.fetchPage({ url: sources[i].url, userId: params.userId });
        sources[i] = {
          ...sources[i],
          title: sources[i].title || page.title || sources[i].url,
          publisher: sources[i].publisher ?? page.publisher,
          published_at: sources[i].published_at ?? page.published_at,
          content: page.text,
        };
        if (!providers.includes(page.provider)) providers.push(page.provider);
      } catch (err) {
        unread.push({
          url: sources[i].url,
          reason: err instanceof FetchRefused ? err.reason : shortMessage(err),
        });
      }
    }

    return { sources, providers, unread };
  }

  // ---- healing ------------------------------------------------------------

  /**
   * Sanitise, run the waterfall, and if every tier came back empty, broaden
   * the query once and run it again. A chain that *failed* (threw) is not
   * healed: a broader query cannot fix a provider that is down.
   */
  private async withHealing(
    raw: string,
    attempt: (q: string) => Promise<SearchOutcome>,
  ): Promise<SearchOutcome> {
    const q = sanitizeQuery(raw) || raw;
    const first = await attempt(q);
    const annotate = (o: SearchOutcome, used: string): SearchOutcome =>
      used.trim().toLowerCase() === raw.trim().toLowerCase() ? o : { ...o, query_used: used };

    if (first.sources.length) return annotate(first, q);

    const healed = healQuery(q);
    if (!healed) return annotate(first, q);

    this.logger.log(`no results for "${q}" — healing to "${healed}"`);
    try {
      const second = await attempt(healed);
      if (second.sources.length) return { ...second, query_used: healed, healed_from: raw };
    } catch (err) {
      this.logger.warn(`healed query "${healed}" failed — ${shortMessage(err)}`);
    }
    return annotate(first, q);
  }

  // ---- cache + chain ----------------------------------------------------

  /**
   * Try the cache, then each provider in turn.
   *
   * Usage is recorded for every attempt, including cache hits (as
   * `cached: true`), because "how often did we actually call out?" is the
   * question a quota readout has to answer.
   *
   * Requests that cannot succeed are never made:
   *   - an identical lookup already in flight is joined, not repeated;
   *   - a recent "nothing found" is remembered for EMPTY_TTL_MS;
   *   - a provider in cooldown (429, rejected key, suspended account) or out
   *     of daily quota is skipped without a request.
   */
  private run<P extends { id: string; quota?: { host: string; perDay: number } }, T extends RunResult>(
    kind: ProviderKind,
    cacheKey: string,
    userId: string | undefined,
    chain: P[],
    attempt: (provider: P) => Promise<T>,
    options: RunOptions<T> = {},
  ): Promise<T> {
    const flight = `${kind}:${cacheKey}`;
    const joined = this.inflight.get(flight);
    if (joined) return joined as Promise<T>;

    const pending = this.runOnce(kind, cacheKey, userId, chain, attempt, options).finally(() =>
      this.inflight.delete(flight),
    );
    this.inflight.set(flight, pending);
    return pending;
  }

  private async runOnce<
    P extends { id: string; quota?: { host: string; perDay: number } },
    T extends RunResult,
  >(
    kind: ProviderKind,
    cacheKey: string,
    userId: string | undefined,
    chain: P[],
    attempt: (provider: P) => Promise<T>,
    options: RunOptions<T>,
  ): Promise<T> {
    const { ttlMinutes, isEmpty, pickEmpty, priority = 'user' } = options;
    // Chains that share a kind but not providers (search vs. direct answers)
    // keep separate "down" memos, so one failing cannot block the other.
    const memo = options.memoKey ?? kind;

    if (!chain.length) {
      throw new NoProvider(
        `No ${kind} provider is configured. Tell the user plainly that this ` +
          `capability is switched off rather than guessing an answer.`,
      );
    }

    // A chain that just failed completely is not retried: see
    // CHAIN_FAILURE_TTL_MS. The cache is still consulted first, because a
    // cached answer is valid whether or not the providers are reachable.
    const down = this.chainDown.get(memo);
    const stillDown = down && Date.now() - down.at < CHAIN_FAILURE_TTL_MS;

    const cached = await this.cache.get<T>(cacheKey);
    if (cached) {
      void this.cache.record({
        provider: (cached as { provider?: string }).provider ?? 'cache',
        kind,
        ok: true,
        cached: true,
        durationMs: 0,
        userId,
      });
      return { ...cached, cached: true };
    }

    const empty = this.empties.get(cacheKey);
    if (empty && Date.now() - empty.at < EMPTY_TTL_MS) {
      return { ...(empty.value as T), cached: true };
    }

    if (stillDown && down) {
      throw new Error(
        `${kind} is unavailable: ${down.reason}. ` +
          `Do not retry this turn — it will fail the same way. Tell the user ` +
          `plainly that you could not look it up, and answer with what you have.`,
      );
    }

    const failures: string[] = [];
    const empties: T[] = [];
    let attempted = 0;

    for (const provider of chain) {
      // Known to fail right now: skip it without spending a request.
      const cooling = this.health.blocked(provider.id);
      if (cooling) {
        failures.push(`${provider.id} (skipped: ${cooling.reason})`);
        continue;
      }
      const spent = quotaExhausted(
        provider.quota,
        priority,
        provider.quota ? requestsToday(provider.quota.host) : 0,
      );
      if (spent) {
        failures.push(`${provider.id} (skipped: ${spent})`);
        continue;
      }

      attempted += 1;
      const started = Date.now();
      try {
        const result = await attempt(provider);
        this.chainDown.delete(memo);
        this.health.success(provider.id);

        if (isEmpty?.(result)) {
          // Reachable, but nothing to say: try the next tier. Recorded as ok
          // (the provider worked) with a note, so a quota readout stays true.
          failures.push(`${provider.id} (no results)`);
          empties.push(result);
          await this.cache.record({
            provider: provider.id,
            kind,
            ok: true,
            durationMs: Date.now() - started,
            error: 'empty',
            userId,
          });
          continue;
        }

        await this.cache.record({
          provider: provider.id,
          kind,
          ok: true,
          durationMs: Date.now() - started,
          userId,
        });
        await this.cache.put({
          cacheKey,
          kind,
          provider: provider.id,
          payload: result,
          ttlMinutes,
        });
        return failures.length ? { ...result, failed_over: [...failures] } : result;
      } catch (err) {
        const reason = err instanceof FetchRefused ? `${err.reason}: ${err.message}` : shortMessage(err);
        failures.push(`${provider.id} (${reason})`);
        const cooldown = this.health.failure(provider.id, reason);
        this.logger.warn(
          `${kind} provider ${provider.id} failed — ${reason}` +
            (cooldown ? ` (skipping it for ${Math.round((cooldown.until - Date.now()) / 60_000)} min)` : ''),
        );
        await this.cache.record({
          provider: provider.id,
          kind,
          ok: false,
          durationMs: Date.now() - started,
          error: reason,
          userId,
        });
      }
    }

    // Every tier that answered had nothing. That is an answer — "nothing
    // found" — not an outage: no memo, no cache, no throw. It is remembered
    // briefly in memory so the same dead question is not re-run every pass.
    if (empties.length) {
      const chosen = { ...(pickEmpty ? pickEmpty(empties) : empties[0]), failed_over: [...failures] };
      this.empties.set(cacheKey, { at: Date.now(), value: chosen });
      if (this.empties.size > 300) this.empties.delete(this.empties.keys().next().value as string);
      return chosen;
    }

    const reason = failures.join('; ');
    // Only real failures mark the chain down; a chain that was merely all
    // skipped (cooldowns, quotas) reopens on its own as those expire.
    if (attempted) this.chainDown.set(memo, { at: Date.now(), reason });
    throw new Error(
      `Every ${kind} provider failed: ${reason}. ` +
        `Do not retry this turn — the same call will fail again. Say plainly ` +
        `that you could not look it up, and answer with what you already have.`,
    );
  }
}

interface RunResult {
  provider?: string;
  cached: boolean;
  failed_over?: string[];
}

interface RunOptions<T> {
  ttlMinutes?: number;
  /** An answer that is no answer: fail over to the next tier. */
  isEmpty?: (result: T) => boolean;
  /** Which empty answer to return when every tier was empty. First by default. */
  pickEmpty?: (empties: T[]) => T;
  priority?: Priority;
  /** Separate "chain down" memo for a chain that shares a kind with another. */
  memoKey?: string;
}

/** Results asked of a provider per lookup; callers slice their own limit. */
const PAGE = 10;

/** How long "nothing found" is remembered before the providers are asked again. */
const EMPTY_TTL_MS = 10 * 60_000;

/**
 * Recency windows in a few fixed sizes, so the morning brief (1 day), the
 * Pulse (2 days) and the chat (7 days) asking about one topic share ONE
 * lookup, filtered to each exact window afterwards. A week is the smallest
 * bucket because providers answer newest first: a 7-day page already holds
 * the newest day's stories. Exported for tests.
 */
export function bucketDays(days?: number): number | undefined {
  if (days === undefined || !Number.isFinite(days)) return undefined;
  for (const size of [7, 30, 90]) if (days <= size) return size;
  return 365;
}

/** Articles inside the window. Undated ones are kept: no date is not "old". Exported for tests. */
export function withinDays(sources: SourceDoc[], days?: number, now = Date.now()): SourceDoc[] {
  if (days === undefined) return sources;
  const cutoff = now - days * 86_400_000;
  return sources.filter(s=>!!s.published_at&&Date.parse(s.published_at)>=cutoff&&Date.parse(s.published_at)<=now);
}

/** A fixtures window at cacheable precision: from to the hour, to to the day. Exported for tests. */
export function fixtureWindow(from?: string, to?: string): { from?: string; to?: string } {
  const hour = 3_600_000;
  const day = 86_400_000;
  const f = from ? Date.parse(from) : Number.NaN;
  const t = to ? Date.parse(to) : Number.NaN;
  return {
    from: Number.isFinite(f) ? new Date(Math.floor(f / hour) * hour).toISOString() : undefined,
    to: Number.isFinite(t) ? new Date(Math.ceil(t / day) * day - 1).toISOString() : undefined,
  };
}

const clamp = (n: number, min: number, max: number): number =>
  Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : min;

/**
 * Same page from two engines is one source. First occurrence wins.
 *
 * Two passes: the same URL (tracking parameters, `www` and trailing slashes
 * ignored), then the same *story* — a wire report syndicated to five sites,
 * or one headline re-punctuated, is one source however many URLs it has
 * (`sameStory`). Each survivor gets a stable `id`.
 *
 * Exported for tests: metasearch and chain fallback both produce duplicates,
 * and a duplicated source is a citation that looks like corroboration.
 */
export function dedupe(sources: SourceDoc[]): SourceDoc[] {
  const seen = new Set<string>();
  const out: SourceDoc[] = [];

  for (const source of sources) {
    let key = source.url;
    try {
      const url = new URL(source.url);
      // Tracking parameters make the same page look like several.
      for (const param of [...url.searchParams.keys()]) {
        if (/^(utm_|fbclid|gclid|ref|ref_src|igshid)/i.test(param)) url.searchParams.delete(param);
      }
      key = `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search}`;
    } catch {
      // Not a parseable URL: fall back to the raw string.
    }
    if (seen.has(key)) continue;
    if (out.some((kept) => sameStory(kept.title, source.title))) continue;
    seen.add(key);
    out.push({ ...source, id: source.id ?? articleId(source.url, source.title) });
  }

  return out;
}

/** Does the article's title or summary contain any of the terms, as words? Exported for tests. */
export function mentionsAny(source: Pick<SourceDoc, 'title' | 'snippet'>, terms: string[]): boolean {
  const hay = ` ${`${source.title} ${source.snippet ?? ''}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return terms.some((t) => hay.includes(` ${t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `));
}

const shortMessage = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).slice(0, 200);
