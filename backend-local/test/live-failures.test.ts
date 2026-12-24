import { describe, it, expect, vi, beforeAll } from 'vitest';
import { mapWttr } from '../src/research/providers/wttr.provider';
import { pickPlace } from '../src/research/providers/openmeteo.provider';
import { discoverParams } from '../src/research/providers/tmdb.provider';
import { languageCode } from '../src/research/languages';
import { ResearchService } from '../src/research/research.service';
import { failedSummary, forPeople } from '../src/skills/receipt-text';
import { SKILLS } from '../src/skills/definitions';
import { buildBlocks } from '../src/agent/display-blocks';

/**
 * The three failures from the first day on the phone (2026-11-29), each
 * pinned down:
 *
 *  1. "What is the weather in Jayanagar?" — Open-Meteo answered 429 (Render's
 *     shared IP) and it was the only weather provider.
 *  2. "Next Indian football match" — no fixtures, news cards shown, and the
 *     reply still said "I couldn't find any information".
 *  3. "Latest released Kannada movie" — answered from Wikipedia, because the
 *     media skill could not browse releases by language.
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

const cacheStub = () => ({
  key: (kind: string, parts: Record<string, unknown>) => `${kind}:${JSON.stringify(parts)}`,
  get: vi.fn(async () => null),
  put: vi.fn(async () => undefined),
  record: vi.fn(async () => undefined),
});

describe('1. weather survives an Open-Meteo 429', () => {
  it('falls through to wttr.in', async () => {
    const wttr = {
      id: 'wttr',
      forecast: vi.fn(async () => ({
        place: 'Jayanagar',
        latitude: 12.93,
        longitude: 77.58,
        timezone: 'Asia/Kolkata',
        days: [{ date: '2026-11-29', max_c: 28 }],
        provider: 'wttr',
        fetched_at: 'now',
      })),
    };
    const chain = [
      { id: 'open-meteo', forecast: async () => { throw new Error('http_status: 429 from api.open-meteo.com'); } },
      wttr,
    ];
    const service = new ResearchService(
      { chain: () => chain, weatherChain: () => chain } as never,
      cacheStub() as never,
    );

    const report = await service.weather({ place: 'Jayanagar', days: 3 });
    expect(report.provider).toBe('wttr');
    expect(wttr.forecast).toHaveBeenCalledTimes(1);
  });

  it('maps a wttr.in j1 response', () => {
    const report = mapWttr(
      {
        current_condition: [{ temp_C: '24', windspeedKmph: '11', precipMM: '0.0', weatherDesc: [{ value: 'Partly cloudy' }] }],
        nearest_area: [{ areaName: [{ value: 'Jayanagar' }], region: [{ value: 'Karnataka' }], country: [{ value: 'India' }], latitude: '12.930', longitude: '77.583' }],
        weather: [
          {
            date: '2026-11-29',
            maxtempC: '28',
            mintempC: '18',
            hourly: [
              { chanceofrain: '10', precipMM: '0.0', windspeedKmph: '8', weatherDesc: [{ value: 'Sunny' }] },
              { chanceofrain: '60', precipMM: '1.2', windspeedKmph: '14', weatherDesc: [{ value: 'Patchy rain nearby' }] },
              { chanceofrain: '20', precipMM: '0.3', windspeedKmph: '9', weatherDesc: [{ value: 'Cloudy' }] },
            ],
          },
          { date: '2026-11-30', maxtempC: '27', mintempC: '17', hourly: [] },
        ],
      },
      { place: 'Jayanagar', days: 1, timezone: 'Asia/Kolkata' },
      'wttr',
    );
    expect(report.now).toEqual({ temperature_c: 24, wind_kph: 11, precipitation_mm: 0, summary: 'partly cloudy' });
    expect(report.days).toEqual([
      {
        date: '2026-11-29',
        min_c: 18,
        max_c: 28,
        precipitation_mm: 1.5,
        precipitation_chance: 60,
        wind_kph: 14,
        summary: 'patchy rain nearby',
      },
    ]);
    expect(report.latitude).toBeCloseTo(12.93);
  });

  it('refuses an empty wttr.in answer rather than reporting nothing as weather', () => {
    expect(() => mapWttr({}, { place: 'x', days: 3 }, 'wttr')).toThrow(/no forecast/);
  });

  it('prefers the namesake in the home country when geocoding', () => {
    const results = [
      { name: 'Jayanagar', country_code: 'NP' },
      { name: 'Jayanagar', country_code: 'IN', admin1: 'Karnataka' },
    ];
    expect(pickPlace(results, 'IN')?.country_code).toBe('IN');
    expect(pickPlace([{ name: 'Paris', country_code: 'FR' }], 'IN')?.name).toBe('Paris');
  });
});

describe('2. sports answers from the news when there is no fixture list', () => {
  const sports = SKILLS.find((s) => s.name === 'sports_fixtures')!;
  const article = { title: 'India to face Bangladesh in Asian Cup qualifier on Dec 4', url: 'https://ndtv.com/a', publisher: 'NDTV', fetched_at: 'now', provider: 'currents' };
  const ctx = (fixtures: () => Promise<unknown>, news: () => Promise<unknown>) => ({
    user: { id: 'u1', token: 't' },
    now: new Date('2026-11-29T10:00:00Z'),
    timezone: 'Asia/Kolkata',
    research: { available: () => true, canAnswer: () => false, fixtures, news: vi.fn(news) },
  });

  it('when every fixtures provider throws, it still answers from the news', async () => {
    const c = ctx(
      async () => { throw new Error('Every sports provider failed: api-sports (suspended). Do not retry this turn'); },
      async () => ({ provider: 'currents', sources: [article] }),
    );
    const out = (await sports.run({ team: 'India', sport: 'Football' }, c as never)) as Record<string, unknown>;
    expect(out.found).toBe(true);
    expect(out.answer_from).toBe('news');
    expect(String(out.note)).toMatch(/Do NOT say you could not find anything/);
    expect(c.research.news.mock.calls[0][0]).toMatchObject({ q: 'India Football', sinceDays: 7 });
    expect(c.research.news.mock.calls[0][0].mustMention).toContain('football');
    // ...and the card shows the articles.
    const blocks = buildBlocks([{ name: 'sports_fixtures', content: JSON.stringify(out) }]);
    expect(blocks[0]).toMatchObject({ kind: 'sources' });
  });

  it('with fixtures, returns them and does not spend a news lookup', async () => {
    const c = ctx(
      async () => ({ fixtures: [{ home: 'India', away: 'Bangladesh', provider: 'thesportsdb' }], resolved: { kind: 'team', name: 'India', team: 'India' }, tried: [], provider: 'thesportsdb', cached: false }),
      async () => ({ provider: 'currents', sources: [article] }),
    );
    const out = (await sports.run({ team: 'India', sport: 'Football' }, c as never)) as Record<string, unknown>;
    expect(out.fixture_count).toBe(1);
    expect(c.research.news).not.toHaveBeenCalled();
  });

  it('with neither, says so honestly', async () => {
    const c = ctx(
      async () => ({ fixtures: [], resolved: { kind: 'team', name: 'India', team: 'India' }, tried: [], provider: 'x', cached: false }),
      async () => ({ provider: 'currents', sources: [] }),
    );
    const out = (await sports.run({ team: 'India', sport: 'Football' }, c as never)) as Record<string, unknown>;
    expect(out.found).toBe(false);
    expect(String(out.note)).toMatch(/nothing listed/);
  });
});

describe('relevance in the waterfall', () => {
  it('fails over when a tier answers off-topic (cricket for a football question)', async () => {
    const off = { title: 'India fight back on Day 3 of the Test', url: 'https://a.com/1', fetched_at: 'now', provider: 'currents' };
    const on = { title: 'India held by Bangladesh in AFC Asian Cup qualifier', url: 'https://b.com/2', snippet: 'Football: the Blue Tigers…', fetched_at: 'now', provider: 'newsapi' };
    const chain = [
      { id: 'currents', news: async () => [off] },
      { id: 'newsapi', news: async () => [on] },
    ];
    const service = new ResearchService({ chain: () => chain, newsChain: () => chain } as never, cacheStub() as never);
    const out = await service.news({ q: 'India Football', limit: 5, mustMention: ['football', 'afc'] });
    expect(out.provider).toBe('newsapi');
    expect(out.failed_over).toEqual(['currents (no results)']);
  });
});

describe('3. films by language', () => {
  it('maps language names to codes', () => {
    expect(languageCode('Kannada')).toBe('kn');
    expect(languageCode('sandalwood')).toBe('kn');
    expect(languageCode('TAMIL')).toBe('ta');
    expect(languageCode('hi')).toBe('hi');
    expect(languageCode('Klingon')).toBeUndefined();
  });

  it('asks TMDB for released theatrical films, newest first', () => {
    const p = discoverParams('movie', { originalLanguage: 'kn', region: 'IN', language: 'en' }, new Date('2026-11-29T10:00:00Z'));
    expect(p).toMatchObject({
      with_original_language: 'kn',
      sort_by: 'primary_release_date.desc',
      'primary_release_date.lte': '2026-11-29',
      with_release_type: '2|3',
      region: 'IN',
    });
  });

  it('upcoming and popular windows', () => {
    const now = new Date('2026-11-29T10:00:00Z');
    expect(discoverParams('movie', { sort: 'upcoming', region: 'IN', language: 'en' }, now)).toMatchObject({
      sort_by: 'primary_release_date.asc',
      'primary_release_date.gte': '2026-11-30',
    });
    expect(discoverParams('tv', { sort: 'popular', region: 'IN', language: 'en' }, now)).toMatchObject({
      sort_by: 'popularity.desc',
      'first_air_date.gte': '2026-08-31',
    });
  });

  it('the skill picks discover from "language" alone and rejects an unknown one', async () => {
    const media = SKILLS.find((s) => s.name === 'search_media')!;
    const research = { available: () => true, media: vi.fn(async () => ({ items: [], provider: 'tmdb', fetched_at: 'now', cached: false })) };
    const out = (await media.run({ language: 'Kannada' }, { user: { id: 'u' }, research } as never)) as Record<string, unknown>;
    expect(out.mode).toBe('discover');
    expect(research.media.mock.calls[0][0]).toMatchObject({ mode: 'discover', originalLanguage: 'kn' });
    await expect(media.run({ language: 'Klingon' }, { user: { id: 'u' }, research } as never)).rejects.toThrow(/Unknown language/);
  });
});

describe('receipt cards speak to people, not to the model', () => {
  it('drops the steering and translates the reason', () => {
    expect(
      forPeople(
        'Every weather provider failed: open-meteo (http_status: 429 from api.open-meteo.com). ' +
          'Do not retry this turn — the same call will fail again. Say plainly that you could not look it up.',
      ),
    ).toBe('Every weather provider failed: open-meteo (rate-limited)');
    expect(forPeople('newsapi (http_status: 401 from newsapi.org)')).toBe('newsapi (access refused)');
    expect(forPeople('wttr (timeout: wttr.in: aborted)')).toBe('wttr (timed out)');
    expect(forPeople('')).toBe('It did not work this time');
  });

  it('titles a failed receipt in plain words', () => {
    expect(failedSummary('get_weather')).toBe("Couldn't get the weather");
    expect(failedSummary('create_event')).toBe("Couldn't add the event");
  });
});
