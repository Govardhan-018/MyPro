import { describe, it, expect, vi } from 'vitest';
import { ResearchService } from '../src/research/research.service';
import type { NewsQuery, SourceDoc, SportsResult } from '../src/research/provider.types';

/**
 * The resilient waterfall: Currents → NewsAPI → Google News RSS.
 *
 * Simulates exactly the verification the brief asked for — an invalid
 * Currents key, then NewsAPI down too — plus the parts that are easy to get
 * subtly wrong: an EMPTY answer must fail over like an error does, must not be
 * cached, must not mark the chain down, and must trigger one healing pass.
 */

const AT = '2026-11-29T10:00:00.000Z';

const article = (title: string, url: string, provider: string): SourceDoc => ({
  title,
  url,
  fetched_at: AT,
  provider,
});

const cacheStub = () => ({
  key: (kind: string, parts: Record<string, unknown>) => `${kind}:${JSON.stringify(parts)}`,
  get: vi.fn(async () => null),
  put: vi.fn(async () => undefined),
  record: vi.fn(async () => undefined),
});

type NewsFn = (q: NewsQuery) => Promise<SourceDoc[]>;

const newsService = (providers: { id: string; news: NewsFn }[]) => {
  const cache = cacheStub();
  const registry = { chain: () => providers, newsChain: () => providers };
  return { cache, service: new ResearchService(registry as never, cache as never) };
};

const fail = (message: string): NewsFn => async () => {
  throw new Error(message);
};

describe('the news waterfall', () => {
  it('falls through an invalid Currents key and a rate-limited NewsAPI to Google News', async () => {
    const google = vi.fn<NewsFn>(async () => [
      article('India slump in Christchurch', 'https://news.google.com/rss/articles/1', 'google-news'),
    ]);
    const { service } = newsService([
      { id: 'currents', news: fail('http_status: 401 from api.currentsapi.services') },
      { id: 'newsapi', news: fail('http_status: 429 from newsapi.org') },
      { id: 'google-news', news: google },
    ]);

    const out = await service.news({ q: 'India cricket', limit: 5 });

    expect(out.provider).toBe('google-news');
    expect(out.sources).toHaveLength(1);
    expect(out.failed_over).toEqual([
      'currents (http_status: 401 from api.currentsapi.services)',
      'newsapi (http_status: 429 from newsapi.org)',
    ]);
  });

  it('treats an empty answer as a miss and asks the next tier', async () => {
    const newsapi = vi.fn<NewsFn>(async () => [article('Story', 'https://x.com/a', 'newsapi')]);
    const { service } = newsService([
      { id: 'currents', news: async () => [] },
      { id: 'newsapi', news: newsapi },
    ]);

    const out = await service.news({ q: 'Arsenal', limit: 5 });
    expect(out.provider).toBe('newsapi');
    expect(out.failed_over).toEqual(['currents (no results)']);
  });

  it('sanitises a noisy query before any provider sees it', async () => {
    const currents = vi.fn<NewsFn>(async () => [article('Squad named', 'https://x.com/a', 'currents')]);
    const { service } = newsService([{ id: 'currents', news: currents }]);

    const out = await service.news({
      q: 'latest updates on Indian cricket team squad match today please',
      limit: 5,
    });

    expect(currents.mock.calls[0][0].q).toBe('Indian cricket team squad match');
    expect(out.query_used).toBe('Indian cricket team squad match');
    expect(out.healed_from).toBeUndefined();
  });

  it('heals an over-specific query once when every tier came back empty', async () => {
    const seen: (string | undefined)[] = [];
    const answer: NewsFn = async (q) => {
      seen.push(q.q);
      return q.q === 'Indian cricket' ? [article('India squad named', 'https://x.com/a', 'google-news')] : [];
    };
    const { service, cache } = newsService([
      { id: 'currents', news: answer },
      { id: 'google-news', news: answer },
    ]);

    const out = await service.news({
      q: 'latest updates on Indian cricket team squad match today please',
      limit: 5,
    });

    // Whole waterfall on the sanitised query, then once more on the healed one.
    expect(seen).toEqual([
      'Indian cricket team squad match',
      'Indian cricket team squad match',
      'Indian cricket',
    ]);
    expect(out.sources).toHaveLength(1);
    expect(out.query_used).toBe('Indian cricket');
    expect(out.healed_from).toBe('latest updates on Indian cricket team squad match today please');
    // Only the real answer was cached; "nothing" never is.
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  it('answers "nothing found" without throwing, caching, or marking the chain down', async () => {
    const empty = vi.fn<NewsFn>(async () => []);
    const { service, cache } = newsService([{ id: 'currents', news: empty }]);

    const first = await service.news({ q: 'zzqx', limit: 3 });
    expect(first.sources).toEqual([]);
    expect(cache.put).not.toHaveBeenCalled();

    // Not "down": the next question still reaches the provider.
    await service.news({ q: 'arsenal', limit: 3 });
    expect(empty).toHaveBeenCalledTimes(2);
  });

  it('does not heal when the providers are down — a broader query cannot fix that', async () => {
    const down = vi.fn<NewsFn>(fail('timeout'));
    const { service } = newsService([{ id: 'currents', news: down }]);

    await expect(
      service.news({ q: 'latest updates on Indian cricket team squad match', limit: 3 }),
    ).rejects.toThrow(/Every news provider failed/);
    expect(down).toHaveBeenCalledTimes(1);
  });
});

describe('the sports chain', () => {
  const sportsService = (providers: { id: string; fixtures: () => Promise<SportsResult> }[]) => {
    const cache = cacheStub();
    const registry = { chain: () => providers, sportsChain: () => providers };
    return new ResearchService(registry as never, cache as never);
  };

  it('moves on from API-Sports when it has nothing (cricket), to TheSportsDB', async () => {
    const service = sportsService([
      { id: 'api-sports', fixtures: async () => ({ fixtures: [], resolved: null, tried: ['football only'] }) },
      {
        id: 'thesportsdb',
        fixtures: async () => ({
          fixtures: [{ home: 'India', away: 'Australia', provider: 'thesportsdb' }],
          resolved: { kind: 'team', name: 'India Cricket', team: 'India Cricket', sport: 'Cricket' },
          tried: [],
        }),
      },
    ]);

    const out = await service.fixtures({ team: 'India', sport: 'Cricket', limit: 5 });
    expect(out.provider).toBe('thesportsdb');
    expect(out.fixtures).toHaveLength(1);
  });

  it('when nobody has fixtures, returns the answer that at least recognised the name', async () => {
    const service = sportsService([
      { id: 'api-sports', fixtures: async () => ({ fixtures: [], resolved: null, tried: [] }) },
      {
        id: 'thesportsdb',
        fixtures: async () => ({
          fixtures: [],
          resolved: { kind: 'team', name: 'Arsenal', team: 'Arsenal' },
          tried: [],
        }),
      },
    ]);

    const out = await service.fixtures({ team: 'Arsenal', limit: 5 });
    expect(out.resolved?.team).toBe('Arsenal');
    expect(out.provider).toBe('thesportsdb');
  });
});
