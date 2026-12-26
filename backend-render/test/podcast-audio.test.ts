import {describe,it,expect,vi} from 'vitest';
import {configuredEpisode,fetchPublisherAudio,validPublisherUrl,youtubeIdentity} from '../src/library/podcast-audio';
const item={videoId:'abcdefghijk',enclosure:'https://publisher.example/episode',bytes:3,redirectHosts:['publisher.example','cdn.publisher.example']};
const response=(body:BodyInit|null,status:number,headers:HeadersInit)=>new Response(body,{status,headers});
describe('bounded publisher relay',()=>{
 it('only selects a configured GUID and validates byte limits',()=>{
  expect(configuredEpisode('guid',JSON.stringify({guid:item}))).toEqual(item);
  expect(configuredEpisode('missing',JSON.stringify({guid:item}))).toBeNull();
  expect(configuredEpisode('guid',JSON.stringify({guid:{...item,bytes:999_999_999}}))).toBeNull();
 });
 it('verifies existing YouTube identities without fetching YouTube',()=>{
  expect(youtubeIdentity('https://youtu.be/abcdefghijk?si=xyz')).toBe('abcdefghijk');
  expect(youtubeIdentity('https://youtube.com/watch?v=abcdefghijk')).toBe('abcdefghijk');
  expect(youtubeIdentity('https://notyoutube.example/?v=abcdefghijk')).toBeNull();
 });
 it('does not allow unapproved hosts or any YouTube domains',()=>{
  for(const url of ['https://unapproved.example/a','https://127.0.0.1/','https://youtu.be/a','https://foo.googlevideo.com/a','http://publisher.example/a']) expect(()=>validPublisherUrl(url,[...item.redirectHosts,'youtu.be','foo.googlevideo.com','127.0.0.1'])).toThrow();
 });
 it('follows only publisher-configured redirects and streams the verified size',async()=>{
  const request=vi.fn().mockResolvedValueOnce(response(null,302,{location:'https://cdn.publisher.example/a.mp3'})).mockResolvedValueOnce(response('abc',200,{'content-type':'audio/mpeg','content-length':'3'}));
  const r=await fetchPublisherAudio(item,new AbortController().signal,request);
  expect(await r.text()).toBe('abc');expect(request).toHaveBeenCalledTimes(2);
 });
 it('rejects redirects to Youtube or other unapproved services',async()=>{
  const request=vi.fn().mockResolvedValueOnce(response(null,302,{location:'https://www.youtube.com/watch?v=abcdefghijk'}));
  await expect(fetchPublisherAudio(item,new AbortController().signal,request)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
 });
 it('rejects non-audio and changed lengths',async()=>{
  for(const headers of [{'content-type':'text/html','content-length':'3'},{'content-type':'audio/mpeg','content-length':'4'}]){
    const request=vi.fn().mockResolvedValueOnce(response('abc',200,headers));
    await expect(fetchPublisherAudio(item,new AbortController().signal,request)).rejects.toThrow();
  }
 });
});
