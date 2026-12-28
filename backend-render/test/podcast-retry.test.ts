import { afterEach, describe, expect, it, vi } from 'vitest';
import { Writable, Readable } from 'node:stream';
import type { Response } from 'express';
import type { SupabaseService } from '../src/common/supabase.service';
import { issuePodcastApproval,podcastIdentityKey,readPodcastApproval } from '../src/library/podcast-approval';
import { PodcastAudioController } from '../src/library/podcast-audio';
const mocks=vi.hoisted(()=>({discover:vi.fn(),manual:vi.fn(),open:vi.fn()}));
vi.mock('../src/library/podcast-discovery',async original=>({...await original<object>(),discoverPublisherSource:mocks.discover,resolveManualPublisherSource:mocks.manual}));
vi.mock('../src/library/podcast-public-http',async original=>({...await original<object>(),openPublic:mocks.open}));
vi.mock('../src/config/env',()=>({env:()=>({INTERNAL_SERVICE_TOKEN:'test-only-podcast-signing-secret-32-bytes'})}));
const publisher={feed:'https://publisher.example/rss',guid:'gio-605',title:'The Psychology of Winning | Gio Valiante | FO605 Raj Shamani',audioUrl:'https://cdn.publisher.example/gio.mp3',bytes:3,duration:7129};
function controller(){
  const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:{type:'podcast',title:'Train Your Brain to Win | Gio Valiante | FO605',creator:'Raj Shamani',podcast_details:{youtube_url:'https://youtu.be/abcdefghijk',channel:'Raj Shamani',duration_seconds:7140}},error:null})};
  return new PodcastAudioController({forUser:()=>({from:()=>query})} as unknown as SupabaseService);
}
function response(onChunk?:(bytes:Buffer)=>void){
  const res=new Writable({write(chunk,_enc,cb){onChunk?.(chunk);cb();}});
  return Object.assign(res,{headersSent:false,setHeader:vi.fn(),status:vi.fn()}) as unknown as Response;
}
const user=(id:string)=>({id,token:'token'} as Parameters<PodcastAudioController['source']>[0]);
afterEach(()=>vi.clearAllMocks());
describe('podcast retry after successful publisher matching',()=>{
  it('does not consume the discovery budget after five temporary audio failures',async()=>{
    mocks.discover.mockResolvedValue(publisher);mocks.open.mockRejectedValue(new Error('Publisher request timed out'));
    const c=controller(),u=user('retry-regression');
    for(let n=0;n<5;n++)await expect(c.audio(u,'episode',publisher.guid,response())).rejects.toThrow('Publisher request timed out');
    expect(mocks.discover).toHaveBeenCalledTimes(1);
    const size=114076942,part=Buffer.alloc(1024*1024);let remaining=size;
    const stream=Readable.from((function*(){while(remaining){const n=Math.min(remaining,part.length);remaining-=n;yield part.subarray(0,n);}})());
    mocks.open.mockResolvedValueOnce({url:new URL(publisher.audioUrl),response:Object.assign(stream,{statusCode:200,headers:{'content-type':'audio/mpeg','content-length':String(size)}})});
    let bytes=0;await c.audio(u,'episode',publisher.guid,response(chunk=>{bytes+=chunk.length;}));
    expect(bytes).toBe(size);expect(mocks.discover).toHaveBeenCalledTimes(1);
  });
  it('uses an approved source even when the search budget is exhausted and the cache is cold',async()=>{
    mocks.discover.mockResolvedValue(publisher);mocks.open.mockRejectedValue(new Error('Publisher temporary network fault'));
    const c=controller(),u=user('approval-budget');
    for(let i=0;i<4;i++)await c.source(u,'different-item-'+i,response());
    await expect(c.source(u,'unmatched',response())).rejects.toMatchObject({status:429});
    const key=podcastIdentityKey({videoId:'abcdefghijk',title:'Train Your Brain to Win | Gio Valiante | FO605',channel:'Raj Shamani',creator:'Raj Shamani',duration:7140});
    const proof=issuePodcastApproval('test-only-podcast-signing-secret-32-bytes',u.id,'cached-on-phone',key,publisher)!;
    expect(proof).toBeTruthy();
    await expect(c.audio(u,'cached-on-phone',publisher.guid,response(),undefined,proof)).rejects.toThrow('Publisher temporary network fault');
    expect(mocks.discover).toHaveBeenCalledTimes(4);
  });
  it('joins concurrent discovery of the same episode',async()=>{
    mocks.discover.mockImplementationOnce(async()=>{await new Promise(r=>setTimeout(r,10));return publisher;});
    const c=controller(),u=user('concurrent');
    const [a,b]=await Promise.all([c.source(u,'item',response()),c.source(u,'item',response())]);
    expect(a.guid).toBe(b.guid);expect(a.approval).toBeTruthy();expect(mocks.discover).toHaveBeenCalledTimes(1);
  });
  it('rejects tampered, foreign, expired or changed-identity approval',()=>{
    const secret='test-only-podcast-signing-secret-32-bytes', now=100000;
    const token=issuePodcastApproval(secret,'user','item','identity',publisher,now)!;
    expect(readPodcastApproval(secret,token,'user','item','identity',now)).toEqual(publisher);
    expect(readPodcastApproval(secret,token+'x','user','item','identity',now)).toBeNull();
    expect(readPodcastApproval(secret,token,'other','item','identity',now)).toBeNull();
    expect(readPodcastApproval(secret,token,'user','different','identity',now)).toBeNull();
    expect(readPodcastApproval(secret,token,'user','item','changed',now)).toBeNull();
    expect(readPodcastApproval(secret,token,'user','item','identity',now+8*86400000)).toBeNull();
  });
  it('requests one refresh on an explicit gone enclosure but never loops on the same stale URL',async()=>{
    mocks.discover.mockResolvedValue(publisher);
    mocks.open.mockImplementation(async()=>({url:new URL(publisher.audioUrl),response:Object.assign(Readable.from([]),{statusCode:410,headers:{}})}));
    const c=controller(),u=user('stale-refresh');
    await expect(c.audio(u,'episode',publisher.guid,response())).rejects.toMatchObject({status:409});
    await expect(c.audio(u,'episode',publisher.guid,response())).rejects.toThrow('HTTP 410');
    await expect(c.audio(u,'episode',publisher.guid,response())).rejects.toThrow('HTTP 410');
    expect(mocks.discover).toHaveBeenCalledTimes(2);
  });
});

it('routes explicit feed through RSS resolver, never directory, and approves subsequent transfer',async()=>{
  mocks.manual.mockResolvedValue(publisher);
  mocks.open.mockResolvedValue({url:new URL(publisher.audioUrl),response:Object.assign(Readable.from([Buffer.from('abc')]),{statusCode:200,headers:{'content-type':'audio/mpeg','content-length':'3'}})});
  const c=controller(),u=user('manual-routing');
  const approved=await c.source(u,'item',response(),undefined,publisher.feed);
  expect(mocks.discover).not.toHaveBeenCalled();
  expect(mocks.manual).toHaveBeenCalledTimes(1);
  expect(approved.approval).toBeTruthy();
  let length=0;
  await c.audio(u,'item',publisher.guid,response(chunk=>{length+=chunk.length;}),undefined,approved.approval,publisher.feed);
  expect(length).toBe(3);
  expect(mocks.discover).not.toHaveBeenCalled();
});
