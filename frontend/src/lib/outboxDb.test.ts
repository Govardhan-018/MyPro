import {describe,it,expect,vi,afterEach} from 'vitest';
import {importQueue,settleQueue,mergeQueueSpool,discardBlockedDomainChain} from './outboxDb';
import type {OutboxOp} from './outbox';
const op=(id:string):OutboxOp=>({id,kind:'habit.day',habitId:'h',date:'2027-01-02',done:true,before:false,at:'2027-01-02T00:00:00Z'});
/** Transaction double: writes become visible only on commit. Not a browser. */
function dbDouble(){
 const rows=new Map<string,unknown>();let fail=false;let opened=false;
 const db={close(){},objectStoreNames:{contains:()=>opened},createObjectStore(){opened=true;},transaction(){
   let staged:unknown,aborted=false;
   const tx:any={error:null,abort(){aborted=true;queueMicrotask(()=>tx.onabort?.());}};
   tx.objectStore=()=>({
     get(owner:string){const r:any={};queueMicrotask(()=>{r.result=structuredClone(rows.get(owner));r.onsuccess?.();queueMicrotask(()=>{if(aborted)return;if(fail){fail=false;tx.error=new Error('quota');tx.onabort?.();return;}if(staged)rows.set((staged as any).owner,structuredClone(staged));tx.oncomplete?.();});});return r;},
     put(value:unknown){staged=structuredClone(value);return {};}
   });return tx;
 }};
 return {idb:{open(){const req:any={result:db};queueMicrotask(()=>{if(!opened)req.onupgradeneeded?.();req.onsuccess?.();});return req;}},fail:()=>{fail=true;}};
}
afterEach(()=>vi.unstubAllGlobals());
describe('transactional outbox',()=>{
 it('imports a synchronous journal idempotently and preserves original sequence',()=>{
   const row={owner:'a',ops:[] as OutboxOp[],next:0};
   mergeQueueSpool(row,[op('first'),op('second')]);
   expect(mergeQueueSpool(row,[op('first'),op('third')]).map(o=>[o.id,o.sequence])).toEqual([['first',1],['second',2],['third',3]]);
 });
 it('retains independent owner queues, block/retry, and exact receipt removal',async()=>{
   const d=dbDouble();vi.stubGlobal('indexedDB',d.idb);
   await importQueue('alice',[op('a'),op('b')]);
   await importQueue('bob',[op('c')]);
   expect((await importQueue('alice',[op('a')])).map(o=>o.id)).toEqual(['a','b']);
   expect((await settleQueue('alice','a','block'))[0].blocked).toBe(true);
   expect((await settleQueue('alice','a','retry'))[0].blocked).toBe(false);
   expect((await settleQueue('alice','a','remove')).map(o=>o.id)).toEqual(['b']);
   expect((await importQueue('bob',[])).map(o=>o.id)).toEqual(['c']);
 });
 it('aborted import leaves prior queue intact',async()=>{
   const d=dbDouble();vi.stubGlobal('indexedDB',d.idb);
   await importQueue('a',[op('first')]);d.fail();
   await expect(importQueue('a',[op('second')])).rejects.toThrow('quota');
   expect((await importQueue('a',[])).map(o=>o.id)).toEqual(['first']);
 });
});

it('atomically discards a blocked domain chain; an aborted transaction retains all changes',async()=>{
 const d=dbDouble();vi.stubGlobal('indexedDB',d.idb);
 const domain=(id:string,entityId:string,blocked=false):OutboxOp=>({id,kind:'domain.change',domain:'health',entityId,blocked,cipher:{iv:[],data:''},at:'2027-01-02T00:00:00Z'});
 await importQueue('a',[domain('parent','episode',true),domain('child','episode'),domain('other','another')]);
 d.fail();await expect(discardBlockedDomainChain('a','parent')).rejects.toThrow('quota');
 expect((await importQueue('a',[])).map(o=>o.id)).toEqual(['parent','child','other']);
 expect((await discardBlockedDomainChain('a','parent')).map(o=>o.id)).toEqual(['other']);
});
