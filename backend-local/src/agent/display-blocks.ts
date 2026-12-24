/**
 * Turning a turn's tool results into things the screen can render. Pure.
 *
 * The problem this solves, from a real session: asked for the latest cricket
 * news, the agent replied with an unbroken paragraph containing a team's
 * all-time Test record, ODI record, and T20 record. Everything in it came
 * from a tool result — titles, dates, numbers — and all of it arrived as
 * prose, because prose was the only thing the model had to put it in.
 *
 * The obvious fix is to ask the model for JSON. This does the opposite, for
 * two reasons:
 *
 *  - **The data is already structured.** It came back from a provider as
 *    fields. Asking a model to retype it into JSON spends tokens to make it
 *    *less* reliable, and invites a parse failure that costs the whole reply.
 *  - **A model can invent a citation; a tool result cannot.** Blocks built
 *    from what the tools actually returned cannot show a source that was
 *    never fetched, which is the one guarantee worth having here.
 *
 * So the model keeps writing prose, and is told in the system prompt not to
 * retype what it can see will be rendered. The cards come from here.
 */

export type DisplayBlock =
  | {
      kind: 'sources';
      /** Which capability produced them, so the UI can label honestly. */
      from: string;
      items: {
        title: string;
        url: string;
        publisher?: string;
        published_at?: string;
        published_at_local?: string;
        fetched_at_local?: string;
        snippet?: string;
      }[];
    }
  | {
      kind: 'fixtures';
      from: string;
      /** What the name was taken to mean. Absent when it did not resolve. */
      resolved?: { kind: string; name: string; team: string; sport?: string };
      items: {
        home: string;
        away: string;
        starts_at?: string;
        starts_at_local?: string;
        format?: string;
        source_url?: string;
        /** No confirmed kickoff; the UI must not render midnight as a time. */
        time_unknown?: boolean;
        venue?: string;
        status?: string;
        score?: string;
        league?: string;
      }[];
    }
  | {
      kind: 'weather';
      from: string;
      place: string;
      timezone?: string;
      now?: { temperature_c?: number; summary?: string; wind_kph?: number };
      days: {
        date: string;
        min_c?: number;
        max_c?: number;
        precipitation_chance?: number;
        summary?: string;
      }[];
    }
  | {
      kind: 'media';
      from: string;
      items: {
        id: number;
        type: 'movie' | 'tv';
        title: string;
        released?: string;
        /** 0..10 audience score. */
        rating?: number;
        overview?: string;
        genres?: string[];
        poster_url?: string;
        url: string;
        watch?: { region: string; stream: string[]; rent: string[]; buy: string[]; link?: string };
      }[];
    };

/** One tool result, as the executor saw it. */
export interface ToolOutput {
  name: string;
  /** The JSON string handed back to the model. */
  content: string;
}

/** Keep a card readable: beyond this it is a database dump, not an answer. */
const MAX_ITEMS = 6;

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

/**
 * A URL a card may render as a link or an image: http(s) only, and parseable.
 * Every URL here came from a third party (a news API, an RSS feed, TMDB), so
 * `javascript:`, `data:` and anything else that is not a web address is
 * dropped at this boundary, whatever the provider promised.
 */
export const safeUrl = (v: unknown): string | undefined => {
  const raw = str(v);
  if (!raw || raw.length > 2048) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
};
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

function parse(content: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(content);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    // Tool results are JSON by construction, but an error string is a
    // perfectly ordinary result and is simply not renderable.
    return null;
  }
}

const rows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? (value.filter((v) => v && typeof v === 'object') as Record<string, unknown>[]) : [];

/**
 * Build the renderable blocks for one turn.
 *
 * Only capabilities whose output has a genuine shape are handled; everything
 * else stays prose, which is the right default. A capability that returns
 * nothing worth showing produces no block rather than an empty card.
 */
export function buildBlocks(outputs: readonly ToolOutput[]): DisplayBlock[] {
  const blocks: DisplayBlock[] = [];

  for (const output of outputs) {
    const data = parse(output.content);
    if (!data) continue;

    switch (output.name) {
      case 'web_search':
      case 'news_search': {
        const items = rows(data.sources ?? data.articles)
          .map((s) => ({
            title: str(s.title) ?? '',
            url: safeUrl(s.url) ?? '',
            publisher: str(s.publisher),
            published_at: str(s.published_at),
            published_at_local: str(s.published_at_local),
            fetched_at_local: str(s.fetched_at_local),
            snippet: str(s.snippet)?.slice(0, 220),
          }))
          .filter((s) => s.title && s.url)
          .slice(0, MAX_ITEMS);
        if (items.length) blocks.push({ kind: 'sources', from: output.name, items });
        break;
      }

      case 'fetch_page': {
        const url = safeUrl(data.url);
        const title = str(data.title);
        if (url) {
          blocks.push({
            kind: 'sources',
            from: output.name,
            items: [
              {
                title: title ?? url,
                url,
                publisher: str(data.publisher),
                published_at: str(data.published_at),
              },
            ],
          });
        }
        break;
      }

      case 'search_media': {
        const items = rows(data.items)
          .map((m) => {
            const watch = m.watch as Record<string, unknown> | undefined;
            const names = (v: unknown) =>
              Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 6) : [];
            return {
              id: num(m.id) ?? 0,
              type: (m.type === 'tv' ? 'tv' : 'movie') as 'movie' | 'tv',
              title: str(m.title) ?? '',
              released: str(m.released),
              rating: num(m.rating),
              overview: str(m.overview)?.slice(0, 220),
              genres: names(m.genres).slice(0, 3),
              poster_url: safeUrl(m.poster_url),
              url: safeUrl(m.url) ?? '',
              watch: watch
                ? {
                    region: str(watch.region) ?? '',
                    stream: names(watch.stream),
                    rent: names(watch.rent),
                    buy: names(watch.buy),
                    link: safeUrl(watch.link),
                  }
                : undefined,
            };
          })
          .filter((m) => m.title && m.url)
          .slice(0, MAX_ITEMS);
        if (items.length) blocks.push({ kind: 'media', from: output.name, items });
        break;
      }

      case 'sports_fixtures': {
        // When the fixtures providers had nothing, the skill looked at the
        // news instead; those are sources like any other.
        const news = data.news as Record<string, unknown> | undefined;
        const web = data.web as Record<string, unknown> | undefined;
        const articles = [...rows(web?.sources), ...rows(news?.articles)]
          .map((s) => ({
            title: str(s.title) ?? '',
            url: safeUrl(s.url) ?? '',
            publisher: str(s.publisher),
            published_at: str(s.published_at),
            published_at_local: str(s.published_at_local),
            fetched_at_local: str(s.fetched_at_local),
            snippet: str(s.snippet)?.slice(0, 220),
          }))
          .filter((s) => s.title && s.url)
          // The same page can come back from both the answer and the news.
          .filter((s, i, all) => all.findIndex((t) => t.url === s.url) === i)
          .slice(0, MAX_ITEMS);
        if (articles.length) blocks.push({ kind: 'sources', from: output.name, items: articles });

        const items = rows(data.fixtures)
          .map((f) => ({
            home: str(f.home) ?? '',
            away: str(f.away) ?? '',
            starts_at: str(f.starts_at),
            starts_at_local: str(f.starts_at_local),
            format: str(f.format),
            source_url: safeUrl(f.source_url),
            time_unknown: f.time_unknown === true,
            venue: str(f.venue),
            status: str(f.status),
            score: str(f.score),
            league: str(f.league),
          }))
          .filter((f) => f.home && f.away)
          .slice(0, MAX_ITEMS);

        if (items.length) {
          const resolved = data.resolved as Record<string, unknown> | undefined;
          blocks.push({
            kind: 'fixtures',
            from: output.name,
            resolved:
              resolved && str(resolved.team)
                ? {
                    kind: str(resolved.kind) ?? 'team',
                    name: str(resolved.name) ?? '',
                    team: str(resolved.team) ?? '',
                    sport: str(resolved.sport),
                  }
                : undefined,
            items,
          });
        }
        break;
      }

      case 'get_weather': {
        const place = str(data.place);
        const days = rows(data.days)
          .map((d) => ({
            date: str(d.date) ?? '',
            min_c: num(d.min_c),
            max_c: num(d.max_c),
            precipitation_chance: num(d.precipitation_chance),
            summary: str(d.summary),
          }))
          .filter((d) => d.date)
          .slice(0, 7);

        if (place && days.length) {
          const current = data.now as Record<string, unknown> | undefined;
          blocks.push({
            kind: 'weather',
            from: output.name,
            place,
            timezone: str(data.timezone),
            now: current
              ? {
                  temperature_c: num(current.temperature_c),
                  summary: str(current.summary),
                  wind_kph: num(current.wind_kph),
                }
              : undefined,
            days,
          });
        }
        break;
      }

      default:
        // Everything else is prose. Most results are a confirmation or a
        // short list the model says better in a sentence than a card does.
        break;
    }
  }

  return blocks;
}

/**
 * What the model is told about the blocks, so it stops retyping them.
 *
 * Without this the user sees the same five headlines twice — once as cards
 * and once paraphrased in the paragraph above them.
 */
export function blocksNote(blocks: readonly DisplayBlock[]): string {
  if (!blocks.length) return '';

  const described = blocks.map((block) => {
    switch (block.kind) {
      case 'sources':
        return `${block.items.length} source(s) with their titles, links and dates`;
      case 'fixtures':
        return `${block.items.length} fixture(s) with teams, dates and venues`;
      case 'weather':
        return `the forecast for ${block.place}`;
      case 'media':
        return `${block.items.length} title(s) with ratings, release dates and where to watch`;
    }
  });

  return [
    'ALREADY ON SCREEN (do not repeat it)',
    `The app is showing the user, as cards beneath your reply: ${described.join('; ')}.`,
    'So do not list them, do not paraphrase them one by one, and do not restate dates or',
    'links they can already see. Give the takeaway in a sentence or two — what it means,',
    'what stands out, what you would do about it — and stop.',
  ].join('\n');
}
