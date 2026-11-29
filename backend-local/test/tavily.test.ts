import { describe, it, expect, vi, beforeAll } from 'vitest';
import { mapTavily, tavilyRequest, TavilyNewsProvider, TavilyProvider } from '../src/research/providers/tavily.provider';
import { ResearchService } from '../src/research/research.service';
import { SKILLS } from '../src/skills/definitions';
import { buildBlocks } from '../src/agent/display-blocks';

/**
 * Tavily: web search, a news tier, and direct answers — the last of which is
 * what finally answers "when is India's next football match?" when no
 * fixtures provider lists it.
 */

beforeAll(() => {
  Object.assign(process.env, {
    CORS_ORIGINS: 'http://localhost',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_xxxxxxxxxxxxxxxxxxxx',
    SUPABASE_SECRET_KEY: 'sb_secret_xxxxxxxxxxxxxxxxxxxxxxxxx',
    INTERNAL_SERVICE_TOKEN: 'x'.repeat(40),
    GROQ_API_KEY: 'test-key-123456',
    TAVILY_API_KEY: 'tvly-TEST-SECRET',
  });
});

const captureHttp = (response: unknown) => {
  const calls: { url: string; options: Record<string, unknown> }[] = [];
  return {
    calls,
    http: { fetchJson: vi.fn(async (url: string, options: Record<string, unknown>) => (calls.push({ url, options }), response)) },
  };
};

describe('the request', () => {
  it('builds documented parameters: recency as time_range, country only for general search', () => {
    expect(tavilyRequest({ q: 'india football', topic: 'general', limit: 5, days: 3, answer: true, country: 'IN' })).toEqual({
      query: 'india football',
      topic: 'general',
      max_results: 5,
      search_depth: 'basic',
      include_answer: 'basic',
      include_raw_content: false,
      time_range: 'week',
      country: 'india',
    });
    const news = tavilyRequest({ q: 'x', topic: 'news', limit: 50, days: 1, country: 'IN' });
    expect(news).toMatchObject({ topic: 'news', max_results: 10, time_range: 'day', include_answer: false });
    expect(news.country).toBeUndefined();
  });

  it('sends the key as a Bearer header, never in the body', async () => {
    const { http, calls } = captureHttp({ results: [] });
    await new TavilyProvider(http as never).search({ q: 'rust', limit: 3 });
    expect(JSON.stringify(calls[0].options.json)).not.toContain('tvly-TEST-SECRET');
    expect((calls[0].options.headers as Record<string, string>).authorization).toBe('Bearer tvly-TEST-SECRET');
    expect(calls[0].options.api).toBe(true);
  });

  it('declares the shared free-tier quota on both providers', () => {
    const http = {} as never;
    expect(new TavilyProvider(http).quota).toEqual({ host: 'api.tavily.com', perDay: 30 });
    expect(new TavilyNewsProvider(http).quota).toEqual(new TavilyProvider(http).quota);
  });
});

describe('the response', () => {
  it('maps results and drops non-web URLs', () => {
    const out = mapTavily(
      {
        results: [
          { title: 'India vs Bangladesh – AFC Asian Cup qualifier', url: 'https://www.the-aiff.com/fixtures', content: 'Kick-off 7:30 PM IST on 4 December…', score: 0.91, published_date: 'Sat, 29 Nov 2026 08:00:00 GMT' },
          { title: 'bad', url: 'javascript:alert(1)' },
        ],
      },
      'tavily',
      'now',
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ publisher: 'the-aiff.com', score: 0.91, published_at: '2026-11-29T08:00:00.000Z' });
  });

  it('answer() returns the synthesised answer with its sources', async () => {
    const { http } = captureHttp({
      answer: 'India play Bangladesh on 4 December 2026 at the Jawaharlal Nehru Stadium.',
      results: [{ title: 'Fixtures', url: 'https://the-aiff.com/f', content: '…' }],
    });
    const out = await new TavilyProvider(http as never).answer({ q: 'india next match', limit: 3 });
    expect(out.answer).toMatch(/4 December/);
    expect(out.sources).toHaveLength(1);
  });

  it('the news tier needs a query and turns a bare topic into one', async () => {
    const { http, calls } = captureHttp({ results: [] });
    await new TavilyNewsProvider(http as never).news({ topic: 'technology', limit: 3 });
    expect((calls[0].options.json as { query: string }).query).toBe('technology news');
  });
});

describe('sports, answered from the web when nothing lists the fixture', () => {
  const sports = SKILLS.find((s) => s.name === 'sports_fixtures')!;

  it('prefers the direct answer, shows its sources, and keeps the news', async () => {
    const answer = vi.fn(async () => ({
      answer: 'India play Bangladesh on 4 December 2026, 7:30 PM IST, in Kochi.',
      provider: 'tavily',
      sources: [{ title: 'Blue Tigers fixtures', url: 'https://the-aiff.com/f', fetched_at: 'now', provider: 'tavily' }],
      cached: false,
    }));
    const ctx = {
      user: { id: 'u' },
      now: new Date('2026-11-29T10:00:00Z'),
      research: {
        available: () => true,
        canAnswer: () => true,
        answer,
        fixtures: async () => ({ fixtures: [], resolved: null, tried: [], provider: 'thesportsdb', cached: false }),
        news: async () => ({ provider: 'currents', sources: [{ title: 'AIFF names squad for Bangladesh clash', url: 'https://ndtv.com/x', fetched_at: 'now', provider: 'currents' }] }),
      },
    };

    const out = (await sports.run({ team: 'India', sport: 'Football' }, ctx as never)) as Record<string, unknown>;
    expect(out.answer_from).toBe('web');
    expect(String(out.note)).toMatch(/Do NOT say you found nothing/);
    expect((answer.mock.calls[0] as unknown as [{ q: string }])[0].q).toMatch(/India Football next match/);

    const [block] = buildBlocks([{ name: 'sports_fixtures', content: JSON.stringify(out) }]);
    expect((block as { items: { url: string }[] }).items.map((i) => i.url)).toEqual([
      'https://the-aiff.com/f',
      'https://ndtv.com/x',
    ]);
  });

  it('the answer goes through the waterfall like everything else (empty fails over)', async () => {
    const chain = [
      { id: 'tavily', answer: async () => ({ answer: undefined, sources: [], provider: 'tavily' }) },
    ];
    const cache = { key: (k: string, p: object) => `${k}:${JSON.stringify(p)}`, get: async () => null, put: async () => undefined, record: async () => undefined };
    const service = new ResearchService({ chain: () => chain, answerChain: () => chain } as never, cache as never);
    const out = await service.answer({ q: 'nothing to see' });
    expect(out.answer).toBeUndefined();
    expect(out.failed_over).toEqual(['tavily (no results)']);
  });
});
