import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { cancelPodcastDownload,deletePodcastDownload,downloadKey,openPodcastAudio,startPodcastDownload } from './offlinePodcasts';
import type { PodcastSource } from './podcastRss';

const source:PodcastSource={feed:'https://publisher.example/rss',guid:'guid',title:'Episode',audioUrl:'https://publisher.example/audio.mp3',bytes:3,duration:20};
/** An intentionally tiny asynchronous storage double for the IDB APIs used by
 * the download manager. Tests the transaction/manifest flow, not a browser's
 * actual persistence, quota or OPFS support. */
function fakeStorage(){
  const stores=new Map<string,Map<string,unknown>>();
  const db={
    objectStoreNames:{contains:(name:string)=>stores.has(name)},
    createObjectStore:(name:string)=>stores.set(name,new Map()),
    close:()=>{},
    transaction:(name:string)=>{
      const map=stores.get(name)!;
      const t:{oncomplete?:()=>void;objectStore:(name:string)=>unknown}={
        objectStore:()=>{
          const finish=(result:unknown)=>{const r={result};queueMicrotask(()=>t.oncomplete?.());return r;};
          return {
            get:(key:string)=>finish(map.get(key)),
            getAll:(range?:{lower:string;upper:string})=>finish([...map.entries()].filter(([k])=>!range||k>=range.lower&&k<=range.upper).sort(([a],[b])=>a.localeCompare(b)).map(([,v])=>v)),
            put:(val:unknown,key?:string)=>{map.set(key??(val as {key?:string;file?:string}).key??(val as {file:string}).file,val);return finish(key);},
            delete:(key:string)=>{map.delete(key);return finish(undefined);},
            openCursor:(range:{lower:string;upper:string})=>{
              const keys=[...map.keys()].filter(k=>k>=range.lower&&k<=range.upper);
              let i=0;
              const r:{result:unknown;onsuccess?:()=>void}={result:null};
              function next(){const k=keys[i++];r.result=k?{delete:()=>map.delete(k),continue:()=>queueMicrotask(next)}:null;r.onsuccess?.();if(!k)queueMicrotask(()=>t.oncomplete?.());}
              queueMicrotask(next);return r;
            },
          };
        },
      };
      return t;
    },
  };
  return {stores,indexedDB:{open:()=>{const req:{result:typeof db;onsuccess?:()=>void;onupgradeneeded?:()=>void}={result:db};queueMicrotask(()=>{if(!stores.size)req.onupgradeneeded?.();req.onsuccess?.();});return req;}}};
}
const audio=(body:string,length=3)=>new Response(body,{headers:{'content-type':'audio/mpeg','content-length':String(length)}});
describe('device-only podcast files',()=>{
 let fake:ReturnType<typeof fakeStorage>;
 beforeEach(()=>{
   fake=fakeStorage();
   vi.stubGlobal('indexedDB',fake.indexedDB);
   vi.stubGlobal('IDBKeyRange',{bound:(lower:string,upper:string)=>({lower,upper})});
   // Quota includes download staging margin.
   vi.stubGlobal('navigator',{storage:{persist:async()=>true,estimate:async()=>({quota:10_000_000,usage:0})}});
   vi.stubGlobal('localStorage',{getItem:()=>JSON.stringify({user:{id:'tester'}})});
 });
 afterEach(()=>vi.unstubAllGlobals());
 it('stores a complete manifest and audio, reads offline and deletes audio only',async()=>{
   const key=downloadKey('complete');
   await startPodcastDownload(key,source,async()=>audio('abc'));
   const downloaded=await openPodcastAudio(key);
   expect(await downloaded?.blob.text()).toBe('abc');
   expect(downloaded?.source.guid).toBe('guid');
   expect(fake.stores.get('records')?.size).toBe(1);
   await deletePodcastDownload(key);
   expect(await openPodcastAudio(key)).toBeNull();
   expect(fake.stores.get('chunks')?.size).toBe(0);
 });
 it('never commits truncated audio and clears incomplete chunks',async()=>{
   const key=downloadKey('truncated');
   await startPodcastDownload(key,source,async()=>audio('ab'));
   expect(await openPodcastAudio(key)).toBeNull();
   expect(fake.stores.get('chunks')?.size).toBe(0);
 });
 it('cancels an in-flight fetch without a published manifest',async()=>{
   const key=downloadKey('cancelled');
   let started!:()=>void;const ready=new Promise<void>(r=>{started=r;});
   const download=startPodcastDownload(key,source,async(_source,signal)=>new Promise<Response>((_resolve,reject)=>{
     started();signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true});
   }));
   await ready;cancelPodcastDownload(key);await download;
   expect(await openPodcastAudio(key)).toBeNull();
   expect(fake.stores.get('records')?.size).toBe(0);
 });
 it('keeps another account from opening an existing audio file',async()=>{
   const key=downloadKey('private');
   await startPodcastDownload(key,source,async()=>audio('abc'));
   vi.stubGlobal('localStorage',{getItem:()=>JSON.stringify({user:{id:'other'}})});
   expect(await openPodcastAudio(key)).toBeNull();
 });
});
