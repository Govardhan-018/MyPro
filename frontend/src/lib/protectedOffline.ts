/** Device-private working storage for all protected offline domains. The key is
 * non-extractable and stored by IndexedDB structured clone; ciphertext is
 * authenticated against owner/domain/record. This is not a cloud backup or an
 * XSS boundary. Never create a key while decrypting an old record. */
import { offlineOwner, offlineGeneration } from './offlineStore';
import {beginSnapshot,isLatestSnapshot,type SnapshotFence} from './snapshotFence';
export type ProtectedDomain = 'health'|'ledger'|'schedules';
export type Cipher = {iv:number[]; data:string};
const DB='mypro-protected-offline-v1';
type KeyRow={owner:string;key:CryptoKey};
type DataRow={owner:string;domain:ProtectedDomain;cipher:Cipher};
function open():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{
 const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>{r.result.createObjectStore('keys',{keyPath:'owner'});r.result.createObjectStore('snapshots',{keyPath:['owner','domain']});};
 r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new Error('Device storage busy'));r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result);};
});}
function assertOwner(owner:string){if(offlineOwner()!==owner)throw new Error('Account changed');}
async function access<T>(store:string,mode:IDBTransactionMode,fn:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
 const generation=offlineGeneration();const db=await open();if(generation!==offlineGeneration()){db.close();throw new Error('Account changed');}return new Promise((resolve,reject)=>{let tx:IDBTransaction;try{tx=db.transaction(store,mode);}catch(e){db.close();reject(e);return;}let r:IDBRequest<T>;try{r=fn(tx.objectStore(store));}catch(e){tx.abort();db.close();reject(e);return;}tx.oncomplete=()=>{db.close();resolve(r.result);};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error??new Error('Device storage unavailable'));};});
}
async function keyFor(owner:string,create=false):Promise<CryptoKey>{
 const generation=offlineGeneration();const check=()=>{assertOwner(owner);if(generation!==offlineGeneration())throw new Error('Account changed');};
 check();const existing=await access<KeyRow|undefined>('keys','readonly',s=>s.get(owner));check();if(existing)return existing.key;
 if(!create)throw new Error('Device cache was cleared');
 const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 check(); // add, not put: concurrent tabs cannot replace another key.
 try{await access('keys','readwrite',s=>s.add({owner,key}));}catch{const prior=await access<KeyRow|undefined>('keys','readonly',s=>s.get(owner));if(!prior)throw new Error('Device encryption unavailable');check();return prior.key;}
 check();return key;
}
const aad=(owner:string,scope:string)=>new TextEncoder().encode('mypro-protected-v1:'+owner+':'+scope);
export async function seal(owner:string,scope:string,value:unknown):Promise<Cipher>{
 const generation=offlineGeneration();const key=await keyFor(owner,true),iv=crypto.getRandomValues(new Uint8Array(12));
 const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(owner,scope)},key,new TextEncoder().encode(JSON.stringify(value)));
 assertOwner(owner);if(generation!==offlineGeneration())throw new Error('Account changed');const arr=new Uint8Array(bytes);let binary="";for(let i=0;i<arr.length;i+=8192)binary+=String.fromCharCode(...arr.subarray(i,i+8192));return {iv:Array.from(iv),data:btoa(binary)};
}
export async function unseal<T>(owner:string,scope:string,cipher:Cipher):Promise<T>{
 const generation=offlineGeneration();const key=await keyFor(owner);const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(cipher.iv),additionalData:aad(owner,scope)},key,Uint8Array.from(atob(cipher.data),c=>c.charCodeAt(0)));
 assertOwner(owner);if(generation!==offlineGeneration())throw new Error('Account changed');return JSON.parse(new TextDecoder().decode(raw)) as T;
}
type RefreshTicket=SnapshotFence&{generation:number};
const revisions=new Map<string,RefreshTicket>();
const fenceKey=(owner:string,domain:ProtectedDomain)=>`mypro.protected.refresh.${owner}.${domain}`;
export function startProtectedRefresh(owner:string,domain:ProtectedDomain):RefreshTicket{
 assertOwner(owner);
 const key=fenceKey(owner,domain),id=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
 const ticket={...beginSnapshot(localStorage,key,id),generation:offlineGeneration()};
 revisions.set(key,ticket);return ticket;
}
export async function getProtected<T>(owner:string,domain:ProtectedDomain):Promise<T|null>{
 assertOwner(owner);const row=await access<DataRow|undefined>('snapshots','readonly',s=>s.get([owner,domain]));
 return row?unseal<T>(owner,'snapshot:'+domain,row.cipher):null;
}
export async function putProtected<T>(owner:string,domain:ProtectedDomain,value:T,refresh?:RefreshTicket):Promise<boolean>{
 assertOwner(owner);const token=refresh??startProtectedRefresh(owner,domain);
 const latest=()=>offlineOwner()===owner&&token.generation===offlineGeneration()&&token.key===fenceKey(owner,domain)&&isLatestSnapshot(localStorage,token);
 if(!latest())return false;
 const cipher=await seal(owner,'snapshot:'+domain,value);
 if(!latest())return false;
 let wrote=false;
 await access('snapshots','readwrite',s=>{
  // Recheck after opening the transaction, not just before encryption. If a
  // second tab has fetched a newer row, leave the confirmed snapshot alone.
  if(!latest())return s.get([owner,domain]);
  wrote=true;return s.put({owner,domain,cipher});
 });
 return wrote&&latest();
}
/** Erase keys and snapshots together. In-flight writers are fenced by owner
 * change and the caller serializes logout with transport. Old encrypted
 * journals cannot be decrypted with a later login's newly generated key. */
export async function clearProtected(owner:string):Promise<void>{
 const db=await open();await new Promise<void>((resolve,reject)=>{
 const tx=db.transaction(['keys','snapshots'],'readwrite');tx.objectStore('keys').delete(owner);
 for(const domain of ['health','ledger','schedules'] as const){revisions.delete(fenceKey(owner,domain));try{localStorage.removeItem(fenceKey(owner,domain));}catch{/* opaque metadata only */}tx.objectStore('snapshots').delete([owner,domain]);}
 tx.oncomplete=()=>{db.close();resolve();};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error);};
 });
}

/** Fill missing domains on a successful signed-in online start, even if the
 * user hasn't opened these tabs yet. Never replace a newer view refresh. */
export async function prewarmProtected(owner:string,api:ReturnType<typeof import('./ownerApi').apiForOwner>):Promise<void>{
 if(navigator.onLine===false)return;
 const loaders={health:()=>api.health.records(),ledger:()=>api.ledger.list(),schedules:()=>api.schedules.list()};
 await Promise.allSettled((Object.keys(loaders) as ProtectedDomain[]).map(async domain=>{
  if(await getProtected(owner,domain)!==null||revisions.has(fenceKey(owner,domain)))return;
  const token=startProtectedRefresh(owner,domain);
  const rows=await loaders[domain]();
  if(offlineOwner()===owner)await putProtected(owner,domain,rows,token);
 }));
}
