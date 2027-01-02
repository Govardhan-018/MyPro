// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,it,expect,vi} from 'vitest';
import type {LibraryItem} from '../../types/library';
import type {KnowledgeGroup} from '../../lib/knowledgeGroups';
const mock=vi.hoisted(()=>({calls:[] as string[],draft:undefined as any,fail:true,push:vi.fn(()=>true)}));
vi.mock('../../lib/offlineStore',()=>({offlineOwner:()=> 'owner',offlineGeneration:()=>1}));
vi.mock('../../lib/ownerApi',()=>({apiForOwner:()=>({reader:{localRevisions:async()=>[]}})}));
vi.mock('../../lib/outbox',()=>({uuid:()=> '11111111-1111-4111-8111-111111111111',isUuid:()=>true,outbox:{push:mock.push,pendingFor:()=>[],subscribe:()=>()=>{}}}));
vi.mock('../../lib/localRevisionCache',()=>({cachedLocalRevisions:async()=>[],putLocalRevisionReceipt:async()=>{},readRevisionCheckpoint:async()=>mock.draft,saveRevisionCheckpoint:async(_a:string,_b:string,v:any)=>{mock.draft=structuredClone(v);}}));
vi.mock('../../lib/localAi',()=>({localAiRequest:(action:string,p:any)=>{
 const model={id:'gemma',name:'Gemma',version:'1',installed:true,supported:true,contextTokens:1280,maxInputChars:1600};
 if(action==='status')return {promise:Promise.resolve({selected:'gemma',models:[model]}),cancel:()=>{}};
 mock.calls.push(p.input);
 if(mock.fail&&mock.calls.length===2)return{promise:Promise.reject(new Error('Local model interrupted')),cancel:()=>{}};
 return {promise:Promise.resolve({text:'A complete useful sentence about the marked material.',model:'Gemma',version:'1'}),cancel:()=>{}};
}}));
vi.mock('../../lib/shell',()=>({inShell:true,shellVersion:'1.6'}));
vi.mock('../../utils/pdfStorage',()=>({loadExtractedText:vi.fn()}));
vi.mock('../../lib/readerCache',()=>({readReaderCache:()=>null}));
vi.mock('../../lib/localRevisionPages',()=>({prepareRevisionPages:vi.fn()}));
import {LocalRevisionPanel} from './LocalRevisionPanel';
describe('local revision recovery',()=>{
 it('uses marks by default, clears failed progress, and resumes persisted answers without rerunning them',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const sourceId='11111111-1111-4111-8111-111111111111';
  const item={id:sourceId,title:'Book',type:'Books',currentPage:25,pdfFileName:'book.pdf'} as LibraryItem;
  const group:KnowledgeGroup={key:'book',title:'Book',sourceType:'book',kinds:{Note:2},lastAt:0,entries:[1,2].map(page=>({id:'mark'+page,sourceId,sourceType:'book',kind:'Note',page,text:('Useful marked material '+page+'. ').repeat(65),bookTitle:'Book',tags:[],tone:'lavender' as const,date:''}))};
  const host=document.createElement('div'),root=createRoot(host);
  await act(async()=>root.render(<LocalRevisionPanel group={group} item={item} renderNote={t=>t}/>));
  expect(host.querySelector('input')?.checked).toBe(false);
  const button=(label:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===label)!;
  await act(async()=>{button('Generate offline').click();await new Promise(r=>setTimeout(r,100));});
  expect(host.textContent).toContain('Local model interrupted');expect(host.textContent).not.toContain('Writing new or changed sections');
  expect(mock.draft&&Object.keys(mock.draft.answers).length).toBe(1);
  expect(mock.push).not.toHaveBeenCalled();
  const first=mock.calls[0];mock.fail=false;
  await act(async()=>{button('Retry').click();await new Promise(r=>setTimeout(r,160));});
  expect(mock.calls.filter(c=>c===first)).toHaveLength(1);
  expect(mock.push).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Saved on this device');
  await act(async()=>root.unmount());vi.unstubAllGlobals();
 });
});
