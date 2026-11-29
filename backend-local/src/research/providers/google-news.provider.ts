import { env } from '../../config/env';
import type { ResearchHttpService } from '../http.service';
import type { NewsProvider, NewsQuery, SourceDoc } from '../provider.types';
import { attr, decode, strip, tag, xmlBlocks } from './rss.provider';

/**
 * Google News RSS — the keyless floor under the paid news tiers.
 *
 * No key, no quota, searchable, and regional (`hl`/`gl`/`ceid` follow
 * DEFAULT_NEWS_COUNTRY / DEFAULT_NEWS_LANGUAGE). It is what keeps news working
 * when Currents and NewsAPI have both spent their day.
 *
 * Two quirks, both handled here so nothing above sees them:
 *   - Links are Google redirect URLs, not the publisher's. They open the
 *     article in a browser, which is all a citation card needs, but they are
 *     not worth fetching server-side.
 *   - The publisher is appended to every title ("… - Rediff.com") and given
 *     again in a `<source>` element. The suffix is removed and the element
 *     used, so the publisher is never shown twice.
 *
 * The feed is licensed for personal feed-reader use, which is exactly what a
 * single-user assistant is.
 */
export class GoogleNewsProvider implements NewsProvider {
  readonly id = 'google-news';
  readonly kind = 'news' as const;
  readonly free = true;
  readonly note = 'Google News RSS search. No key, no quota; links go via news.google.com.';

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return env().GOOGLE_NEWS_RSS_ENABLED;
  }

  async news(query: NewsQuery): Promise<SourceDoc[]> {
    const config = env();
    const country = config.DEFAULT_NEWS_COUNTRY;
    const language = config.DEFAULT_NEWS_LANGUAGE;
    const locale = {
      hl: `${language}-${country}`,
      gl: country,
      ceid: `${country}:${language}`,
    };

    let url: string;
    let q: string | undefined;
    if (query.q) {
      url = 'https://news.google.com/rss/search';
      // `when:Nd` is Google's own recency operator.
      q = query.sinceDays ? `${query.q} when:${Math.min(query.sinceDays, 30)}d` : query.q;
    } else if (section(query.topic)) {
      url = `https://news.google.com/rss/headlines/section/topic/${section(query.topic)}`;
    } else {
      url = 'https://news.google.com/rss';
    }

    const res = await this.http.fetchText(url, {
      query: { q, ...locale },
      accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
      maxBytes: 1_500_000,
      timeoutMs: config.RESEARCH_API_TIMEOUT_MS,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`${res.status} from news.google.com`);
    }

    return parseGoogleNews(res.body, new Date().toISOString(), this.id).slice(0, query.limit);
  }
}

/** Parse a Google News RSS document. Exported for tests. */
export function parseGoogleNews(xml: string, fetchedAt: string, provider: string): SourceDoc[] {
  const items = xmlBlocks(xml, 'item', 100);
  const out: SourceDoc[] = [];

  for (const item of items) {
    const rawTitle = decode(tag(item, 'title'));
    const link = decode(tag(item, 'link'));
    if (!rawTitle || !/^https?:\/\//i.test(link)) continue;

    const publisher = decode(tag(item, 'source')) || undefined;
    const publisherUrl = attr(item, 'source', 'url') || undefined;

    // "Headline - Publisher": drop the suffix when it is the publisher.
    let title = rawTitle;
    if (publisher && title.endsWith(` - ${publisher}`)) {
      title = title.slice(0, -(publisher.length + 3)).trim();
    }

    const published = tag(item, 'pubDate');
    const parsed = published ? Date.parse(published) : Number.NaN;

    // The description is an HTML list of related links that, stripped, is
    // usually the title again. Keep it only when it adds something.
    const description = strip(decode(tag(item, 'description')));
    const flat = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const repeatsTitle =
      flat(title).includes(flat(description).slice(0, 60)) || flat(description).startsWith(flat(title).slice(0, 40));
    const snippet = description && !repeatsTitle ? description.slice(0, 400) : undefined;

    out.push({
      title: title.slice(0, 300),
      url: link,
      publisher: publisher ?? hostOf(publisherUrl),
      published_at: Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined,
      snippet,
      fetched_at: fetchedAt,
      provider,
    });
  }

  // Newest first: the feed is relevance-ordered, and for news the newest
  // relevant story is the answer.
  return out.sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? ''));
}

function section(topic?: string): string | undefined {
  if (!topic) return undefined;
  const map: Record<string, string> = {
    world: 'WORLD',
    business: 'BUSINESS',
    technology: 'TECHNOLOGY',
    sport: 'SPORTS',
    sports: 'SPORTS',
    science: 'SCIENCE',
    health: 'HEALTH',
    politics: 'NATION',
  };
  return map[topic.toLowerCase()];
}

function hostOf(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}
