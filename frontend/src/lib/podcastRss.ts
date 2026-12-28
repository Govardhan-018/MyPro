/** Public, publisher-provided RSS only. Never resolve/download YouTube media. */
export interface PodcastSource {
  feed: string;
  guid: string;
  title: string;
  audioUrl: string;
  bytes: number | null;
  duration: number;
  /** Optional server-signed proof for the authenticated relay; no secrets. */
  approval?: string;
}
export function publicHttps(raw: string): URL {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hostname.endsWith('.') ||
      /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|youtube-nocookie\.com|ytimg\.com|youtubei\.googleapis\.com|youtube\.googleapis\.com)$/i.test(u.hostname) ||
      /(^localhost$|\.(local|internal|lan|onion|home|arpa)$|^\d+\.\d+\.\d+\.\d+$|:)/i.test(u.hostname)) {
    throw new Error('Use a public HTTPS podcast RSS or publisher audio URL, never a YouTube link.');
  }
  return u;
}
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const episodeNumber = (s: string) => s.match(/\bFO\s*(\d+)\b/i)?.[1];
function guest(s: string) {
  return s.split('|').map(x => x.trim()).filter(x => x && !/\bFO\s*\d+/i.test(x)).at(-1) ?? '';
}
export function matchPodcastEpisode(title: string, entries: PodcastSource[]): PodcastSource {
  const exact = entries.filter(e => norm(e.title) === norm(title));
  if (exact.length === 1) return exact[0];
  const no = episodeNumber(title);
  // Number alone is not an identity; both the guest and episode number must agree.
  const g = norm(guest(title));
  const candidates = no && g ? entries.filter(e => episodeNumber(e.title) === no && norm(guest(e.title)) === g) : [];
  if (candidates.length !== 1) throw new Error('No unique matching audio episode. Keep streaming on YouTube.');
  return candidates[0];
}
function duration(str: string): number {
  const parts = str.split(':').map(Number);
  return parts.every(n => Number.isFinite(n) && n >= 0) ? parts.reduce((a,b)=>a*60+b,0) : 0;
}
export function parsePodcastFeed(xml: string, feed: string): PodcastSource[] {
  const doc = new DOMParser().parseFromString(xml,'application/xml');
  if (doc.querySelector('parsererror') || !doc.querySelector('rss > channel')) throw new Error('This address is not a valid RSS podcast feed.');
  return Array.from(doc.querySelectorAll('channel > item')).flatMap(item => {
    const enclosures = Array.from(item.children).filter(e => e.tagName === 'enclosure' && e.getAttribute('type')?.toLowerCase().startsWith('audio/'));
    const enc = enclosures.length === 1 ? enclosures[0] : undefined;
    const url = enc?.getAttribute('url');
    const title = item.querySelector('title')?.textContent?.trim();
    const guid = item.querySelector('guid')?.textContent?.trim();
    if (!url || !title || !guid || !enc?.getAttribute('type')?.toLowerCase().startsWith('audio/')) return [];
    try { if (/(^|\.)(apple\.com|mzstatic\.com)$/.test(publicHttps(url).hostname)) return []; } catch { return []; }
    const length = Number(enc.getAttribute('length'));
    return [{feed,guid,title,audioUrl:url,bytes:Number.isSafeInteger(length)&&length>0?length:null,
      duration:duration(item.getElementsByTagName('itunes:duration')[0]?.textContent??'')}];
  });
}
export async function resolvePodcastRss(feed: string,title: string, signal?:AbortSignal): Promise<PodcastSource> {
  const response = await fetch(publicHttps(feed),{mode:'cors',credentials:'omit',redirect:'follow',signal});
  if (!response.ok) throw new Error('Cannot read this RSS feed.');
  publicHttps(response.url || feed);
  const xml = await response.text();
  if (xml.length>12_000_000) throw new Error('RSS feed is too large.');
  return matchPodcastEpisode(title,parsePodcastFeed(xml,feed));
}
