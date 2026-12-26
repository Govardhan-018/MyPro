import { SaxesParser } from 'saxes';
import { MAX_AUDIO_BYTES, openPublic, publicPublisherUrl, readPublicText, type PublicRequest } from './podcast-public-http';

export type PodcastIdentity = { videoId: string; title: string; channel: string; creator: string; duration: number };
export type PublisherSource = { feed: string; guid: string; title: string; audioUrl: string; bytes: number | null; duration: number };
type DirectoryShow = { feed: string; title: string; artist: string };
type Feed = { title: string; author: string; entries: PublisherSource[] };
const MAX_FEED = 12_000_000;
const MAX_FEEDS = 5;
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function sameName(a: string, b: string) { return Boolean(a && b && normalize(a) === normalize(b)); }
function names(identity: PodcastIdentity) { return [identity.channel, identity.creator].filter(Boolean); }
export function directoryCandidates(json: unknown, identity: PodcastIdentity): DirectoryShow[] {
  if (!json || typeof json !== 'object' || !Array.isArray((json as {results?: unknown}).results)) return [];
  const found = new Map<string, DirectoryShow>();
  for (const result of (json as {results: unknown[]}).results.slice(0, 40)) {
    if (!result || typeof result !== 'object') continue;
    const r = result as Record<string, unknown>;
    if (r.kind !== 'podcast' || typeof r.feedUrl !== 'string' || typeof r.artistName !== 'string' ||
        typeof (r.collectionName ?? r.trackName) !== 'string') continue;
    const artist = r.artistName, title = String(r.collectionName ?? r.trackName);
    if (!names(identity).some(n => sameName(n, artist) || sameName(n, title))) continue;
    try {
      const feed = publicPublisherUrl(r.feedUrl).href;
      // No Apple preview/episode audio URLs; this is only a directory feed.
      found.set(feed, { feed, title, artist });
    } catch { /* ignore non-public or incompatible feed */ }
  }
  return [...found.values()];
}

function seconds(raw: string) {
  const parts = raw.trim().split(':');
  if (!parts.every(v => /^\d+$/.test(v))) return 0;
  const n = parts.reduce((a, b) => a * 60 + Number(b), 0);
  return Number.isSafeInteger(n) && n < 100_000 ? n : 0;
}

/** Streaming XML parser; no DTD, external entities or nested lookalike items.
 * Only an RSS channel's own direct audio enclosure can become a candidate. */
export function parsePublisherFeed(xml: string, feed: string): Feed {
  if (xml.length > MAX_FEED) throw new Error('RSS feed too large');
  const document: Feed = { title: '', author: '', entries: [] };
  const path: string[] = [];
  let current: { title: string; guid: string; duration: string; enclosures: { url: string; type: string; length: string }[] } | null = null;
  let field: string | null = null, value = '', seenChannel = false, items = 0;
  const parser = new SaxesParser({ xmlns: false });
  parser.on('doctype', () => { throw new Error('RSS DTD is not allowed'); });
  parser.on('error', error => { throw error; });
  parser.on('opentag', tag => {
    path.push(tag.name);
    const p = path.join('/');
    if (path.length > 32) throw new Error('RSS nesting limit');
    if (p === 'rss/channel') {
      if (seenChannel) throw new Error('RSS contains multiple channels');
      seenChannel = true;
    }
    if (p === 'rss/channel/item') {
      if (++items > 5000) throw new Error('RSS item limit');
      current = { title: '', guid: '', duration: '', enclosures: [] };
    }
    if (p === 'rss/channel/item/enclosure' && current) {
      const a = tag.attributes;
      if (current.enclosures.length >= 8) throw new Error('RSS enclosure limit');
      current.enclosures.push({ url: a.url || '', type: a.type || '', length: a.length || '' });
    }
    if (['rss/channel/title','rss/channel/itunes:author','rss/channel/item/title','rss/channel/item/guid','rss/channel/item/itunes:duration'].includes(p)) {
      field = p; value = '';
    }
  });
  const append = (t:string) => { if (field && path.join('/') === field) value = (value + t).slice(0, 2001); };
  parser.on('text', append); parser.on('cdata', append);
  parser.on('closetag', () => {
    const p = path.join('/');
    if (field === p) {
      if (p === 'rss/channel/title') document.title = value.trim();
      if (p === 'rss/channel/itunes:author') document.author = value.trim();
      if (current && p === 'rss/channel/item/title') current.title = value.trim();
      if (current && p === 'rss/channel/item/guid') current.guid = value.trim();
      if (current && p === 'rss/channel/item/itunes:duration') current.duration = value.trim();
      field = null;
    }
    if (p === 'rss/channel/item' && current) {
      const audio = current.enclosures.filter(e => e.type.toLowerCase().startsWith('audio/'));
      if (audio.length === 1 && current.title && current.guid && current.guid.length <= 1000) {
        try {
          const url = publicPublisherUrl(audio[0].url);
          // Directory-supplied previews are never a publisher enclosure target.
          if (/(^|\.)(apple\.com|mzstatic\.com)$/.test(url.hostname)) throw new Error('Not publisher audio');
          const size = Number(audio[0].length);
          if (Number.isFinite(size) && size > MAX_AUDIO_BYTES) throw new Error('Audio exceeds limit');
          document.entries.push({ feed, guid: current.guid, title: current.title, audioUrl: url.href,
            bytes: Number.isSafeInteger(size) && size > 0 ? size : null, duration: seconds(current.duration) });
        } catch { /* skip invalid enclosure */ }
      }
      current = null;
    }
    path.pop();
  });
  parser.write(xml).close();
  if (!seenChannel || !document.title) throw new Error('Not a publisher RSS feed');
  return document;
}

function titleKeys(title: string, identity: PodcastIdentity) {
  const key = normalize(title);
  const keys = new Set([key]);
  for (const name of names(identity).map(normalize)) {
    if (name && key.endsWith(' ' + name)) keys.add(key.slice(0, -name.length - 1));
  }
  return keys;
}
function episodeAnchor(title: string) {
  // A numbered series can rename a video while keeping the guest and episode
  // code. Require both; a bare number or loosely similar title never suffices.
  const parts = title.split('|').map(v => v.trim());
  const index = parts.findIndex(p => /\bFO\s*\d+\b/i.test(p));
  const n = index >= 1 ? parts[index].match(/\bFO\s*(\d+)\b/i)?.[1] : undefined;
  return n && index >= 2 ? n + ':' + normalize(parts[index - 1]) : null;
}
export function matchesEpisode(identity: PodcastIdentity, entry: PublisherSource): boolean {
  if (identity.duration >= 60 && entry.duration >= 60 &&
      Math.abs(identity.duration - entry.duration) > Math.min(180, Math.max(45, identity.duration * .02))) return false;
  const keys = titleKeys(identity.title, identity);
  if ([...titleKeys(entry.title, identity)].some(k => k.length >= 8 && keys.has(k))) return true;
  const anchor = episodeAnchor(identity.title);
  return Boolean(anchor && anchor === episodeAnchor(entry.title));
}

export async function discoverPublisherSource(identity: PodcastIdentity, signal: AbortSignal, get: PublicRequest = openPublic): Promise<PublisherSource> {
  if (!identity.videoId || !identity.title || !names(identity).length) throw new Error('Episode metadata is incomplete');
  const candidates = new Map<string, DirectoryShow>();
  const terms = [...new Set(names(identity).map(s => s.trim()).filter(Boolean))].slice(0, 2);
  // Metadata-only catalog query, no account credentials or media previews.
  // Search India first for regional shows and US as a fallback.
  for (const country of ['IN','US']) {
    for (const term of terms) {
      const query = new URL('https://itunes.apple.com/search');
      query.search = new URLSearchParams({ term, country, media: 'podcast', entity: 'podcast', limit: '25' }).toString();
      const raw = await readPublicText(await get(query.href, signal, 'application/json', ['itunes.apple.com']), 2_000_000);
      for (const candidate of directoryCandidates(JSON.parse(raw), identity)) candidates.set(candidate.feed, candidate);
    }
    if (candidates.size) break;
  }
  if (!candidates.size || candidates.size > MAX_FEEDS) throw new Error('No unambiguous publisher feed found');
  const matches = new Map<string, PublisherSource>();
  for (const candidate of candidates.values()) {
    signal.throwIfAborted();
    const result = await get(candidate.feed, signal, 'application/rss+xml, application/xml, text/xml');
    const xml = await readPublicText(result, MAX_FEED);
    const rss = parsePublisherFeed(xml, result.url.href);
    if (!sameName(rss.title, candidate.title) && !sameName(rss.author, candidate.artist)) continue;
    if (rss.author && !sameName(rss.author, candidate.artist) && !names(identity).some(n => sameName(n, rss.author))) continue;
    for (const entry of rss.entries.filter(e => matchesEpisode(identity, e))) {
      // Exact duplicate listings may point at the same actual episode.
      matches.set(entry.guid + '\n' + entry.audioUrl, entry);
    }
  }
  if (matches.size !== 1) throw new Error('No unique publisher episode matched');
  return [...matches.values()][0];
}
