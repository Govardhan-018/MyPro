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
    expect(fetch.mock.calls[1][0]).toBe('https://api.example/api/v1/library/item-id/podcast-audio?guid=episode-guid');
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
    await expect(podcastDownloadTransport('item-id')(source,signal())).rejects.toThrow('HTTP 502): Could not retrieve publisher audio: Publisher returned HTTP 403.');
  });

});
