import {describe,it,expect} from 'vitest';
import { ApiError, matchesLocalRevision, type LocalRevisionInput } from '@mypro/shared';
import { drain, type OutboxOp } from './outbox';
import { LOCAL_REVISION_FORMAT, validatedRevisionText, collectRevisionEntries, makeRevisionParts, planLocalRevision, revisionFingerprint, revisionUnits, localRevisionWordCap, localRevisionWordCount, synthesisBatches, revisionPageNumbers, revisionBudget, revisionCheck, splitRevisionInput, trimRevisionText } from './localRevisionComposer';
import type { LibraryItem } from '../types/library';
import type { KnowledgeEntry } from './useKnowledge';

const part=(key:string,text:string)=>({key,text,hash:text});
const old:LocalRevisionInput={id:'v1',source_type:'book',parent_id:null,model:'model',model_version:'rev1',format_version:LOCAL_REVISION_FORMAT,source_fingerprint:'hash',sections:[{parts:[{key:'p1',hash:'one'}],text:'Old section.'},{parts:[{key:'p2',hash:'two'}],text:'Second section.'}],content:'Old section.\n\nSecond section.',position:2,coverage:'pages',generated_at:'2027-01-02T00:00:00Z'};
const item={id:'book',title:'Book',type:'Books',currentPage:3} as LibraryItem;
const entry={id:'an-a',sourceId:'book',sourceType:'book',kind:'Note',text:'My note',anchorText:'Original sentence',page:1,bookTitle:'Book',tags:[],tone:'lavender',date:''} as KnowledgeEntry;
describe('local revision incremental planning',()=>{
 it('splits and groups material for a compact model context',async()=>{
  const parts=await makeRevisionParts([{key:'page:1',text:'Page 1\n'+'Read closely. '.repeat(250)}],'',1050);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every(p=>p.text.length<=1050)).toBe(true);
  expect(planLocalRevision(parts,undefined,'tiny',false,1050).every(b=>b.parts.map(p=>p.text).join('\n\n').length<=1050)).toBe(true);
  expect(synthesisBatches(['a'.repeat(650),'b'.repeat(650)],130,1050)).toHaveLength(2);
 });
 it('reuses existing sections and writes only newly added reading',()=>{
  const plan=planLocalRevision([part('p1','one'),part('p2','two'),part('p3','three')],old,'rev1');
  expect(plan.map(x=>!!x.reused)).toEqual([true,true,false]);
  expect(plan[2].parts.map(p=>p.key)).toEqual(['p3']);
 });
 it('invalidates edited or removed source material, without replacing unaffected sections',()=>{
  const plan=planLocalRevision([part('p1','changed')],old,'rev1');
  expect(plan).toHaveLength(1);expect(plan[0].reused).toBeUndefined();
  expect(planLocalRevision([part('p2','two')],old,'rev1')[0].reused?.text).toBe('Second section.');
 });
 it('does not reuse old output when the model changes or regenerate is forced',()=>{
  expect(planLocalRevision([part('p1','one')],old,'rev2')[0].reused).toBeUndefined();
  expect(planLocalRevision([part('p1','one')],old,'rev1',true)[0].reused).toBeUndefined();
 });
 it('invalidates legacy format and source metadata without touching previous notes',async()=>{
  const units=[{key:'page:1',text:'A source claim.'}];
  const [a]=await makeRevisionParts(units,'Title A');
  const [b]=await makeRevisionParts(units,'Title B');
  expect(a.hash).not.toEqual(b.hash);
  expect(planLocalRevision([part('p1','one')],{...old,format_version:1},'rev1')[0].reused).toBeUndefined();
 });
 it('rejects truncated generation and trims over-budget responses at sentence ends',()=>{
  expect(validatedRevisionText('A complete sentence.')).toBe('A complete sentence.');
  expect(()=>validatedRevisionText('An unfinished sentence')).toThrow('incomplete');
  expect(validatedRevisionText('A complete sentence. '+ 'word '.repeat(20)+'done.',15)).toBe('A complete sentence.');
  expect(()=>validatedRevisionText('word '.repeat(20)+'done.',15)).toThrow('over-budget');
 });
 it('splits long material without truncating it and fingerprints changes',async()=>{
  const units=[{key:'page:1',text:'word '.repeat(1000).trim()}];
  const pieces=await makeRevisionParts(units);
  expect(pieces.length).toBeGreaterThan(1);expect(pieces.every(p=>p.text.length<=1750)).toBe(true);
  expect(await revisionFingerprint(pieces,1,'pages','rev1')).not.toEqual(await revisionFingerprint(pieces,1,'pages','rev2'));
 });
 it('includes pending marks and original passage but excludes other books',()=>{
  const op:OutboxOp={id:'op',kind:'annotation.create',itemId:'book',at:'now',body:{id:'b',kind:'highlight',page:2,anchor_text:'New highlight'}};
  const marks=collectRevisionEntries([entry,{...entry,sourceId:'other'}],item,[op]);
  const material=revisionUnits(marks,item,null,false);
  expect(material.units.map(u=>u.text).join(' ')).toContain('Original sentence');
  expect(material.units.map(u=>u.text).join(' ')).toContain('New highlight');
  expect(material.units).toHaveLength(2);
  expect(revisionUnits(marks,item,null,true).units).toHaveLength(2);
 });
});
describe('local revision word allowance',()=>{
 it('matches the existing cloud page and podcast-equivalent caps',()=>{
  expect([50,100,249,250].map(page=>localRevisionWordCap(page,'book'))).toEqual([250,600,1000,1200]);
  expect(localRevisionWordCap(6000,'podcast')).toBe(250);
  expect(localRevisionWordCount("One two. Three!")).toBe(3);
 });
 it('batches summary text without clipping and limits each model allowance',()=>{
  const texts=['a'.repeat(900),'b'.repeat(900),'c'.repeat(800)];
  const batches=synthesisBatches(texts,250);
  expect(batches.map(b=>b.input).join('\n\n')).toBe(texts.join('\n\n'));
  expect(batches.every(b=>b.input.length<=1750&&b.allowance<=130)).toBe(true);
 });
});
describe('offline revision sync',()=>{
 const op:OutboxOp={id:old.id,kind:'revision.save',itemId:'book',body:old,at:'now'};
 const other:OutboxOp={id:'other',kind:'library.patch',itemId:'book',body:{progress:10},at:'now'};
 it('keeps a failed revision queued while allowing unrelated writes',async()=>{
  let q:OutboxOp[]=[op,other];let sent:string[]=[];
  const outcome=await drain(()=>q,next=>{q=next;},async o=>{sent.push(o.id);if(o.kind==='revision.save')throw new ApiError('Migration missing',503);});
  expect(sent).toEqual(['v1','other']);expect(q).toEqual([op]);expect(outcome.sent).toBe(1);
 });
 it('keeps conflicting revisions blocked without stalling unrelated writes',async()=>{
  let q:OutboxOp[]=[op,other];const outcome=await drain(()=>q,next=>{q=next;},async o=>{if(o.kind==='revision.save')throw new ApiError('Mismatch',409);});
  expect(q).toEqual([{...op,blocked:true}]);expect(outcome.sent).toBe(1);
 });
 it('matches precise receipt, including section hashes and source ID',()=>{
  const record={...old,library_item_id:'book',created_at:'now'};
  expect(matchesLocalRevision(record,'book',old)).toBe(true);
  expect(matchesLocalRevision({...record,content:'wrong'},'book',old)).toBe(false);
  expect(matchesLocalRevision(record,'other',old)).toBe(false);
  expect(matchesLocalRevision({...record,sections:[{...old.sections[0],parts:[{key:'p1',hash:'wrong'}]},old.sections[1]]},'book',old)).toBe(false);
 });
});

describe('targeted revision material and model limits',()=>{
 it('includes only marked pages and the current page, ignoring missing or OCR-reviewed text',()=>{
  const distant={...entry,page:98}; const book={...item,currentPage:100};
  const doc={version:1 as const,pageCount:100,extractedAt:'now',toc:[],pages:{'1':{page:1,paragraphs:['Unmarked old text.']},'98':{page:98,paragraphs:['Bad OCR.'],reviewRequired:true},'100':{page:100,paragraphs:['Current page context.']}}};
  expect(revisionPageNumbers([distant],book)).toEqual([98,100]);
  const result=revisionUnits([distant],book,doc,true);
  expect(result.units.map(u=>u.key)).toEqual(['mark:an-a','page:100']);
  expect(revisionUnits([distant],book,doc,false).units.map(u=>u.key)).toEqual(['mark:an-a']);
  expect(()=>revisionUnits([],book,null,true)).toThrow('No readable material');
 });
 it('reserves context and detects unfinished vs over-budget passages',()=>{
  const small=revisionBudget(1280,2400,150),large=revisionBudget(2048,2400,150);
  expect(small.maxChars).toBeLessThan(large.maxChars);
  expect(Math.ceil((small.maxChars+150)/3)+384+256+64).toBeLessThanOrEqual(1280);
  expect(revisionCheck('An unfinished passage',130)).toBe('unfinished-sentence');
  expect(trimRevisionText('A complete sentence. An unfinished passage',130)).toBe('A complete sentence.');
  expect(splitRevisionInput('one two three four five six').join(' ')).toBe('one two three four five six');
 });
});
