import type { OutboxOp } from './outbox';

const DB='mypro-outbox-v2';
const STORE='queues';
interface QueueRow {owner:string;ops:OutboxOp[];next:number}

/** One owner row, one transactional read/modify/write. The caller serializes
 * transport with Web Locks; the DB itself serializes all queue updates. */
async function change<T>(owner:string, mutate:(row:QueueRow)=>T):Promise<T> {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    if(!globalThis.indexedDB){reject(new Error('IndexedDB unavailable'));return;}
    const req=indexedDB.open(DB,1);
    let blocked=false;
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE,{keyPath:'owner'});};
    req.onblocked=()=>{blocked=true;reject(new Error('Sync storage upgrade blocked'));};
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{if(blocked){req.result.close();return;}req.result.onversionchange=()=>req.result.close();resolve(req.result);};
  });
  return new Promise<T>((resolve,reject)=>{
    let tx:IDBTransaction;
    try{tx=db.transaction(STORE,'readwrite');}catch(e){db.close();reject(e);return;}
    const store=tx.objectStore(STORE),read=store.get(owner);
    let value:T;
    read.onsuccess=()=>{
      try {
        const row=(read.result??{owner,ops:[],next:0}) as QueueRow;
        if(row.owner!==owner||!Array.isArray(row.ops)||!Number.isSafeInteger(row.next))throw new Error('Sync queue needs recovery');
        value=mutate(row);store.put(row);
      }catch{tx.abort();}
    };
    tx.oncomplete=()=>{db.close();resolve(value!);};
    tx.onabort=tx.onerror=()=>{db.close();reject(tx.error??new Error('Sync storage transaction aborted'));};
  });
}
export function mergeQueueSpool(row:QueueRow, spool:OutboxOp[]):OutboxOp[]{
  const seen=new Set(row.ops.map(op=>op.id));
  for(const op of spool)if(!seen.has(op.id)){
    seen.add(op.id);row.ops.push({...op,sequence:++row.next});
  }
  return row.ops.slice();
}
export const importQueue=(owner:string,spool:OutboxOp[])=>change(owner,row=>mergeQueueSpool(row,spool));
/** A receipt removes only the exact operation, never neighboring writes. */
export const settleQueue=(owner:string,id:string,action:'block'|'retry'|'remove')=>change(owner,row=>{
  const index=row.ops.findIndex(op=>op.id===id);
  if(index>=0){
    if(action==='remove')row.ops.splice(index,1);
    else row.ops[index]={...row.ops[index],blocked:action==='block'};
  }
  return row.ops.slice();
});


/** Explicit discard of a blocked protected mutation and its same-entity
 * dependents is one transaction, including crash or quota failure. */
export const discardBlockedDomainChain=(owner:string,id:string)=>change(owner,row=>{
  const root=row.ops.find(op=>op.id===id&&op.kind==='domain.change'&&op.blocked);
  if(root?.kind!=='domain.change')throw new Error('Earlier change no longer blocked');
  row.ops=row.ops.filter(op=>op.kind!=='domain.change'||op.domain!==root.domain||op.entityId!==root.entityId);
  return row.ops.slice();
});
