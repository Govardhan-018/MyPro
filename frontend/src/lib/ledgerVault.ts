import {createApi,type LedgerInput,type LedgerRow} from '@mypro/shared';
import {client} from './client';
import {offlineOwner} from './offlineStore';

/** Opt-in private Ledger-only cache. No secret or plaintext is stored; the
 * passphrase-derived key lives solely in the mounted view's vault handle. */
export interface LedgerDraft {id:string;body:LedgerInput;state:'pending'|'attempted'|'blocked'}
export interface VaultData {rows:LedgerRow[]|null;savedAt:string|null;drafts:LedgerDraft[]}
interface CipherRow {owner:string;version:1;salt:Uint8Array<ArrayBuffer>;iv:Uint8Array<ArrayBuffer>;cipher:ArrayBuffer}
const DB='mypro-ledger-vault-v1',STORE='encrypted';
const empty=():VaultData=>({rows:null,savedAt:null,drafts:[]});
const aad=(owner:string)=>new TextEncoder().encode('mypro-ledger-v1:'+owner);
const requireOwner=(owner:string)=>{if(offlineOwner()!==owner)throw new Error('Account changed');};

async function db():Promise<IDBDatabase>{
 return new Promise((resolve,reject)=>{
  const r=indexedDB.open(DB,1);let blocked=false;
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains(STORE))r.result.createObjectStore(STORE,{keyPath:'owner'});};
  r.onblocked=()=>{blocked=true;reject(new Error('Private storage busy'));};
  r.onerror=()=>reject(r.error);r.onsuccess=()=>{if(blocked){r.result.close();return;}r.result.onversionchange=()=>r.result.close();resolve(r.result);};
 });
}
async function read(owner:string):Promise<CipherRow|undefined>{
 const d=await db();return new Promise((resolve,reject)=>{
  const tx=d.transaction(STORE,'readonly'),r=tx.objectStore(STORE).get(owner);
  tx.oncomplete=()=>{d.close();resolve(r.result as CipherRow|undefined);};
  tx.onerror=tx.onabort=()=>{d.close();reject(tx.error??new Error('Private storage unavailable'));};
 });
}
async function write(row:CipherRow):Promise<void>{
 const d=await db();return new Promise((resolve,reject)=>{
  const tx=d.transaction(STORE,'readwrite');tx.objectStore(STORE).put(row);
  tx.oncomplete=()=>{d.close();resolve();};tx.onerror=tx.onabort=()=>{d.close();reject(tx.error??new Error('Private storage unavailable'));};
 });
}
export async function ledgerVaultExists(owner:string){requireOwner(owner);return !!await read(owner);}
export async function deriveLedgerKey(passphrase:string,salt:Uint8Array<ArrayBuffer>):Promise<CryptoKey>{
 const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(passphrase),'PBKDF2',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:310_000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function encryptLedger(owner:string,key:CryptoKey,salt:Uint8Array<ArrayBuffer>,data:VaultData):Promise<CipherRow>{
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(owner)},key,new TextEncoder().encode(JSON.stringify(data)));
 return {owner,version:1,salt,iv,cipher};
}
export async function decryptLedger(owner:string,key:CryptoKey,row:CipherRow):Promise<VaultData>{
 if(row.owner!==owner||row.version!==1)throw new Error('Private cache belongs to another account');
 const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:aad(owner)},key,row.cipher);
 const result=JSON.parse(new TextDecoder().decode(bytes)) as VaultData;
 if(!Array.isArray(result.drafts)||!(result.rows===null||Array.isArray(result.rows)))throw new Error('Private cache is invalid');
 if(result.rows?.some(r=>r.user_id!==owner))throw new Error('Private cache owner mismatch');
 return result;
}
export interface LedgerVault {data():Promise<VaultData>;update(fn:(data:VaultData)=>VaultData):Promise<VaultData>;close():void}
export async function openLedgerVault(owner:string,passphrase:string,create:boolean):Promise<LedgerVault>{
 requireOwner(owner);
 if(!crypto.subtle||!navigator.locks||!globalThis.indexedDB)throw new Error('Protected offline storage unavailable on this device');
 const lock='mypro-ledger-vault:'+owner;
 const {salt,key}=await navigator.locks.request(lock,async()=>{
   requireOwner(owner);
   const existing=await read(owner);
   if(!existing&&!create)throw new Error('No private cache saved yet');
   if(existing&&create)throw new Error('Private cache already exists; unlock instead');
   if(create&&passphrase.length<12)throw new Error('Use a passphrase of at least 12 characters');
   const salt=existing?.salt??crypto.getRandomValues(new Uint8Array(16));
   const key=await deriveLedgerKey(passphrase,salt);requireOwner(owner);
   if(existing)await decryptLedger(owner,key,existing);
   else await write(await encryptLedger(owner,key,salt,empty()));
   return {salt,key};
 });
 let secret:CryptoKey|null=key;
 const access=()=>{requireOwner(owner);if(!secret)throw new Error('Private cache is locked');return secret;};
 return {
  async data(){const key=access(),row=await read(owner);access();if(!row)throw new Error('Private cache missing');return decryptLedger(owner,key,row);},
  async update(fn){return navigator.locks.request(lock,async()=>{
   const key=access(),row=await read(owner);if(!row)throw new Error('Private cache missing');
   const data=fn(await decryptLedger(owner,key,row));access();
   const encrypted=await encryptLedger(owner,key,salt,data);access();await write(encrypted);access();return data;
  });},
  close(){secret=null;},
 };
}
export function matchesLedgerDraft(row:LedgerRow,draft:LedgerDraft):boolean{
 const b=draft.body;
 return row.id===draft.id&&row.kind===b.kind&&row.amount_paise===b.amount_paise&&Date.parse(row.occurred_at)===Date.parse(b.occurred_at)&&
 row.person===b.person.trim()&&row.category===(b.category??'').trim()&&row.note===(b.note??'').trim()&&row.due_on===b.due_on&&
 row.iou_id===b.iou_id&&row.source===b.source&&row.reference_id===b.reference_id&&row.status===b.status&&
 (row.classification??null)===(b.classification??null);
}

/** Bind each request, including retries, to the vault's authenticated owner. */
export function ledgerApiForOwner(owner:string){
 return createApi(client.env,{
  async getAccessToken(){requireOwner(owner);const token=await client.auth.getAccessToken();requireOwner(owner);if((await client.auth.getSession())?.user.id!==owner)throw new Error('Account changed');requireOwner(owner);return token;},
  async handleUnauthorized(token){requireOwner(owner);const renewed=await client.auth.handleUnauthorized(token);requireOwner(owner);if((await client.auth.getSession())?.user.id!==owner)throw new Error('Account changed');requireOwner(owner);return renewed;},
  async getSession(){requireOwner(owner);const session=await client.auth.getSession();requireOwner(owner);return session?.user.id===owner?session:null;},
 }).api.ledger;
}
