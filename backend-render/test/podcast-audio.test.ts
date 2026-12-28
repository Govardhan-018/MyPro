import { describe, it, expect, vi } from 'vitest';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { fetchPublisherAudio, youtubeIdentity } from '../src/library/podcast-audio';
import { createPublicRequest, publicPublisherUrl, isPublicAddress, readPublicText, type PublicRequest } from '../src/library/podcast-public-http';
import { directoryCandidates, discoverPublisherSource, resolveManualPublisherSource, matchesEpisode, parsePublisherFeed, type PodcastIdentity, type PublisherSource } from '../src/library/podcast-discovery';

const identity: PodcastIdentity = {videoId:'abcdefghijk',title:'Train for success | A Guest | FO605',channel:'Example Host',creator:'Example Host',duration:7130};
const feed='https://publisher.example/rss';
const source: PublisherSource = {feed,guid:'episode-guid',title:'How to win | A Guest | FO605 Example Host',audioUrl:'https://cdn.publisher.example/audio.mp3',bytes:3,duration:7129};
const catalog=JSON.stringify({results:[
  {kind:'podcast',artistName:'Example Host',collectionName:'A show with Example Host',feedUrl:feed},
  {kind:'podcast',artistName:'Other',collectionName:'Other show',feedUrl:'https://unrelated.example/rss'},
  {kind:'song',artistName:'Example Host',trackName:'Audio',previewUrl:'https://music.example/audio.mp3'},
]});
function item(s: PublisherSource) {
  return `<item><title><![CDATA[${s.title}]]></title><guid>${s.guid}</guid><itunes:duration>${s.duration}</itunes:duration><enclosure url="${s.audioUrl}" type="audio/mpeg" length="${s.bytes??0}"/></item>`;
}
function xml(entries: PublisherSource[], author='Example Host', title='A show with Example Host') {
  return `<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${title}</title><itunes:author>${author}</itunes:author>${entries.map(item).join('')}</channel></rss>`;
}
function reply(body: string, url: string, headers: Record<string,string> = {}, statusCode=200) {
  const response=Object.assign(Readable.from([Buffer.from(body)]),{headers,statusCode}) as unknown as IncomingMessage;
  return {url:new URL(url),response};
}

describe('automatic publisher discovery',()=>{
  it('verifies saved video identity without accessing YouTube audio',()=>{
    expect(youtubeIdentity('https://youtu.be/abcdefghijk?si=xyz')).toBe('abcdefghijk');
    expect(youtubeIdentity('https://www.youtube.com/watch?v=abcdefghijk')).toBe('abcdefghijk');
    expect(youtubeIdentity('https://www.youtube.com/live/abcdefghijk')).toBe('abcdefghijk');
    expect(youtubeIdentity('https://notyoutube.example/?v=abcdefghijk')).toBeNull();
  });
  it('only uses podcast directory entries matching the saved creator/show, never previews',()=>{
    expect(directoryCandidates(JSON.parse(catalog),identity)).toEqual([{feed,title:'A show with Example Host',artist:'Example Host'}]);
  });
  it('parses RSS, matches renamed episode by explicit number and guest, and rejects wrong guest or duration',()=>{
    expect(parsePublisherFeed(xml([source]),feed).entries).toEqual([source]);
    expect(matchesEpisode(identity,source)).toBe(true);
    expect(matchesEpisode(identity,{...source,title:'How to win | Other Guest | FO605'})).toBe(false);
    expect(matchesEpisode(identity,{...source,duration:120})).toBe(false);
    expect(matchesEpisode(identity,{...source,title:'Train for success | A Guest | FO605 Example Host'})).toBe(true);
    expect(matchesEpisode(identity,{...source,title:'FO605'})).toBe(false);
  });
  it('rejects DTD/external entities, non-RSS and YouTube enclosures',()=>{
    expect(()=>parsePublisherFeed('<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><title>&x;</title></channel></rss>',feed)).toThrow();
    expect(()=>parsePublisherFeed('<html><title>Not RSS</title></html>',feed)).toThrow();
    expect(parsePublisherFeed(xml([{...source,audioUrl:'https://www.youtube.com/watch?v=abcdefghijk'}]),feed).entries).toEqual([]);
    expect(parsePublisherFeed(xml([{...source,audioUrl:'https://audio.itunes.apple.com/preview.mp3'}]),feed).entries).toEqual([]);
  });
  it('discovers a publisher feed using only its directory metadata, exactly one matching enclosure',async()=>{
    const get=vi.fn<PublicRequest>().mockImplementation(async(url)=>url.startsWith('https://itunes.apple.com/')?reply(catalog,url):reply(xml([source]),url));
    expect(await discoverPublisherSource(identity,new AbortController().signal,get)).toEqual(source);
    expect(get.mock.calls.map(c=>new URL(c[0]).hostname)).toEqual(['itunes.apple.com','publisher.example']);
  });
  it('rejects ambiguous episodes, mismatched feed publishers and missing audio',async()=>{
    for(const contents of [xml([source,{...source,guid:'another',audioUrl:'https://cdn.publisher.example/other.mp3'}]),xml([source],'Impostor'),xml([])]) {
      const get=vi.fn<PublicRequest>().mockImplementation(async(url)=>url.startsWith('https://itunes.apple.com/')?reply(catalog,url):reply(contents,url));
      await expect(discoverPublisherSource(identity,new AbortController().signal,get)).rejects.toThrow('No unique publisher');
    }
  });
});
describe('DNS-pinned bounded public relay',()=>{
  it('rejects any literal IP, non-HTTPS, nonstandard port, credential URL and YouTube domains',()=>{
    for(const url of ['https://127.0.0.1/','https://[::1]/','https://169.254.169.254/','https://localhost/a','https://user@publisher.example/','https://publisher.example:444/a','https://youtu.be/a','https://foo.googlevideo.com/a','https://youtubei.googleapis.com/a','http://publisher.example/a'])expect(()=>publicPublisherUrl(url)).toThrow();
    expect(publicPublisherUrl(source.audioUrl).href).toBe(source.audioUrl);
  });
  it('rejects private, special-use, mapped, and DNS rebinding destinations',()=>{
    for(const address of ['127.0.0.1','10.0.0.1','172.16.0.1','192.168.1.1','169.254.169.254','100.64.0.1','198.18.0.1','192.0.0.1','0.0.0.0','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2002::1','2001:db8::1','64:ff9b::1','3fff::1'])expect(isPublicAddress(address),address).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2606:4700::1111')).toBe(true);
  });
  it('pins the checked address and rejects private DNS or YouTube redirects before connecting',async()=>{
    for (const target of ['https://private.publisher.example/hidden','https://foo.googlevideo.com/audio','https://audio.itunes.apple.com/preview']) {
      const resolve=vi.fn(async(host:string)=>[{address:host.startsWith('private')?'127.0.0.1':'8.8.8.8',family:4}]);
      const connect=vi.fn(async()=>reply('',source.audioUrl,{location:target},302).response);
      const get=createPublicRequest(resolve,connect);
      await expect(get(source.audioUrl,new AbortController().signal,'audio/*')).rejects.toThrow();
      expect(connect).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledWith(new URL(source.audioUrl),{address:'8.8.8.8',family:4},expect.any(AbortSignal),'audio/*');
    }
  });
  it('returns the exact bounded publisher audio stream',async()=>{
    const get=vi.fn<PublicRequest>().mockResolvedValue(reply('abc',source.audioUrl,{'content-type':'audio/mpeg','content-length':'3'}));
    const result=await fetchPublisherAudio(source,new AbortController().signal,get);
    const buffers=[];for await (const chunk of result.response)buffers.push(chunk);
    expect(Buffer.concat(buffers).toString()).toBe('abc');expect(result.length).toBe(3);
    expect(get).toHaveBeenCalledWith(source.audioUrl,expect.any(AbortSignal),'audio/*');
  });
  it('rejects non-audio, blocked, compressed or unknown lengths',async()=>{
    for(const [headers,status] of [[{'content-type':'text/html','content-length':'3'},200],[{'content-type':'audio/mpeg'},200],[{'content-type':'audio/mpeg','content-length':'3','content-encoding':'gzip'},200],[{'content-type':'audio/mpeg','content-length':'3'},403]] as const){
      const get=vi.fn<PublicRequest>().mockResolvedValue(reply('abc',source.audioUrl,headers,status));
      await expect(fetchPublisherAudio(source,new AbortController().signal,get)).rejects.toThrow();
    }
  });
  it('accepts authoritative HTTP length for dynamic publisher audio, still bounds the transfer',async()=>{
    const get=vi.fn<PublicRequest>().mockResolvedValue(reply('abcd',source.audioUrl,{'content-type':'audio/mpeg','content-length':'4'}));
    expect((await fetchPublisherAudio(source,new AbortController().signal,get)).length).toBe(4);
  });
  it('forwards and validates a seek Range at every redirect',async()=>{
    const range='bytes=100000000-100001023';
    const connect=vi.fn().mockResolvedValueOnce(reply('',source.audioUrl,{location:'https://cdn.publisher.example/final.mp3'},302).response)
      .mockResolvedValueOnce(reply('x'.repeat(1024),source.audioUrl,{'content-type':'audio/mpeg','content-length':'1024','content-range':'bytes 100000000-100001023/114076942'},206).response);
    const get=createPublicRequest(async()=>[{address:'8.8.8.8',family:4}],connect);
    const r=await fetchPublisherAudio({...source,bytes:114076942},new AbortController().signal,get,range);
    expect(r.status).toBe(206);expect(r.length).toBe(1024);expect(r.contentRange).toBe('bytes 100000000-100001023/114076942');
    expect(connect.mock.calls.every(c=>c[4]===range)).toBe(true);
    const bad=vi.fn<PublicRequest>().mockResolvedValue(reply('abc',source.audioUrl,{'content-type':'audio/mpeg','content-length':'3','content-range':'bytes 0-2/114076942'},206));
    await expect(fetchPublisherAudio(source,new AbortController().signal,bad,range)).rejects.toThrow('invalid byte range');
  });
  it('reports the actual upstream status rather than the generic publisher error',async()=>{
    const get=vi.fn<PublicRequest>().mockResolvedValue(reply('',source.audioUrl,{},403));
    await expect(fetchPublisherAudio(source,new AbortController().signal,get)).rejects.toThrow('HTTP 403');
  });
  it('matches FO605 Gio and not the same-number Bhavesh item in the real feed metadata',()=>{
    const actual={...identity,title:'Train Your Brain to Win: Focus & Confidence | Gio Valiante | FO605',channel:'Raj Shamani',creator:'Raj Shamani',duration:7140};
    const gio={...source,title:'The Psychology of Winning: Fear, Obsession & Mental Toughness | Gio Valiante | FO605 Raj Shamani',guid:'a38a37c8-bf65-4b44-9c8d-0c99c0289aac',duration:7129,bytes:114076942};
    expect(matchesEpisode(actual,gio)).toBe(true);
    expect(matchesEpisode(actual,{...gio,title:'How Credit Scores Shape Your Financial Future | Bhavesh Jain | FO605 Raj Shamani',duration:3548})).toBe(false);
  });

});

describe('manual RSS resolution and metadata diagnostics',()=>{
  it('skips directory entirely; selects code + guest over duplicate codes and title-only candidates',async()=>{
    const contents=xml([source,{...source,guid:'wrong',title:'Different guest | Other Guest | FO605'},{...source,guid:'title-only',title:identity.title.replace(' | FO605','')}]);
    const get=vi.fn<PublicRequest>().mockResolvedValue(reply(contents,feed));
    expect(await resolveManualPublisherSource(identity,feed,AbortSignal.timeout(5000),get)).toEqual(source);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe(feed);
  });
  it('prefers the previously verified GUID after a title change',async()=>{
    const changed={...source,title:'Renamed episode with no code'};
    const get=vi.fn<PublicRequest>().mockResolvedValue(reply(xml([changed,{...source,guid:'other'}]),feed));
    expect(await resolveManualPublisherSource(identity,feed,AbortSignal.timeout(5000),get,source.guid)).toEqual(changed);
  });
  it('accepts compressed RSS without an unbounded decompression buffer',async()=>{
    const data=gzipSync(xml([source]));
    const result={url:new URL(feed),response:Object.assign(Readable.from([data]),{statusCode:200,headers:{'content-encoding':'gzip','content-length':String(data.length)}}) as unknown as IncomingMessage};
    expect(await readPublicText(result,10000,'RSS fetch')).toContain(source.guid);
  });
  it('keeps the upstream status and failing step in an actionable diagnostic',async()=>{
    await expect(readPublicText(reply('',feed,{},429),1000,'RSS fetch')).rejects.toThrow('RSS fetch: publisher HTTP 429 (publisher.example)');
    await expect(readPublicText(reply('',feed,{'content-length':'9999'}),1000,'RSS fetch')).rejects.toThrow('response exceeds 1000 bytes');
  });
  it('retries transient publisher errors then matches without directory',async()=>{
    const get=vi.fn<PublicRequest>().mockResolvedValueOnce(reply('',feed,{},503)).mockResolvedValueOnce(reply(xml([source]),feed));
    expect(await resolveManualPublisherSource(identity,feed,AbortSignal.timeout(5000),get)).toEqual(source);
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('matches a large 655-item feed without confusing the two FO605 entries',async()=>{
    const fillers=Array.from({length:653},(_,i)=>({...source,guid:'fixture-'+i,title:'Another episode '+i,audioUrl:'https://cdn.publisher.example/'+i+'.mp3'}));
    const contents=xml([...fillers, {...source,guid:'wrong',title:'Different guest | Other Guest | FO605'},source]);
    const get=vi.fn<PublicRequest>().mockResolvedValue(reply(contents,feed));
    expect(await resolveManualPublisherSource(identity,feed,AbortSignal.timeout(5000),get)).toEqual(source);
  });
  it.skipIf(!process.env.MYPRO_TEST_RSS_FILE)('parses the captured real publisher feed and uniquely matches Gio, not Bhavesh',()=>{
    const contents=readFileSync(process.env.MYPRO_TEST_RSS_FILE!,'utf8');
    const actual={...identity,title:'Train Your Brain to Win: Focus & Confidence | Gio Valiante | FO605',channel:'Raj Shamani',creator:'Raj Shamani',duration:7130};
    const parsed=parsePublisherFeed(contents,feed);
    const matches=parsed.entries.filter(e=>matchesEpisode(actual,e));
    expect(parsed.entries.length).toBeGreaterThan(600);
    expect(matches.map(e=>e.guid)).toEqual(['a38a37c8-bf65-4b44-9c8d-0c99c0289aac']);
    console.log('Actual RSS parser:',parsed.entries.length,'valid enclosures, unique GUID',matches[0].guid,'duration',matches[0].duration);
  });
});
