import { env } from '../../config/env';
import type { ResearchHttpService } from '../http.service';
import type { NewsProvider, NewsQuery, SourceDoc } from '../provider.types';

/**
 * NewsAPI.org — the second news tier.
 *
 * Broad publisher coverage and clean metadata. The free developer plan is
 * 100 requests a day with articles delayed about a day, which is why it backs
 * Currents up rather than leading: it is the better archive, not the fresher
 * wire.
 *
 * The key travels in the `X-Api-Key` header, never the query string, so it
 * cannot end up in a log line that prints a URL.
 */
export class NewsApiProvider implements NewsProvider {
  readonly id = 'newsapi';
  readonly kind = 'news' as const;
  readonly free = false;
  readonly note = 'Broad publisher index. Free developer key: 100 requests/day, ~24h delay.';
  readonly quota = { host: 'newsapi.org', perDay: 100 };

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return Boolean(env().NEWS_API_KEY);
  }

  async news(query: NewsQuery): Promise<SourceDoc[]> {
    const config = env();
    const headers = { 'x-api-key': config.NEWS_API_KEY as string };
    const pageSize = Math.min(Math.max(query.limit * 2, 10), 50);

    const data = query.q
      ? await this.http.fetchJson<NewsApiResponse>('https://newsapi.org/v2/everything', {
          query: {
            q: query.q,
            // Title and description only: matching the body is how a search
            // for "cricket" returned a diplomatic visit that mentioned it once.
            searchIn: 'title,description',
            language: config.DEFAULT_NEWS_LANGUAGE,
            sortBy: 'publishedAt',
            from: query.sinceDays
              ? new Date(Date.now() - query.sinceDays * 86_400_000).toISOString().slice(0, 10)
              : undefined,
            pageSize,
          },
          headers,
          accept: 'application/json',
          api: true,
          timeoutMs: config.RESEARCH_API_TIMEOUT_MS,
        })
      : await this.http.fetchJson<NewsApiResponse>('https://newsapi.org/v2/top-headlines', {
          query: {
            country: config.DEFAULT_NEWS_COUNTRY.toLowerCase(),
            category: category(query.topic),
            pageSize,
          },
          headers,
          accept: 'application/json',
          api: true,
          timeoutMs: config.RESEARCH_API_TIMEOUT_MS,
        });

    if (data.status && data.status !== 'ok') {
      throw new Error(`newsapi: ${data.code ?? data.status}${data.message ? ` — ${data.message}` : ''}`);
    }

    return mapNewsApi(data, new Date().toISOString(), this.id).slice(0, query.limit);
  }
}

export interface NewsApiResponse {
  status?: string;
  code?: string;
  message?: string;
  articles?: {
    source?: { id?: string | null; name?: string | null };
    title?: string | null;
    description?: string | null;
    url?: string | null;
    urlToImage?: string | null;
    publishedAt?: string | null;
  }[];
}

/** Map a NewsAPI response to SourceDocs. Exported for tests. */
export function mapNewsApi(data: NewsApiResponse, fetchedAt: string, provider: string): SourceDoc[] {
  return (data.articles ?? [])
    .filter((a) => a.title && a.url && /^https?:\/\//i.test(a.url))
    // Withdrawn articles stay in the index as literal "[Removed]" rows.
    .filter((a) => a.title !== '[Removed]' && !/removed\.com$/i.test(hostOf(a.url as string) ?? ''))
    .map((a) => {
      const parsed = a.publishedAt ? Date.parse(a.publishedAt) : Number.NaN;
      return {
        title: (a.title as string).trim().slice(0, 300),
        url: a.url as string,
        publisher: a.source?.name?.trim() || hostOf(a.url as string),
        snippet: a.description?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600) || undefined,
        published_at: Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined,
        image_url: a.urlToImage && /^https:\/\//i.test(a.urlToImage) ? a.urlToImage : undefined,
        fetched_at: fetchedAt,
        provider,
      };
    });
}

function category(topic?: string): string | undefined {
  if (!topic) return undefined;
  const map: Record<string, string> = {
    business: 'business',
    technology: 'technology',
    sport: 'sports',
    sports: 'sports',
    science: 'science',
    health: 'health',
    world: 'general',
    politics: 'general',
  };
  return map[topic.toLowerCase()];
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}
