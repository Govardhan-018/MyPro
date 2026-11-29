import { env } from '../../config/env';
import type { ResearchHttpService } from '../http.service';
import type {
  AnswerQuery,
  AnswerResult,
  NewsProvider,
  NewsQuery,
  SearchProvider,
  SearchQuery,
  SourceDoc,
} from '../provider.types';

/**
 * Tavily — search built for LLM use: ranked results with clean extracts, a
 * news mode, and an optional short **answer** synthesised from the results.
 *
 * Three uses, one key (`TAVILY_API_KEY`):
 *   - `tavily`       first tier of web search;
 *   - `tavily-news`  a news tier (topic "news"), after Currents and NewsAPI;
 *   - `answer()`     a direct answer with its sources — what the sports skill
 *                    asks when no fixture list exists ("when is India's next
 *                    football match?"), because the answer usually sits on a
 *                    fixtures page that no headline repeats.
 *
 * Auth is the documented Bearer header, so the key never travels in a body
 * that could be logged. The free tier is ~1,000 credits a month; a basic
 * search is one credit, so both providers declare one shared quota of 30 a
 * day on the host (the background reserve keeps a third of it for you).
 */

const ENDPOINT = 'https://api.tavily.com/search';
const QUOTA = { host: 'api.tavily.com', perDay: 30 };

interface TavilyResponse {
  answer?: string | null;
  results?: {
    title?: string;
    url?: string;
    content?: string;
    score?: number;
    published_date?: string;
  }[];
}

export interface TavilyRequest {
  query: string;
  topic: 'general' | 'news';
  max_results: number;
  search_depth: 'basic';
  include_answer: boolean | 'basic';
  include_raw_content: false;
  time_range?: 'day' | 'week' | 'month' | 'year';
  country?: string;
}

/** Shared call. Exported pieces are pure and tested. */
async function call(http: ResearchHttpService, body: TavilyRequest): Promise<TavilyResponse> {
  return http.fetchJson<TavilyResponse>(ENDPOINT, {
    json: body,
    headers: { authorization: `Bearer ${env().TAVILY_API_KEY}` },
    accept: 'application/json',
    api: true,
    timeoutMs: env().RESEARCH_API_TIMEOUT_MS + 3_000,
  });
}

/** Build the request body. Exported for tests. */
export function tavilyRequest(params: {
  q: string;
  topic: 'general' | 'news';
  limit: number;
  days?: number;
  answer?: boolean;
  country?: string;
}): TavilyRequest {
  const body: TavilyRequest = {
    query: params.q.slice(0, 400),
    topic: params.topic,
    max_results: Math.min(Math.max(params.limit, 1), 10),
    search_depth: 'basic',
    include_answer: params.answer ? 'basic' : false,
    include_raw_content: false,
  };
  const range = timeRange(params.days);
  if (range) body.time_range = range;
  // Country boosting is only accepted for general search.
  const country = params.topic === 'general' ? countryName(params.country) : undefined;
  if (country) body.country = country;
  return body;
}

/** Map Tavily results. Exported for tests. */
export function mapTavily(data: TavilyResponse, provider: string, fetchedAt: string): SourceDoc[] {
  return (data.results ?? [])
    .filter((r) => r.url && r.title && /^https?:\/\//i.test(r.url))
    .map((r) => ({
      title: (r.title as string).trim().slice(0, 300),
      url: r.url as string,
      publisher: hostOf(r.url as string),
      snippet: r.content?.replace(/\s+/g, ' ').trim().slice(0, 600) || undefined,
      published_at: isoOrUndefined(r.published_date),
      fetched_at: fetchedAt,
      provider,
      score: typeof r.score === 'number' ? r.score : undefined,
    }));
}

export class TavilyProvider implements SearchProvider {
  readonly id = 'tavily';
  readonly kind = 'search' as const;
  readonly free = false;
  readonly note = 'LLM-shaped web search with direct answers. Free tier: ~1,000 credits/month.';
  readonly quota = QUOTA;

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return Boolean(env().TAVILY_API_KEY);
  }

  async search(query: SearchQuery): Promise<SourceDoc[]> {
    const data = await call(
      this.http,
      tavilyRequest({
        q: query.q,
        topic: 'general',
        limit: query.limit,
        days: query.freshnessDays,
        country: env().DEFAULT_NEWS_COUNTRY,
      }),
    );
    return mapTavily(data, this.id, new Date().toISOString()).slice(0, query.limit);
  }

  /** A short synthesised answer plus the sources it came from. */
  async answer(query: AnswerQuery): Promise<AnswerResult> {
    const data = await call(
      this.http,
      tavilyRequest({
        q: query.q,
        topic: query.news ? 'news' : 'general',
        limit: query.limit,
        days: query.freshnessDays,
        answer: true,
        country: env().DEFAULT_NEWS_COUNTRY,
      }),
    );
    const answer = typeof data.answer === 'string' ? data.answer.trim().slice(0, 1_200) : '';
    return {
      answer: answer || undefined,
      sources: mapTavily(data, this.id, new Date().toISOString()).slice(0, query.limit),
      provider: this.id,
    };
  }
}

export class TavilyNewsProvider implements NewsProvider {
  readonly id = 'tavily-news';
  readonly kind = 'news' as const;
  readonly free = false;
  readonly note = 'Tavily in news mode: dated articles for specific questions. Shares the Tavily quota.';
  readonly quota = QUOTA;

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return Boolean(env().TAVILY_API_KEY);
  }

  async news(query: NewsQuery): Promise<SourceDoc[]> {
    // Tavily needs a query; a bare topic becomes one.
    const q = query.q ?? (query.topic ? `${query.topic} news` : undefined);
    if (!q) return [];
    const data = await call(
      this.http,
      tavilyRequest({ q, topic: 'news', limit: query.limit, days: query.sinceDays }),
    );
    return mapTavily(data, this.id, new Date().toISOString())
      .sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? ''))
      .slice(0, query.limit);
  }
}

/** Tavily's recency buckets. */
function timeRange(days?: number): TavilyRequest['time_range'] {
  if (!days) return undefined;
  if (days <= 1) return 'day';
  if (days <= 7) return 'week';
  if (days <= 31) return 'month';
  return 'year';
}

/** Tavily boosts by country NAME, lowercase. Unknown codes send nothing. */
function countryName(code?: string): string | undefined {
  const names: Record<string, string> = {
    IN: 'india', US: 'united states', GB: 'united kingdom', AU: 'australia', CA: 'canada',
    NZ: 'new zealand', SG: 'singapore', AE: 'united arab emirates', DE: 'germany', FR: 'france',
  };
  return code ? names[code.toUpperCase()] : undefined;
}

/** A date we cannot parse is dropped: a wrong date would be cited as fact. */
function isoOrUndefined(value?: string): string | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}
