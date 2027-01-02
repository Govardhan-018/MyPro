import {describe,it,expect} from 'vitest';
import {chainDomainChange,type DomainChange,type PendingDomain} from './domainOffline';
const old={id:'entry',amount:100,note:'original',updated_at:'v1'};
const changed={...old,amount:200};
const prior:PendingDomain={id:'op1',entityId:old.id,change:{action:'edit',payload:{amount:200},before:old,projection:changed}};
const edit=(before:DomainChange['before']):DomainChange=>{const projection={...changed,note:'edited'};return {action:'edit',payload:{note:'edited'},before,projection};};
describe('protected domain causal replay',()=>{
 it('rejects a stale full-row edit rather than inheriting another tab’s receipt',()=>{
   expect(()=>chainDomainChange(edit(old),prior)).toThrow('newer saved change');
 });
 it('chains edits based on the actual pending projection',()=>{
   expect(chainDomainChange(edit(changed),prior).previous).toBe('op1');
 });
 it('keeps deliberate restoration of a pending deleted episode possible',()=>{
   expect(chainDomainChange({...edit(old),action:'restore_episode'},{...prior,change:{...prior.change,projection:null}}).previous).toBe('op1');
 });
 it('rejects dependents of a blocked operation',()=>{
   expect(()=>chainDomainChange(edit(changed),{...prior,blocked:true})).toThrow('Review');
 });
});
