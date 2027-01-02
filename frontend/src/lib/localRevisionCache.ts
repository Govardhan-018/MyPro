import type { LocalRevisionRecord } from '@mypro/shared';

const DB='mypro-local-revisions-v1',STORE='history';
type Entry={owner:string;revision:LocalRevisionRecord};
function open():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    if(!globalThis.indexedDB){reject(new Error('Revision storage unavailable'));return;}
    const req=indexedDB.open(DB,1);let blocked=false;
    req.onupgradeneeded=()=>{const store=req.result.createObjectStore(STORE,{keyPath:['owner','revision.id']});store.createIndex('source',['owner','revision.library_item_id']);};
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
