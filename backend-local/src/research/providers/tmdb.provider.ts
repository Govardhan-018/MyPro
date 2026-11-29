import { env } from '../../config/env';
import type { ResearchHttpService } from '../http.service';
import type {
  MediaItem,
  MediaProvider,
  MediaQuery,
  MediaResult,
  MediaType,
} from '../provider.types';

/**
 * TMDB — movies and TV: search, trending, details, ratings, and where to
 * watch in the user's region.
 *
 * Auth prefers the v4 read access token (`Authorization: Bearer`), which keeps
 * the credential out of URLs; the v3 `api_key` query parameter is used only
 * when no token is configured.
 *
 * A search enriches its top hit with details and watch providers (one more
 * request), because "is X any good and where can I watch it" is the question
 * nearly every movie lookup is really asking.
 *
 * TMDB's terms require attribution, and its watch-provider data comes from
 * JustWatch, which must be credited too — hence `watch.link`, TMDB's own
 * where-to-watch page, carried on every item that has it.
 */

const BASE = 'https://api.themoviedb.org/3';
const IMAGE_BASE = 'https://image.tmdb.org/t/p/w342';
const SITE = 'https://www.themoviedb.org';

interface TmdbListItem {
  id?: number;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  vote_count?: number;
  overview?: string;
  poster_path?: string | null;
  popularity?: number;
}

interface TmdbDetails extends TmdbListItem {
  genres?: { name?: string }[];
  runtime?: number | null;
  episode_run_time?: number[];
  number_of_seasons?: number;
  status?: string;
  'watch/providers'?: {
    results?: Record<
      string,
      {
        link?: string;
        flatrate?: { provider_name?: string }[];
        rent?: { provider_name?: string }[];
        buy?: { provider_name?: string }[];
      }
    >;
  };
}

export class TmdbProvider implements MediaProvider {
  readonly id = 'tmdb';
  readonly kind = 'media' as const;
  readonly free = false;
  readonly note = 'Movies and TV: search, trending, ratings, where to watch. Free API key.';

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return Boolean(env().TMDB_ACCESS_TOKEN || env().TMDB_API_KEY);
  }

  async media(query: MediaQuery): Promise<MediaResult> {
    const fetched = new Date().toISOString();
    const language = `${query.language}-${query.region}`;

    if (query.mode === 'details') {
      if (!query.id || !query.type) throw new Error('details needs an id and a type');
      const item = await this.details(query.type, query.id, query.region, language);
      return { items: [item], provider: this.id, fetched_at: fetched };
    }

    let list: TmdbListItem[];
    if (query.mode === 'discover') {
      const type = query.type ?? 'movie';
      const data = await this.get<{ results?: TmdbListItem[] }>(
        `/discover/${type}`,
        discoverParams(type, query, new Date()),
      );
      // A listing with no poster is usually a stub entry; it makes a poor answer.
      list = (data.results ?? []).filter((r) => r.poster_path);
    } else if (query.mode === 'trending') {
      const data = await this.get<{ results?: TmdbListItem[] }>(
        `/trending/${query.type ?? 'all'}/week`,
        { language },
      );
      list = data.results ?? [];
    } else {
      if (!query.q) throw new Error('search needs a title');
      const path = query.type ? `/search/${query.type}` : '/search/multi';
      const data = await this.get<{ results?: TmdbListItem[] }>(path, {
        query: query.q,
        language,
        region: query.region,
        include_adult: 'false',
      });
      list = data.results ?? [];
    }

    const items = list
      // Discover rows carry no media_type: the type asked for is the type.
      .map((raw) => mapListItem(raw, query.mode === 'discover' ? (query.type ?? 'movie') : query.type, this.id))
      .filter((item): item is MediaItem => item !== null)
      .slice(0, query.limit);

    // Enrich the best match: ratings alone rarely answer the question.
    if (query.mode === 'search' && items.length) {
      try {
        items[0] = await this.details(items[0].type, items[0].id, query.region, language);
      } catch {
        // The list result is still a correct answer; details are a bonus.
      }
    }

    return { items, provider: this.id, fetched_at: fetched };
  }

  private async details(
    type: MediaType,
    id: number,
    region: string,
    language: string,
  ): Promise<MediaItem> {
    const data = await this.get<TmdbDetails>(`/${type}/${id}`, {
      language,
      append_to_response: 'watch/providers',
    });
    return mapDetails(data, type, region, this.id);
  }

  private get<T>(path: string, query: Record<string, string>): Promise<T> {
    const config = env();
    const token = config.TMDB_ACCESS_TOKEN;
    return this.http.fetchJson<T>(`${BASE}${path}`, {
      query: token ? query : { ...query, api_key: config.TMDB_API_KEY as string },
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      accept: 'application/json',
      api: true,
      timeoutMs: config.RESEARCH_API_TIMEOUT_MS,
    });
  }
}

/**
 * Query parameters for a discover call. Exported for tests.
 *
 * "Latest" means already released, newest first — and for films, theatrical
 * releases in the region (release types 2|3), which filters out the festival
 * shorts and stub entries that otherwise crowd the top of the list.
 */
export function discoverParams(
  type: MediaType,
  query: Pick<MediaQuery, 'originalLanguage' | 'sort' | 'region' | 'language'>,
  now: Date,
): Record<string, string> {
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const dateField = type === 'movie' ? 'primary_release_date' : 'first_air_date';
  const params: Record<string, string> = {
    language: `${query.language}-${query.region}`,
    include_adult: 'false',
  };
  if (query.originalLanguage) params.with_original_language = query.originalLanguage;
  if (type === 'movie') params.region = query.region;

  switch (query.sort ?? 'latest') {
    case 'upcoming':
      params.sort_by = `${dateField}.asc`;
      params[`${dateField}.gte`] = day(1);
      params[`${dateField}.lte`] = day(120);
      break;
    case 'popular':
      params.sort_by = 'popularity.desc';
      params[`${dateField}.gte`] = day(-90);
      params[`${dateField}.lte`] = day(0);
      break;
    default:
      params.sort_by = `${dateField}.desc`;
      params[`${dateField}.lte`] = day(0);
      if (type === 'movie') params.with_release_type = '2|3';
  }
  return params;
}

/** Map a search/trending row. People and unknown types are dropped. Exported for tests. */
export function mapListItem(
  raw: TmdbListItem,
  forced: MediaType | undefined,
  provider: string,
): MediaItem | null {
  const type = (forced ?? raw.media_type) as MediaType | undefined;
  if (type !== 'movie' && type !== 'tv') return null;
  const title = raw.title ?? raw.name;
  if (!raw.id || !title) return null;

  return {
    id: raw.id,
    type,
    title,
    released: (raw.release_date ?? raw.first_air_date) || undefined,
    rating: typeof raw.vote_average === 'number' && raw.vote_count ? round1(raw.vote_average) : undefined,
    votes: raw.vote_count || undefined,
    overview: raw.overview?.trim().slice(0, 500) || undefined,
    // A path, never a URL: anything but "/name.ext" is not trusted into an src.
    poster_url:
      raw.poster_path && /^\/[\w-]+\.(jpg|jpeg|png|webp)$/i.test(raw.poster_path)
        ? `${IMAGE_BASE}${raw.poster_path}`
        : undefined,
    url: `${SITE}/${type}/${raw.id}`,
    provider,
  };
}

/** Map a details response, watch providers for one region. Exported for tests. */
export function mapDetails(
  raw: TmdbDetails,
  type: MediaType,
  region: string,
  provider: string,
): MediaItem {
  const base = mapListItem(raw, type, provider) ?? {
    id: raw.id ?? 0,
    type,
    title: raw.title ?? raw.name ?? 'Untitled',
    url: `${SITE}/${type}/${raw.id ?? ''}`,
    provider,
  };

  const where = raw['watch/providers']?.results?.[region.toUpperCase()];
  const names = (list?: { provider_name?: string }[]) =>
    [...new Set((list ?? []).map((p) => p.provider_name).filter((n): n is string => Boolean(n)))];

  return {
    ...base,
    genres: raw.genres?.map((g) => g.name).filter((n): n is string => Boolean(n)),
    runtime_minutes: raw.runtime || raw.episode_run_time?.[0] || undefined,
    seasons: raw.number_of_seasons || undefined,
    status: raw.status || undefined,
    watch: where
      ? {
          region: region.toUpperCase(),
          stream: names(where.flatrate),
          rent: names(where.rent),
          buy: names(where.buy),
          link: where.link,
        }
      : { region: region.toUpperCase(), stream: [], rent: [], buy: [] },
  };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
