import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import {
  BACKGROUND_QUOTA_SHARE,
  ProviderHealth,
  cooldownFor,
  quotaExhausted,
  recordRequest,
  requestsToday,
  resetRequestCounts,
} from '../src/research/provider-health';
import { ResearchService, bucketDays, fixtureWindow, withinDays } from '../src/research/research.service';
import type { NewsQuery, SourceDoc } from '../src/research/provider.types';

/**
 * Efficient API use: every test here counts provider calls, because the
 * point of each mechanism is a request that is no longer made.
 */

beforeAll(() => {
  Object.assign(process.env, {
    CORS_ORIGINS: 'http://localhost',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_xxxxxxxxxxxxxxxxxxxx',
    SUPABASE_SECRET_KEY: 'sb_secret_xxxxxxxxxxxxxxxxxxxxxxxxx',
    INTERNAL_SERVICE_TOKEN: 'x'.repeat(40),
    GROQ_API_KEY: 'test-key-123456',
  });
});
beforeEach(() => resetRequestCounts());

/** A cache that really caches, so normalised keys can be seen to share. */
const realCache = () => {
  const store = new Map<string, unknown>();
  return {
    store,
    key: (kind: string, parts: Record<string, unknown>) => `${kind}:${JSON.stringify(parts)}`,
    get: vi.fn(async (k: string) => (store.get(k) as never) ?? null),
    put: vi.fn(async (p: { cacheKey: string; payload: unknown }) => void store.set(p.cacheKey, p.payload)),
    record: vi.fn(async () => undefined),
  };
};

type NewsFn = (q: NewsQuery) => Promise<SourceDoc[]>;
const HEADLINES = [
  'Arsenal beat Chelsea in a tense London derby',
  'Saka signs a new long-term contract extension',
  'Injury blow as Odegaard ruled out for three weeks',
  'Arteta praises academy graduates after cup win',
];
const article = (n: number, daysAgo = 0): SourceDoc => ({
  title: HEADLINES[n % HEADLINES.length],
  url: `https://site${n}.com/a`,
  published_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  fetched_at: 'now',
  provider: 'p',
});
const newsService = (providers: { id: string; news: NewsFn; quota?: { host: string; perDay: number } }[]) => {
  const cache = realCache();
  const registry = { chain: () => providers, newsChain: () => providers };
  return { cache, service: new ResearchService(registry as never, cache as never) };
};

describe('circuit breaker', () => {
  it('classifies failures by what they say about the next call', () => {
    expect(cooldownFor('api-sports refused: Your account is suspended', 1)?.reason).toBe('access refused');
    expect(cooldownFor('http_status: 401 from newsapi.org', 1)?.ms).toBe(6 * 3_600_000);
    expect(cooldownFor('http_status: 429 from api.open-meteo.com', 1)?.reason).toBe('rate-limited');
    // One timeout is noise; two in a row is a pattern.
    expect(cooldownFor('timeout: wttr.in', 1)).toBeNull();
    expect(cooldownFor('timeout: wttr.in', 2)?.reason).toBe('unreachable');
    // A plan restriction is about that request, not the provider.
    expect(cooldownFor('api-sports refused: Free plans do not have access to this season', 1)).toBeNull();
    expect(cooldownFor('bad_json', 1)).toBeNull();
  });

  it('opens on failure, expires on time, closes on success', () => {
    let now = 0;
    const health = new ProviderHealth(() => now);
    health.failure('newsapi', 'http_status: 429');
    expect(health.blocked('newsapi')?.reason).toBe('rate-limited');
    now = 5 * 60_000 + 1;
    expect(health.blocked('newsapi')).toBeNull();
    health.failure('x', 'timeout');
    health.success('x');
    health.failure('x', 'timeout');
    expect(health.blocked('x')).toBeNull(); // the streak was reset by the success
  });

  it('a rate-limited provider is skipped on the next lookup — no request made', async () => {
    const limited = vi.fn<NewsFn>(async () => {
      throw new Error('http_status: 429 from newsapi.org');
    });
    const google = vi.fn<NewsFn>(async () => [article(1)]);
    const { service } = newsService([
      { id: 'newsapi', news: limited },
      { id: 'google-news', news: google },
    ]);

    await service.news({ q: 'arsenal', limit: 3 });
    const second = await service.news({ q: 'chelsea', limit: 3 });

    expect(limited).toHaveBeenCalledTimes(1);
    expect(second.failed_over).toEqual(['newsapi (skipped: rate-limited)']);
    expect(second.provider).toBe('google-news');
  });

  it('a suspended provider is called once, not on every question', async () => {
    const dead = vi.fn<NewsFn>(async () => {
      throw new Error('Your account is suspended');
    });
    const { service } = newsService([{ id: 'only', news: dead }]);
    await expect(service.news({ q: 'a', limit: 3 })).rejects.toThrow(/Every news provider failed/);
    await expect(service.news({ q: 'b', limit: 3 })).rejects.toThrow();
    await expect(service.news({ q: 'c', limit: 3 })).rejects.toThrow();
    expect(dead).toHaveBeenCalledTimes(1);
  });
});

describe('daily quotas', () => {
  it('counts requests per host per UTC day', () => {
    const t = Date.parse('2026-11-29T23:59:00Z');
    recordRequest('NewsAPI.org', t);
    recordRequest('newsapi.org', t);
    expect(requestsToday('newsapi.org', t)).toBe(2);
    expect(requestsToday('newsapi.org', t + 2 * 60_000)).toBe(0); // next day
  });

  it('keeps the last 30% for the user', () => {
    const quota = { host: 'newsapi.org', perDay: 100 };
    const reserve = Math.floor(100 * BACKGROUND_QUOTA_SHARE);
    expect(quotaExhausted(quota, 'background', reserve - 1)).toBeNull();
    expect(quotaExhausted(quota, 'background', reserve)).toMatch(/reserved for your questions/);
    expect(quotaExhausted(quota, 'user', reserve)).toBeNull();
    expect(quotaExhausted(quota, 'user', 100)).toMatch(/daily quota used/);
    expect(quotaExhausted(undefined, 'background', 10_000)).toBeNull();
  });

  it('the Pulse skips a nearly-spent provider; the user still gets it', async () => {
    const quota = { host: 'newsapi.org', perDay: 10 };
    for (let i = 0; i < 7; i++) recordRequest('newsapi.org');
    const newsapi = vi.fn<NewsFn>(async () => [article(1)]);
    const google = vi.fn<NewsFn>(async () => [article(2)]);
    const { service } = newsService([
      { id: 'newsapi', news: newsapi, quota },
      { id: 'google-news', news: google },
    ]);

    const background = await service.news({ q: 'topic one', limit: 3, priority: 'background' });
    expect(background.provider).toBe('google-news');
    expect(newsapi).not.toHaveBeenCalled();

    const user = await service.news({ q: 'topic two', limit: 3 });
    expect(user.provider).toBe('newsapi');
  });
});

describe('fewer duplicate calls', () => {
  it('joins an identical lookup already in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = vi.fn<NewsFn>(async () => {
      await gate;
      return [article(1)];
    });
    const { service } = newsService([{ id: 'currents', news: slow }]);

    const a = service.news({ q: 'india cricket', limit: 3 });
    const b = service.news({ q: 'india cricket', limit: 3 });
    release();
    await Promise.all([a, b]);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('remembers "nothing found" instead of re-running the whole waterfall', async () => {
    const empty = vi.fn<NewsFn>(async () => []);
    const { service } = newsService([{ id: 'currents', news: empty }]);
    await service.news({ q: 'zzqx', limit: 3 });
    const again = await service.news({ q: 'zzqx', limit: 3 });
    expect(empty).toHaveBeenCalledTimes(1);
    expect(again.cached).toBe(true);
  });

  it('the chat (limit 5, 7 days) and the Pulse (limit 6, 2 days) share one lookup', async () => {
    const currents = vi.fn<NewsFn>(async () => [article(1, 0), article(2, 1), article(3, 5)]);
    const { service } = newsService([{ id: 'currents', news: currents }]);

    const chat = await service.news({ q: 'arsenal', limit: 5, sinceDays: 7 });
    const pulse = await service.news({ q: 'arsenal', limit: 6, sinceDays: 7, priority: 'background' });
    expect(currents).toHaveBeenCalledTimes(1);
    expect(chat.sources).toHaveLength(3);
    expect(pulse.cached).toBe(true);

    // Narrower windows (the Pulse's 2 days, the brief's 1) are filtered from
    // the same 7-day answer: still one request.
    const two = await service.news({ q: 'arsenal', limit: 6, sinceDays: 2, priority: 'background' });
    const one = await service.news({ q: 'arsenal', limit: 4, sinceDays: 1 });
    expect(two.sources.length).toBe(2);
    expect(one.sources.length).toBe(1);
    expect(currents).toHaveBeenCalledTimes(1);
  });

  it('a fixtures question asked a few minutes later is a cache hit', async () => {
    const fixtures = vi.fn(async () => ({
      fixtures: [{ home: 'Arsenal', away: 'Chelsea', provider: 'p' }],
      resolved: { kind: 'team' as const, name: 'Arsenal', team: 'Arsenal' },
      tried: [],
    }));
    const chain = [{ id: 'thesportsdb', fixtures }];
    const service = new ResearchService(
      { chain: () => chain, sportsChain: () => chain } as never,
      realCache() as never,
    );
    await service.fixtures({ team: 'Arsenal', from: '2026-11-29T10:01:12.345Z', to: '2026-12-29T10:01:12.345Z', limit: 10 });
    await service.fixtures({ team: 'Arsenal', from: '2026-11-29T10:17:40.001Z', to: '2026-12-29T10:17:40.001Z', limit: 5 });
    expect(fixtures).toHaveBeenCalledTimes(1);
  });

  it('one 7-day forecast answers every 1–7 day question', async () => {
    const forecast = vi.fn(async () => ({
      place: 'Jayanagar',
      latitude: 0,
      longitude: 0,
      timezone: 'Asia/Kolkata',
      days: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-0${i + 1}` })),
      provider: 'open-meteo',
      fetched_at: 'now',
    }));
    const chain = [{ id: 'open-meteo', forecast }];
    const service = new ResearchService(
      { chain: () => chain, weatherChain: () => chain } as never,
      realCache() as never,
    );
    const today = await service.weather({ place: 'Jayanagar', days: 1 });
    const week = await service.weather({ place: 'Jayanagar', days: 7 });
    expect(forecast).toHaveBeenCalledTimes(1);
    expect(forecast.mock.calls[0][0]).toMatchObject({ days: 7 });
    expect(today.days).toHaveLength(1);
    expect(week.days).toHaveLength(7);
  });
});

describe('normalisation helpers', () => {
  it('buckets recency windows', () => {
    expect([1, 2, 3, 7, 10, 30, 60, 200].map((d) => bucketDays(d))).toEqual([7, 7, 7, 7, 30, 30, 90, 365]);
    expect(bucketDays(undefined)).toBeUndefined();
  });

  it('excludes undated articles from a recent-news window', () => {
    const now = Date.parse('2026-11-29T12:00:00Z');
    const out = withinDays(
      [
        { title: 'a', url: 'u1', fetched_at: '', provider: '', published_at: '2026-11-28T12:00:00Z' },
        { title: 'b', url: 'u2', fetched_at: '', provider: '', published_at: '2026-11-20T12:00:00Z' },
        { title: 'c', url: 'u3', fetched_at: '', provider: '' },
      ],
      2,
      now,
    );
    expect(out.map((s) => s.title)).toEqual(['a']);
  });

  it('rounds a fixtures window to the hour and the day', () => {
    expect(fixtureWindow('2026-11-29T10:17:40.001Z', '2026-12-29T10:17:40.001Z')).toEqual({
      from: '2026-11-29T10:00:00.000Z',
      to: '2026-12-29T23:59:59.999Z',
    });
    expect(fixtureWindow(undefined, 'garbage')).toEqual({ from: undefined, to: undefined });
  });
});
