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
  /** Explicit input retained for relay and stale-source retries. */
  manualFeed?: string;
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
function episodeAnchor(title: string) {
  const parts = title.split('|').map(x => x.trim());
  const code = /^(?:([A-Z]{2,8})\s*|(#)\s*)(\d+)\b/i;
  const index = parts.findIndex(p => code.test(p));
  const match = index >= 2 ? parts[index].match(code) : null;
  return match ? (match[1]||match[2]).toLowerCase()+match[3]+':'+norm(parts[index-1]) : null;
}
export function matchPodcastEpisode(title: string, entries: PodcastSource[], duration=0, verifiedGuid?:string): PodcastSource {
  const anchor=episodeAnchor(title);
  const ranked=entries.map(e=>{
    if(verifiedGuid&&e.guid===verifiedGuid)return {e,rank:3};
    if(duration>=60&&e.duration>=60&&Math.abs(duration-e.duration)>Math.min(180,Math.max(45,duration*.02)))return {e,rank:0};
    if(anchor&&anchor===episodeAnchor(e.title))return {e,rank:2};
    if(duration>=60&&e.duration>=60&&norm(e.title)===norm(title))return {e,rank:1};
    return {e,rank:0};
  });
  const best=Math.max(0,...ranked.map(x=>x.rank));
  const candidates=ranked.filter(x=>best>0&&x.rank===best);
  if(candidates.length!==1)throw new Error('No unique matching audio episode. Keep streaming on YouTube.');
  return candidates[0].e;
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
export async function resolvePodcastRss(feed: string,title: string, signal?:AbortSignal, episodeDuration=0): Promise<PodcastSource> {
  const response = await fetch(publicHttps(feed),{mode:'cors',credentials:'omit',redirect:'follow',signal});
  if (!response.ok) throw new Error(`RSS fetch: HTTP ${response.status}.`);
  publicHttps(response.url || feed);
  const max=24_000_000;
  if(Number(response.headers.get('content-length'))>max){await response.body?.cancel();throw new Error('RSS feed is too large.');}
  if(!response.body)throw new Error('RSS feed has no response body.');
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,xml='';
  try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>max)throw new Error('RSS feed is too large.');xml+=decoder.decode(value,{stream:true});}xml+=decoder.decode();}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  return matchPodcastEpisode(title,parsePodcastFeed(xml,feed),episodeDuration);
}
