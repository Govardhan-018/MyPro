import type { LocalRevisionRecord } from '@mypro/shared';

const DB='mypro-local-revisions-v1',STORE='history',DRAFT='drafts';
type Entry={owner:string;revision:LocalRevisionRecord};
function open():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    if(!globalThis.indexedDB){reject(new Error('Revision storage unavailable'));return;}
    const req=indexedDB.open(DB,2);let blocked=false;
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE)){const store=req.result.createObjectStore(STORE,{keyPath:['owner','revision.id']});store.createIndex('source',['owner','revision.library_item_id']);}if(!req.result.objectStoreNames.contains(DRAFT))req.result.createObjectStore(DRAFT);};
    req.onblocked=()=>{blocked=true;reject(new Error('Revision storage blocked'));};
    req.onerror=()=>reject(req.error);req.onsuccess=()=>{if(blocked){req.result.close();return;}req.result.onversionchange=()=>req.result.close();resolve(req.result);};
  });
}
export async function putLocalRevisionReceipt(owner:string,revision:LocalRevisionRecord):Promise<void>{
  const db=await open();
  return new Promise((resolve,reject)=>{
    try{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put({owner,revision} satisfies Entry);
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=tx.onerror=()=>{db.close();reject(tx.error??new Error('Revision cache write failed'));};
    }catch(e){db.close();reject(e);}
  });
}
export async function cachedLocalRevisions(owner:string,itemId:string):Promise<LocalRevisionRecord[]>{
  const db=await open();
  return new Promise((resolve,reject)=>{
    try{const tx=db.transaction(STORE,'readonly');const req=tx.objectStore(STORE).index('source').getAll([owner,itemId]);
      tx.oncomplete=()=>{db.close();resolve((req.result as Entry[]).map(x=>x.revision));};
      tx.onabort=tx.onerror=()=>{db.close();reject(tx.error??new Error('Revision cache read failed'));};
    }catch(e){db.close();reject(e);}
  });
}

// One checkpoint per owner + source, replaced only when the input/job identity changes.
export type RevisionCheckpoint={key:string;answers:Record<string,string>};
async function draftTransaction<T>(mode:IDBTransactionMode,run:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
 const db=await open();
 return new Promise((resolve,reject)=>{try{const tx=db.transaction(DRAFT,mode),req=run(tx.objectStore(DRAFT));tx.oncomplete=()=>{db.close();resolve(req.result);};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error??new Error('Revision checkpoint storage failed'));};}catch(e){db.close();reject(e);}});
}
export const readRevisionCheckpoint=(owner:string,source:string)=>draftTransaction<RevisionCheckpoint|undefined>('readonly',s=>s.get([owner,source]));
export const saveRevisionCheckpoint=(owner:string,source:string,draft:RevisionCheckpoint)=>draftTransaction('readwrite',s=>s.put(draft,[owner,source]));
