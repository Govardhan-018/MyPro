// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {deriveLedgerKey,encryptLedger,decryptLedger,matchesLedgerDraft,type LedgerDraft,type VaultData} from './ledgerVault';
import type {LedgerRow} from '@mypro/shared';
vi.mock('./client',()=>({client:{}}));
const draft:LedgerDraft={id:'stable-id',state:'pending',body:{kind:'expense',amount_paise:12345,person:'Private person',category:'food',note:'private note',occurred_at:'2027-01-02T00:00:00Z',due_on:null,iou_id:null,source:'manual',reference_id:null,status:'confirmed'}};
const row:LedgerRow={...draft.body,id:draft.id,user_id:'alice',created_at:'2027-01-02T00:00:00Z',updated_at:'2027-01-02T00:00:00Z'};
const data:VaultData={rows:[row],savedAt:row.updated_at,drafts:[draft]};
describe('private offline Ledger',()=>{
 it('encrypts data, uses distinct IVs and unlocks with the correct passphrase',async()=>{
   const salt=crypto.getRandomValues(new Uint8Array(16));
   const key=await deriveLedgerKey('long passphrase 123',salt);
   const a=await encryptLedger('alice',key,salt,data),b=await encryptLedger('alice',key,salt,data);
   expect(a.iv).not.toEqual(b.iv);
   expect(new TextDecoder().decode(a.cipher)).not.toContain('private note');
   expect(await decryptLedger('alice',key,a)).toEqual(data);
   const wrong=await deriveLedgerKey('incorrect passphrase',salt);
   await expect(decryptLedger('alice',wrong,a)).rejects.toThrow();
   await expect(decryptLedger('bob',key,{...a,owner:'bob'})).rejects.toThrow();
 });
 it('rejects tampering and other-owner confirmed records',async()=>{
   const salt=crypto.getRandomValues(new Uint8Array(16));
   const key=await deriveLedgerKey('long passphrase 123',salt);
   const a=await encryptLedger('alice',key,salt,data);
   new Uint8Array(a.cipher)[0]^=1;
   await expect(decryptLedger('alice',key,a)).rejects.toThrow();
   const b=await encryptLedger('alice',key,salt,{...data,rows:[{...row,user_id:'bob'}]});
   await expect(decryptLedger('alice',key,b)).rejects.toThrow('owner mismatch');
 });
 it('requires exact authoritative receipt, including integer paise and IOU reference',()=>{
   expect(matchesLedgerDraft(row,draft)).toBe(true);
   for(const changed of [{amount_paise:12346},{id:'different'},{iou_id:'other'},{note:'changed'},{status:'needs_review' as const}]){
      expect(matchesLedgerDraft({...row,...changed},draft)).toBe(false);
   }
 });
});
