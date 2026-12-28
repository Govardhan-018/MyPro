import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { discoverPodcastSource,podcastDownloadTransport } from './podcastDownloadTransport';
import type { PodcastSource } from './podcastRss';

vi.mock('./client',()=>({client:{auth:{getAccessToken:async()=>'test-token'}}}));
const source:PodcastSource={feed:'https://publisher.example/rss',guid:'episode-guid',title:'Episode',audioUrl:'https://cdn.publisher.example/audio.mp3',bytes:3,duration:100};
const signal=()=>new AbortController().signal;
const mp3=()=>new Response('abc',{headers:{'content-type':'audio/mpeg','content-length':'3'}});
describe('discovery and browser-first transfer without new environment variables',()=>{
  beforeEach(()=>vi.stubEnv('VITE_API_URL','https://api.example/api/v1'));
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  it('automatically asks the authenticated API by saved item ID, without sending an audio URL',async()=>{
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify(source),{headers:{'content-type':'application/json'}}));
    vi.stubGlobal('fetch',fetch);
    expect(await discoverPodcastSource('item-id',signal())).toEqual(source);
    expect(fetch.mock.calls[0][0]).toBe('https://api.example/api/v1/library/item-id/podcast-source');
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');
  });
  it('keeps unmatched episodes stream-only',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('',{status:404})));
    await expect(discoverPodcastSource('item-id',signal())).rejects.toMatchObject({noMatch:true});
  });
  it('prefers browser-direct audio, never sends the token to a publisher',async()=>{
    const fetch=vi.fn().mockResolvedValue(mp3());vi.stubGlobal('fetch',fetch);
    expect(await (await podcastDownloadTransport('item-id')(source,signal())).text()).toBe('abc');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].credentials).toBe('omit');
    expect(fetch.mock.calls[0][1].headers).toBeUndefined();
  });
  it('uses the same authenticated relay automatically on CORS/network failure',async()=>{
    const fetch=vi.fn().mockRejectedValueOnce(new TypeError('CORS')).mockResolvedValueOnce(mp3());
    vi.stubGlobal('fetch',fetch);
    expect(await (await podcastDownloadTransport('item-id')(source,signal())).text()).toBe('abc');
    expect(fetch.mock.calls[1][0]).toBe('https://api.example/api/v1/library/item-id/podcast-audio?guid=episode-guid&feed='+encodeURIComponent(source.feed));
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer test-token');
  });
  it('does not use the relay to work around explicit access denial or non-audio files',async()=>{
    for(const response of [new Response('',{status:403}),new Response('abcd',{headers:{'content-type':'text/html','content-length':'4'}})]){
      const fetch=vi.fn().mockResolvedValueOnce(response);vi.stubGlobal('fetch',fetch);
      await expect(podcastDownloadTransport('item-id')(source,signal())).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it('follows public publisher redirects without credentials',async()=>{
    const fetch=vi.fn().mockResolvedValue(mp3());vi.stubGlobal('fetch',fetch);
    await podcastDownloadTransport('item-id')(source,signal());
    expect(fetch.mock.calls[0][1]).toMatchObject({redirect:'follow',credentials:'omit'});
  });
  it('preserves relay status and publisher diagnostic',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(new Response(JSON.stringify({message:'Could not retrieve publisher audio: Publisher returned HTTP 403.'}),{status:502})));
    await expect(podcastDownloadTransport('item-id')(source,signal())).rejects.toThrow('Could not retrieve publisher audio: Publisher returned HTTP 403. (API HTTP 502)');
  });

  it('reuses the signed approval during retry and never performs discovery for a transient relay error',async()=>{
    const updated=vi.fn();
    const failure=()=>new Response(JSON.stringify({message:'Publisher request timed out'}),{status:502,headers:{'X-Podcast-Approval':'signed-proof'}});
    const fetch=vi.fn().mockRejectedValueOnce(new TypeError('CORS')).mockResolvedValueOnce(failure()).mockRejectedValueOnce(new TypeError('CORS')).mockResolvedValueOnce(mp3());
    vi.stubGlobal('fetch',fetch);
    await expect(podcastDownloadTransport('item-id',updated)(source,signal())).rejects.toThrow('Publisher request timed out');
    const saved=updated.mock.calls[0][0];expect(saved.approval).toBe('signed-proof');
    expect(await (await podcastDownloadTransport('item-id')(saved,signal())).text()).toBe('abc');
    expect(fetch.mock.calls[3][1].headers['X-Podcast-Approval']).toBe('signed-proof');
    expect(fetch.mock.calls.filter(c=>String(c[0]).includes('podcast-source'))).toHaveLength(0);
    expect(fetch.mock.calls[2][1].headers).toBeUndefined();
  });
  it('refreshes only on explicit stale enclosure and retries once with refreshed metadata',async()=>{
    const fresh={...source,audioUrl:'https://cdn.publisher.example/new.mp3',approval:'fresh-proof'};
    const fetch=vi.fn().mockRejectedValueOnce(new TypeError('CORS')).mockResolvedValueOnce(new Response(JSON.stringify({code:'PODCAST_SOURCE_STALE',message:'Publisher returned HTTP 410'}),{status:409})).mockResolvedValueOnce(new Response(JSON.stringify(fresh))).mockResolvedValueOnce(mp3());
    vi.stubGlobal('fetch',fetch);const updated=vi.fn(),transfer=vi.fn();
    expect(await (await podcastDownloadTransport('item-id',updated)({...source,approval:'old-proof'},signal(),transfer)).text()).toBe('abc');
    expect(fetch.mock.calls[2][0]).toContain('podcast-source');expect(fetch.mock.calls[2][1].headers['X-Podcast-Approval']).toBe('old-proof');expect(new URL(fetch.mock.calls[2][0]).searchParams.get('feed')).toBe(source.feed);
    expect(fetch.mock.calls[3][1].headers['X-Podcast-Approval']).toBe('fresh-proof');expect(updated).toHaveBeenLastCalledWith({...fresh,manualFeed:source.feed});expect(transfer).toHaveBeenLastCalledWith({...fresh,manualFeed:source.feed});
  });
  it('does not fresh-search when a relay returns the discovery rate limit',async()=>{
    const fetch=vi.fn().mockRejectedValueOnce(new TypeError('CORS')).mockResolvedValueOnce(new Response(JSON.stringify({message:'Too many new podcast searches'}),{status:429}));
    vi.stubGlobal('fetch',fetch);
    await expect(podcastDownloadTransport('item-id')({...source,approval:'signed-proof'},signal())).rejects.toThrow('HTTP 429');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

});

it('passes the manually supplied feed to the API and retains it for relay retry',async()=>{
  vi.stubEnv('VITE_API_URL','https://api.example/api/v1');
  const request=vi.fn().mockResolvedValue(new Response(JSON.stringify({...source,approval:'proof'})));
  vi.stubGlobal('fetch',request);
  const approved=await discoverPodcastSource('item-id',signal(),source.feed);
  expect(new URL(request.mock.calls[0][0]).searchParams.get('feed')).toBe(source.feed);
  expect(approved.manualFeed).toBe(source.feed);
  vi.unstubAllGlobals();vi.unstubAllEnvs();
});
