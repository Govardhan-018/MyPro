// @vitest-environment jsdom
import {it,expect,vi} from 'vitest';
import type {OutboxOp} from './outbox';
const db=vi.hoisted(()=>({rows:[] as OutboxOp[]}));
vi.mock('./env',()=>({isApiConfigured:true}));
vi.mock('./outboxDb',()=>({importQueue:async(_owner:string,ops:OutboxOp[])=>{db.rows.push(...ops);return db.rows.slice();},settleQueue:vi.fn(),discardBlockedDomainChain:vi.fn()}));
import {outbox} from './outbox';
import {setOfflineOwner} from './offlineStore';
it('commits a protected operation while the transport lock is held by a stalled network request',async()=>{
 vi.useFakeTimers();localStorage.setItem('mypro.session',JSON.stringify({user:{id:'alice'}}));setOfflineOwner('alice');
 const request=vi.fn(()=>new Promise(()=>{})); // the network transport owns the lock
 Object.defineProperty(navigator,'locks',{configurable:true,value:{request}});
 try{
  const result=await Promise.race([outbox.pushDomain({kind:'domain.change',domain:'ledger',entityId:'entry',cipher:{iv:[],data:'encrypted'}},'local-operation'),Promise.resolve().then(()=>Promise.resolve()).then(()=>Promise.resolve()).then(()=>Promise.resolve()).then(()=>false)]);
  expect(result).toBe(true);
  expect(db.rows.map(o=>o.id)).toEqual(['local-operation']);
  expect(request).not.toHaveBeenCalled();
 }finally{delete (navigator as any).locks;setOfflineOwner(null);localStorage.clear();vi.clearAllTimers();vi.useRealTimers();}
});
