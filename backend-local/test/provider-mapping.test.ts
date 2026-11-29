import { describe, it, expect } from 'vitest';
import { currentsDate, mapCurrents } from '../src/research/providers/currents.provider';
import { mapNewsApi } from '../src/research/providers/newsapi.provider';
import { parseGoogleNews } from '../src/research/providers/google-news.provider';
import { apiErrors, datesToRead, toFixture } from '../src/research/providers/apisports.provider';
import { mapDetails, mapListItem } from '../src/research/providers/tmdb.provider';

/**
 * The new providers' normalisation, against response shapes captured from the
 * live APIs (trimmed). Each one invents its own date format and its own way
 * of saying "nothing here", and none of that may leak above the provider.
 */

const AT = '2026-11-29T10:00:00.000Z';

describe('Currents', () => {
  it('reads its non-ISO timestamp', () => {
    expect(currentsDate('2026-11-29 08:04:21 +0000')).toBe('2026-11-29T08:04:21.000Z');
    expect(currentsDate('2026-11-29 13:34:21 +0530')).toBe('2026-11-29T08:04:21.000Z');
    expect(currentsDate('soon')).toBeUndefined();
  });

  it('maps articles, keeps the image, drops a "None" image and a non-http url', () => {
    const out = mapCurrents(
      {
        status: 'ok',
        news: [
          {
            title: 'England wins the toss and bats first',
            description: 'SYDNEY (AP) — England skipper Harry Brook won the toss.',
            url: 'https://www.winnipegfreepress.com/a',
            image: 'https://img.example.com/1.jpg',
            published: '2026-11-29 08:04:21 +0000',
          },
          { title: 'No image', url: 'https://bbc.co.uk/b', image: 'None', published: '' },
          { title: 'Bad url', url: 'javascript:alert(1)' },
        ],
      },
      AT,
      'currents',
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      publisher: 'winnipegfreepress.com',
      image_url: 'https://img.example.com/1.jpg',
      published_at: '2026-11-29T08:04:21.000Z',
      provider: 'currents',
    });
    expect(out[1].image_url).toBeUndefined();
  });
});

describe('NewsAPI', () => {
  it('maps articles and drops withdrawn "[Removed]" rows', () => {
    const out = mapNewsApi(
      {
        status: 'ok',
        articles: [
          {
            source: { id: 'the-times-of-india', name: 'The Times of India' },
            title: 'Rohit Sharma on fatherhood',
            description: '<p>Cricketer Rohit Sharma reflected…</p>',
            url: 'https://timesofindia.indiatimes.com/x',
            urlToImage: 'https://static.toiimg.com/1.jpg',
            publishedAt: '2026-11-28T09:42:22Z',
          },
          { source: { name: '[Removed]' }, title: '[Removed]', url: 'https://removed.com' },
        ],
      },
      AT,
      'newsapi',
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      publisher: 'The Times of India',
      snippet: 'Cricketer Rohit Sharma reflected…',
      published_at: '2026-11-28T09:42:22.000Z',
    });
  });
});

describe('Google News RSS', () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>How India slipped into deep trouble in Christchurch - Rediff.com</title>
      <link>https://news.google.com/rss/articles/CBMiAAA?oc=5</link>
      <pubDate>Sun, 29 Nov 2026 07:00:00 GMT</pubDate>
      <description>&lt;a href="x"&gt;How India slipped into deep trouble&lt;/a&gt;</description>
      <source url="https://www.rediff.com">Rediff.com</source></item>
    <item><title>Bumrah rested for the Australia tour - ESPNcricinfo</title>
      <link>https://news.google.com/rss/articles/CBMiBBB?oc=5</link>
      <pubDate>Sun, 29 Nov 2026 09:30:00 GMT</pubDate>
      <source url="https://www.espncricinfo.com">ESPNcricinfo</source></item>
    <item><title></title><link>https://news.google.com/x</link></item>
  </channel></rss>`;

  it('strips the publisher suffix, uses <source>, and sorts newest first', () => {
    const out = parseGoogleNews(xml, AT, 'google-news');
    expect(out.map((s) => s.title)).toEqual([
      'Bumrah rested for the Australia tour',
      'How India slipped into deep trouble in Christchurch',
    ]);
    expect(out[1].publisher).toBe('Rediff.com');
    expect(out[1].published_at).toBe('2026-11-29T07:00:00.000Z');
    // The description only repeated the title: no snippet.
    expect(out[1].snippet).toBeUndefined();
  });
});

describe('API-Sports', () => {
  it('reads a plan refusal from the errors field instead of calling it empty', () => {
    expect(apiErrors({ plan: 'Free plans do not have access to this season, try from 2022 to 2024.' })).toMatch(
      /Free plans/,
    );
    expect(apiErrors([])).toBe('');
    expect(apiErrors(undefined)).toBe('');
  });

  it('reads at most a few days around today, clipped to the window', () => {
    const now = Date.parse('2026-11-29T12:00:00Z');
    expect(datesToRead(now, now + 30 * 864e5, now)).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
    expect(datesToRead(now - 5 * 864e5, now, now)).toEqual(['2026-11-28', '2026-11-29']);
  });

  it('maps a live fixture with its score and minute', () => {
    const f = toFixture(
      {
        fixture: {
          id: 1,
          date: '2026-11-29T09:30:00+00:00',
          venue: { name: 'Emirates Stadium', city: 'London' },
          status: { short: '2H', long: 'Second Half', elapsed: 63 },
        },
        league: { name: 'Premier League', country: 'England' },
        teams: { home: { id: 42, name: 'Arsenal' }, away: { id: 49, name: 'Chelsea' } },
        goals: { home: 2, away: 1 },
      },
      'api-sports',
    );
    expect(f).toMatchObject({
      home: 'Arsenal',
      away: 'Chelsea',
      status: "live 63'",
      score: '2-1',
      venue: 'Emirates Stadium, London',
      league: 'Premier League · England',
      starts_at: '2026-11-29T09:30:00.000Z',
    });
  });

  it('shows no score before kickoff', () => {
    const f = toFixture(
      { fixture: { date: '2026-11-30T15:00:00+00:00', status: { short: 'NS' } }, goals: { home: null, away: null } },
      'api-sports',
    );
    expect(f.status).toBe('scheduled');
    expect(f.score).toBeUndefined();
  });
});

describe('TMDB', () => {
  it('maps a multi-search row and drops people', () => {
    expect(mapListItem({ id: 9, media_type: 'person', name: 'Someone' }, undefined, 'tmdb')).toBeNull();
    expect(
      mapListItem(
        { id: 438631, media_type: 'movie', title: 'Dune', release_date: '2021-10-22', vote_average: 7.786, vote_count: 12000, poster_path: '/p.jpg' },
        undefined,
        'tmdb',
      ),
    ).toMatchObject({
      type: 'movie',
      title: 'Dune',
      rating: 7.8,
      poster_url: 'https://image.tmdb.org/t/p/w342/p.jpg',
      url: 'https://www.themoviedb.org/movie/438631',
    });
  });

  it('picks where-to-watch for the requested region only', () => {
    const item = mapDetails(
      {
        id: 1396,
        name: 'Breaking Bad',
        first_air_date: '2008-01-20',
        number_of_seasons: 5,
        genres: [{ name: 'Drama' }, { name: 'Crime' }],
        'watch/providers': {
          results: {
            IN: { link: 'https://www.themoviedb.org/tv/1396/watch?locale=IN', flatrate: [{ provider_name: 'Netflix' }, { provider_name: 'Netflix' }] },
            US: { flatrate: [{ provider_name: 'Hulu' }] },
          },
        },
      },
      'tv',
      'in',
      'tmdb',
    );
    expect(item.watch).toEqual({
      region: 'IN',
      stream: ['Netflix'],
      rent: [],
      buy: [],
      link: 'https://www.themoviedb.org/tv/1396/watch?locale=IN',
    });
    expect(item.genres).toEqual(['Drama', 'Crime']);
    expect(item.seasons).toBe(5);
  });
});
