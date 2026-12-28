import { useEffect, useState } from 'react';
import { publicHttps, type PodcastSource } from './podcastRss';
/** Only device-local audio/download metadata. No Supabase/storage bucket writes. */
type DownloadRecord = { key:string; owner:string; source:PodcastSource; bytes:number; createdAt:number; file:string; mime?:string; backend:'opfs'|'idb' };
type DownloadState = {phase:'idle'|'downloading'|'ready'|'error'; bytes:number; total:number|null; error?:string};
const DB='mypro-offline-podcasts-v1';
const STALE_PARTIAL_MS=30*60*1000;
type PartialFile=Pick<DownloadRecord,'file'|'backend'|'owner'>&{touched:number};
const MAX_BYTES=512*1024*1024;
const CHUNK=1024*1024;
const inflight=new Map<string,AbortController>();
const state=new Map<string,DownloadState>();
const listeners=new Set<()=>void>();
const emit=()=>listeners.forEach(fn=>fn());
const putState=(key:string,s:DownloadState)=>{state.set(key,s);emit();};
function database():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    if(!globalThis.indexedDB){reject(new Error('Device storage is unavailable.'));return;}
    const req=indexedDB.open(DB,2);
    req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains('records'))db.createObjectStore('records',{keyPath:'key'});if(!db.objectStoreNames.contains('chunks'))db.createObjectStore('chunks');if(!db.objectStoreNames.contains('partials'))db.createObjectStore('partials',{keyPath:'file'});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
async function tx<T>(store:'records'|'chunks'|'partials',mode:IDBTransactionMode,run:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
  const db=await database();
  return new Promise((resolve,reject)=>{
    const t=db.transaction(store,mode);const req=run(t.objectStore(store));
    t.oncomplete=()=>{db.close();resolve(req.result);};t.onerror=t.onabort=()=>{db.close();reject(t.error??req.error??new Error('Storage operation failed.'));};
  });
}
const record=(key:string)=>tx<DownloadRecord|undefined>('records','readonly',s=>s.get(key));
const records=()=>tx<DownloadRecord[]>('records','readonly',s=>s.getAll());
const touchPartial=(p:PartialFile)=>tx('partials','readwrite',s=>s.put(p));
async function folder(){return (await navigator.storage.getDirectory()).getDirectoryHandle('mypro-podcasts',{create:true});}
async function cleanChunks(file:string){
  const db=await database();
  await new Promise<void>((resolve,reject)=>{
    const t=db.transaction('chunks','readwrite'),s=t.objectStore('chunks');
    const r=s.openCursor(IDBKeyRange.bound(file+':',file+':\uffff'));
    r.onsuccess=()=>{const c=r.result;if(c){c.delete();c.continue();}};
    t.oncomplete=()=>{db.close();resolve();};t.onerror=t.onabort=()=>{db.close();reject(t.error);};
  });
}
async function clearFile(r:Pick<DownloadRecord,'backend'|'file'>){
  if(r.backend==='opfs'){try{await (await folder()).removeEntry(r.file);}catch(e){if(!(e instanceof DOMException&&e.name==='NotFoundError'))throw e;}}
  else await cleanChunks(r.file);
}
async function sweepPartials(owner:string){
  const partials=await tx<PartialFile[]>('partials','readonly',s=>s.getAll());
  const ready=await records();
  for(const p of partials){
    if(p.owner!==owner||Date.now()-p.touched<STALE_PARTIAL_MS)continue;
    if(!ready.some(r=>r.file===p.file))await clearFile(p);
    await tx('partials','readwrite',s=>s.delete(p.file));
  }
}
export function downloadOwner(){try{return JSON.parse(localStorage.getItem('mypro.session')??'null')?.user?.id??'guest';}catch{return 'guest';}}
export function downloadKey(item:string,owner=downloadOwner()){return JSON.stringify([owner,item]);}
export interface DownloadTransport { (source:PodcastSource,signal:AbortSignal,onSource?:(source:PodcastSource)=>void):Promise<Response> }
const direct:DownloadTransport=(source,signal)=>fetch(publicHttps(source.audioUrl),{signal,mode:'cors',credentials:'omit',redirect:'follow'});
export async function startPodcastDownload(key:string,source:PodcastSource,transport:DownloadTransport=direct){
  // Android Chromium and modern browsers coordinate concurrent tabs with Web
  // Locks; a single WebView uses the in-memory guard as well.
  if(navigator.locks?.request){return navigator.locks.request('mypro-podcast:'+key,{ifAvailable:true},async lock=>{
    if(!lock){putState(key,{phase:'error',bytes:0,total:source.bytes,error:'This episode is being downloaded in another window.'});return;}
    await runPodcastDownload(key,source,transport);
  });}
  return runPodcastDownload(key,source,transport);
}
async function runPodcastDownload(key:string,source:PodcastSource,transport:DownloadTransport){
  if(inflight.has(key))return;
  publicHttps(source.feed);publicHttps(source.audioUrl);
  const owner=downloadOwner();if(JSON.parse(key)[0]!==owner)throw new Error('Account changed before download.');
  const ctrl=new AbortController();inflight.set(key,ctrl);
  let bytes=0,total=source.bytes, writer:FileSystemWritableFileStream|undefined;
  const file=typeof crypto.randomUUID==='function'?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  let backend:DownloadRecord['backend']='idb';
  let committed=false;
  putState(key,{phase:'downloading',bytes,total});
  try{
    void sweepPartials(owner).catch(()=>{});
    const old=await record(key);
    if(old){if(old.source.guid===source.guid&&old.source.audioUrl===source.audioUrl){putState(key,{phase:'ready',bytes:old.bytes,total:old.bytes});return;}throw new Error('Remove the previous audio download before changing sources.');}
    if(total&&total>MAX_BYTES)throw new Error('Episode exceeds the 512 MB download limit.');
    try{await navigator.storage?.persist?.();const estimate=await navigator.storage?.estimate?.();if(total&&estimate?.quota&&estimate.usage!==undefined&&estimate.quota-estimate.usage<total+CHUNK)throw new Error('Not enough device storage.');}catch(e){if(e instanceof Error&&e.message==='Not enough device storage.')throw e;}
    const response=await transport(source,ctrl.signal,updated=>{source=updated;});
    if(response.status!==200||response.type==='opaque'||!response.body)throw new Error(`Publisher audio download failed (HTTP ${response.status}).`);
    // The authenticated relay performs its own publisher/redirect verification.
    if(transport===direct){try{publicHttps(response.url ||source.audioUrl);}catch(e){await response.body.cancel();throw e;}}
    const contentType=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if(!contentType?.startsWith('audio/'))throw new Error('Publisher did not return an audio file.');
    const length=Number(response.headers.get('content-length'));
    if(length>0&&Number.isSafeInteger(length)){
      total=length;
    }
    if(total&&total>MAX_BYTES){await response.body.cancel();throw new Error('Episode exceeds the 512 MB download limit.');}
    if(typeof navigator.storage?.getDirectory==='function'&&typeof globalThis.FileSystemFileHandle?.prototype?.createWritable==='function'){
      try{await folder();backend='opfs';}catch{backend='idb';}
    }
    await touchPartial({file,backend,owner,touched:Date.now()});
    if(backend==='opfs')writer=await (await (await folder()).getFileHandle(file,{create:true})).createWritable();
    const reader=response.body.getReader();let n=0,lastUpdate=0,lastTouch=Date.now();
    try{
      for(;;){
        const {value,done}=await reader.read();if(done)break;if(ctrl.signal.aborted)throw new DOMException('Cancelled','AbortError');
        bytes+=value.byteLength;if(bytes>MAX_BYTES||(total&&bytes>total))throw new Error('Unexpected audio length or file too large.');
        if(writer)await writer.write(new Uint8Array(value));
        else for(let i=0;i<value.length;i+=CHUNK)await tx('chunks','readwrite',s=>s.put(new Blob([new Uint8Array(value.slice(i,i+CHUNK))],{type:contentType}),file+':'+String(n++).padStart(9,'0')));
        if(Date.now()-lastTouch>60_000){lastTouch=Date.now();await touchPartial({file,backend,owner,touched:lastTouch});}
        if(Date.now()-lastUpdate>140){lastUpdate=Date.now();putState(key,{phase:'downloading',bytes,total});}
      }
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    if(!bytes||(total&&bytes!==total))throw new Error('Audio download was incomplete.');
    if(ctrl.signal.aborted||downloadOwner()!==owner)throw new DOMException('Cancelled','AbortError');
    await writer?.close();writer=undefined;
    await tx('records','readwrite',s=>s.put({key,owner,source,bytes,createdAt:Date.now(),file,backend,mime:contentType} satisfies DownloadRecord));
    committed=true;await tx('partials','readwrite',s=>s.delete(file)).catch(()=>{});putState(key,{phase:'ready',bytes,total:bytes});
  }catch(e){
    await writer?.abort().catch(()=>{});ctrl.abort();
    if(!committed){try{await clearFile({file,backend});await tx('partials','readwrite',s=>s.delete(file));}catch{/* stale partial cleanup retries later */}}
    putState(key,{phase:ctrl.signal.aborted&&e instanceof DOMException&&e.name==='AbortError'?'idle':'error',bytes:0,total,error:e instanceof Error?e.message:'Download failed.'});
  }finally{inflight.delete(key);emit();}
}
export function cancelPodcastDownload(key:string){inflight.get(key)?.abort();}
export async function deletePodcastDownload(key:string){
  if(inflight.has(key))throw new Error('Cancel the active download first.');
  const r=await record(key);if(r&&r.owner===downloadOwner()){await clearFile(r);await tx('records','readwrite',s=>s.delete(key));}
  putState(key,{phase:'idle',bytes:0,total:null});
}
export async function openPodcastAudio(key:string):Promise<{blob:Blob;source:PodcastSource}|null>{
  const r=await record(key);if(!r||r.owner!==downloadOwner())return null;
  let parts:Blob[];
  try{parts=r.backend==='opfs'?[await (await (await folder()).getFileHandle(r.file)).getFile()]:await tx<Blob[]>('chunks','readonly',s=>s.getAll(IDBKeyRange.bound(r.file+':',r.file+':\uffff')));}
  catch(e){if(e instanceof DOMException&&e.name==='NotFoundError'){await deletePodcastDownload(key);throw new Error('Device removed the downloaded file. Download again.');}throw e;}
  const blob=new Blob(parts,{type:r.mime??'audio/mpeg'});
  if(blob.size!==r.bytes){await deletePodcastDownload(key);throw new Error('Offline audio was missing or incomplete. Download again.');}
  return {blob,source:r.source};
}
export function usePodcastDownload(item:string){
  const key=downloadKey(item);const [stored,setStored]=useState<DownloadRecord|null>(null),[used,setUsed]=useState(0),[all,setAll]=useState<DownloadRecord[]>([]),[,tick]=useState(0);
  useEffect(()=>{
    let alive=true;
    const refresh=()=>{tick(n=>n+1);void records().then(rs=>{if(!alive)return;setStored(rs.find(r=>r.key===key)??null);const own=rs.filter(r=>r.owner===downloadOwner());setUsed(own.reduce((a,r)=>a+r.bytes,0));setAll(own);}).catch(()=>{});};
    refresh();void sweepPartials(downloadOwner()).catch(()=>{});listeners.add(refresh);return()=>{alive=false;listeners.delete(refresh);};
  },[key]);
  return {key,stored,used,all,state:state.get(key)??{phase:stored?'ready':'idle',bytes:stored?.bytes??0,total:stored?.bytes??null} as DownloadState};
}
