import { env } from '../../config/env';
import type { ResearchHttpService } from '../http.service';
import type { NewsProvider, NewsQuery, SourceDoc } from '../provider.types';

/**
 * Currents — the first news tier.
 *
 * Aggregated, fast to index (minutes, not hours), with real publication times
 * and a lead image on most articles. Keyword search goes to `/search`; a bare
 * topic or nothing at all goes to `/latest-news`.
 *
 * Its own category labels are unreliable (a cricket match report arrives
 * filed under "food"), so they are never surfaced — only used as a request
 * filter, where a wrong label at worst costs recall.
 */
export class CurrentsProvider implements NewsProvider {
  readonly id = 'currents';
  readonly kind = 'news' as const;
  readonly free = false;
  readonly note = 'Aggregated news with images. Free developer key, daily quota.';

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return Boolean(env().CURRENTS_API_KEY);
  }

  async news(query: NewsQuery): Promise<SourceDoc[]> {
    const config = env();
    const since = query.sinceDays
      ? new Date(Date.now() - query.sinceDays * 86_400_000).toISOString()
      : undefined;

    const endpoint = query.q
      ? 'https://api.currentsapi.services/v1/search'
      : 'https://api.currentsapi.services/v1/latest-news';

    const data = await this.http.fetchJson<CurrentsResponse>(endpoint, {
      query: {
        apiKey: config.CURRENTS_API_KEY,
        keywords: query.q,
        category: category(query.topic),
        language: config.DEFAULT_NEWS_LANGUAGE,
        // Country narrows /latest-news usefully; on /search it costs recall
        // for anything happening abroad, so it is only sent without keywords.
        country: query.q ? undefined : config.DEFAULT_NEWS_COUNTRY,
        start_date: query.q ? since : undefined,
        page_size: Math.min(Math.max(query.limit * 2, 10), 50),
      },
      accept: 'application/json',
      api: true,
      timeoutMs: config.RESEARCH_API_TIMEOUT_MS,
    });

    if (data.status && data.status !== 'ok') {
      throw new Error(`currents answered status "${data.status}"`);
    }

    return mapCurrents(data, new Date().toISOString(), this.id).slice(0, query.limit);
  }
}

export interface CurrentsResponse {
  status?: string;
  news?: {
    id?: string;
    title?: string;
    description?: string;
    url?: string;
    author?: string;
    image?: string;
    published?: string;
  }[];
}

/** Map a Currents response to SourceDocs. Exported for tests. */
export function mapCurrents(data: CurrentsResponse, fetchedAt: string, provider: string): SourceDoc[] {
  return (data.news ?? [])
    .filter((n) => n.title && n.url && /^https?:\/\//i.test(n.url))
    .map((n) => ({
      title: (n.title as string).trim().slice(0, 300),
      url: n.url as string,
      publisher: hostOf(n.url as string),
      snippet: n.description?.replace(/\s+/g, ' ').trim().slice(0, 600) || undefined,
      published_at: currentsDate(n.published),
      image_url: n.image && /^https:\/\//i.test(n.image) && n.image !== 'None' ? n.image : undefined,
      fetched_at: fetchedAt,
      provider,
    }));
}

/**
 * Currents writes "2026-11-29 08:04:21 +0000", which is not ISO-8601 and
 * which `Date.parse` reads differently across engines. Normalise explicitly;
 * a date that cannot be read is dropped, never guessed.
 */
export function currentsDate(value?: string): string | undefined {
  if (!value) return undefined;
  const m = value.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*([+-]\d{2}):?(\d{2})$/);
  const iso = m ? `${m[1]}T${m[2]}${m[3]}:${m[4]}` : value;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function category(topic?: string): string | undefined {
  if (!topic) return undefined;
  const map: Record<string, string> = {
    world: 'world',
    business: 'business',
    technology: 'technology',
    sport: 'sports',
    sports: 'sports',
    science: 'science',
    health: 'health',
    politics: 'politics',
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
