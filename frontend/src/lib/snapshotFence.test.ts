import {describe,it,expect} from 'vitest';
import {beginSnapshot,isLatestSnapshot} from './snapshotFence';
describe('shared snapshot refresh fence',()=>{
 it('invalidates an old response in a different tab after a newer receipt',()=>{
  const values=new Map<string,string>();
  const tab=()=>({setItem:(k:string,v:string)=>{values.set(k,v);},getItem:(k:string)=>values.get(k)??null});
  const a=tab(),b=tab();
  const old=beginSnapshot(a,'owner:ledger','old');
  const fresh=beginSnapshot(b,'owner:ledger','receipt');
  expect(isLatestSnapshot(a,old)).toBe(false);
  expect(isLatestSnapshot(b,fresh)).toBe(true);
  const other=beginSnapshot(a,'owner:health','health');
  expect(isLatestSnapshot(b,fresh)).toBe(true);
  expect(isLatestSnapshot(a,other)).toBe(true);
 });
});
