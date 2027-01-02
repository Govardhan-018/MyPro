/** Explicit, device-only encrypted Health working cache. No server backup,
 * assistant access, plaintext browser storage, or automatic health upload.
 * This namespace/key is independent from Ledger. */
import type {HealthRecordInput,HealthRecordRow,HealthUpdateInput} from '@mypro/shared';
import {offlineOwner} from './offlineStore';
import {deriveLedgerKey} from './ledgerVault';
export type HealthDraft=
 | {id:string;kind:'create';input:HealthRecordInput;state:'pending'|'attempted'|'blocked'}
 | {id:string;kind:'continue';episodeId:string;input:HealthUpdateInput;state:'pending'|'attempted'|'blocked'};
export type HealthPrivateData={records:HealthRecordRow[]|null;savedAt:string|null;drafts:HealthDraft[]};
type Cipher={owner:string;salt:Uint8Array<ArrayBuffer>;iv:Uint8Array<ArrayBuffer>;cipher:ArrayBuffer};
const DB='mypro-health-private-v1',STORE='encrypted';
const check=(owner:string)=>{if(offlineOwner()!==owner)throw new Error('Health account changed');};
const aad=(owner:string)=>new TextEncoder().encode('mypro-health-private-v1:'+owner);
async function transact<T>(mode:IDBTransactionMode,work:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
 const db=await new Promise<IDBDatabase>((resolve,reject)=>{
  const r=indexedDB.open(DB,1);let blocked=false;
  r.onupgradeneeded=()=>r.result.createObjectStore(STORE,{keyPath:'owner'});
  r.onerror=()=>reject(r.error);r.onblocked=()=>{blocked=true;reject(new Error('Health storage busy'));};
  r.onsuccess=()=>{if(blocked){r.result.close();return;}r.result.onversionchange=()=>r.result.close();resolve(r.result);};
 });
 return new Promise((resolve,reject)=>{
  let tx:IDBTransaction;
  try{tx=db.transaction(STORE,mode);}catch(e){db.close();reject(e);return;}
  let r:IDBRequest<T>;try{r=work(tx.objectStore(STORE));}catch(e){tx.abort();db.close();reject(e);return;}
  tx.oncomplete=()=>{db.close();resolve(r.result);};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error??new Error('Health storage unavailable'));};
 });
}
const read=(owner:string)=>transact('readonly',s=>s.get(owner)) as Promise<Cipher|undefined>;
const write=(row:Cipher)=>transact('readwrite',s=>s.put(row));
const seal=async(owner:string,key:CryptoKey,salt:Uint8Array<ArrayBuffer>,data:HealthPrivateData):Promise<Cipher>=>{
 const iv=crypto.getRandomValues(new Uint8Array(12));
 return {owner,salt,iv,cipher:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(owner)},key,new TextEncoder().encode(JSON.stringify(data)))};
};
async function unseal(owner:string,key:CryptoKey,row:Cipher):Promise<HealthPrivateData>{
 if(row.owner!==owner)throw new Error('Health data owner mismatch');
 const data=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:aad(owner)},key,row.cipher))) as HealthPrivateData;
 if(!Array.isArray(data.drafts)||!(data.records===null||Array.isArray(data.records)))throw new Error('Health cache invalid');
 return data;
}
export const healthVaultExists=async(owner:string)=>{check(owner);return !!await read(owner);};
export interface HealthVault {data():Promise<HealthPrivateData>;update(fn:(d:HealthPrivateData)=>HealthPrivateData):Promise<HealthPrivateData>;close():void}
export async function openHealthVault(owner:string,passphrase:string,create:boolean):Promise<HealthVault>{
 check(owner);
 if(!crypto.subtle||!navigator.locks||!globalThis.indexedDB)throw new Error('Protected storage unavailable');
 const lock='mypro-health-private:'+owner;
 const {salt,key}=await navigator.locks.request(lock,async()=>{
  check(owner);const existing=await read(owner);
  if(create===!!existing)throw new Error('Health cache already exists or is missing');
  if(create&&passphrase.length<12)throw new Error('Use a passphrase of at least 12 characters');
  const salt=existing?.salt??crypto.getRandomValues(new Uint8Array(16));
  const key=await deriveLedgerKey(passphrase,salt);check(owner);
  if(existing)await unseal(owner,key,existing);
  else await write(await seal(owner,key,salt,{records:null,savedAt:null,drafts:[]}));
  check(owner);return {salt,key};
 });
 let secret:CryptoKey|null=key;
 const access=()=>{check(owner);if(!secret)throw new Error('Health cache locked');return secret;};
 return {
  async data(){const key=access(),row=await read(owner);access();if(!row)throw new Error('Health cache missing');const data=await unseal(owner,key,row);access();return data;},
  async update(fn){return navigator.locks.request(lock,async()=>{
    const key=access(),row=await read(owner);if(!row)throw new Error('Health cache missing');
    const data=fn(await unseal(owner,key,row));access();const cipher=await seal(owner,key,salt,data);access();await write(cipher);access();return data;
  });},
  close(){secret=null;},
 };
}
export async function eraseHealthVault(owner:string){
 check(owner);
 await navigator.locks.request('mypro-health-private:'+owner,async()=>{check(owner);await transact('readwrite',s=>s.delete(owner));});
}
