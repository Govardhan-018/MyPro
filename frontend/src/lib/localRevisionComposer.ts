import type { LocalRevisionInput, LocalRevisionSection, PdfTextDoc } from '@mypro/shared';
import type { KnowledgeEntry } from './useKnowledge';
import type { LibraryItem } from '../types/library';
import type { OutboxOp } from './outbox';
import type { AnnotationRow } from '@mypro/shared';

export const LOCAL_REVISION_FORMAT = 2;
const CHARS = 1750, MAX_SECTIONS=100, MAX_PARTS=1000;
export interface RevisionUnit {key:string;text:string}
export interface RevisionPart extends RevisionUnit {hash:string}
export interface PlannedSection {parts:RevisionPart[]; reused?:LocalRevisionSection}
export const revisionHash=async (text:string)=>{
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
};

/** Project durable unsent reader edits that may not be in the last Knowledge
 * response yet. Confirmed group entries win over stale reader cache content. */
export function collectRevisionEntries(entries:KnowledgeEntry[],item:LibraryItem,ops:OutboxOp[],cached:AnnotationRow[]=[]):KnowledgeEntry[]{
  const result=new Map(entries.filter(e=>e.sourceId===item.id).map(e=>[e.id,{...e}]));
  const sourceType=item.type==='Podcasts'?'podcast' as const:'book' as const;
  const make=(id:string,kind:KnowledgeEntry['kind'],page:number,text:string,heading?:string,anchorText?:string):KnowledgeEntry=>({id,kind,page,text,heading,anchorText,sourceId:item.id,sourceType,bookTitle:item.title,creator:item.creator,date:'',tone:'lavender',tags:[]});
  for(const row of cached){
    const e=result.get('an-'+row.id);
    if(e&&!e.anchorText&&row.anchor_text)e.anchorText=row.anchor_text;
  }
  for(const op of ops){
    if(op.blocked||!('itemId' in op)||op.itemId!==item.id)continue;
    if(op.kind==='annotation.create'){
      const b=op.body,kind=(String(b.kind).charAt(0).toUpperCase()+String(b.kind).slice(1)) as KnowledgeEntry['kind'];
      result.set('an-'+b.id,make('an-'+b.id,kind,Number(b.page??0),String(b.body??b.anchor_text??''),typeof b.title==='string'?b.title:undefined,typeof b.anchor_text==='string'?b.anchor_text:undefined));
    }else if(op.kind==='annotation.update'||op.kind==='knowledge.edit'){
      const e=result.get('an-'+op.annotationId);if(e){e.text=op.kind==='knowledge.edit'?op.body:op.body.body;if(op.kind==='annotation.update'&&op.body.title!==undefined)e.heading=op.body.title;}
    }else if(op.kind==='annotation.delete'||op.kind==='knowledge.delete')result.delete('an-'+op.annotationId);
    else if(op.kind==='bookmark.create')result.set('bm-'+op.body.id,make('bm-'+op.body.id,'Bookmark',op.body.page,op.body.title??'Page '+op.body.page));
    else if(op.kind==='bookmark.delete')result.delete('bm-'+op.bookmarkId);
  }
  return [...result.values()];
}

/** Limit material to one exact library ID. Never merge similarly titled books. */
export function revisionUnits(entries:KnowledgeEntry[],item:LibraryItem,doc:PdfTextDoc|null,includePages:boolean):{units:RevisionUnit[];position:number;coverage:'marks'|'pages'}{
  if(!item.id)throw new Error('Sync this source once before making a revision.');
  const sourceId=item.id;
  const podcast=item.type==='Podcasts';
  if(!podcast&&item.type!=='Books')throw new Error('Local revisions support books and podcasts.');
  const units:RevisionUnit[]=[];
  const marks=entries.filter(e=>e.sourceId===sourceId&&(!podcast||e.kind==='Note')).sort((a,b)=>a.page-b.page||a.id.localeCompare(b.id));
  const lastMark=marks.reduce((max,e)=>Math.max(max,e.page),0);
  const position=Math.max(0,Math.floor((podcast?item.currentTimeSeconds:item.currentPage)??lastMark));
  for(const entry of marks){
    const body=[entry.text.trim()?(entry.kind==='Note'?'Reader note: ':entry.kind==='Bookmark'?'Bookmark label: ':'Marked passage: ')+entry.text.trim():null,entry.anchorText?.trim()!==entry.text.trim()&&entry.anchorText?.trim()?'Original passage: '+entry.anchorText.trim():null].filter(Boolean).join('\n');
    if(body)units.push({key:'mark:'+entry.id,text:[entry.kind+(podcast?' at '+entry.page+'s':' · Page '+entry.page),entry.heading,body].filter(Boolean).join('\n')});
  }
  if(includePages&&!podcast){
    if(!doc||doc.scanned||doc.forceOcr)throw new Error('Complete the local book text download/OCR first, or choose saved marks only.');
    if(position>doc.pageCount)throw new Error('The stored reading position exceeds the downloaded book. Refresh the book or choose saved marks only.');
    for(let page=1;page<=position;page++){
      const p=doc.pages[String(page)];
      if(!p||p.reviewRequired)throw new Error('Page '+page+' is missing or requires OCR review. Download/review it first, or choose saved marks only.');
      const text=[p.heading,...(p.blocks?.length?p.blocks.map(b=>b.text):p.paragraphs)].filter(Boolean).join('\n').trim();
      if(text)units.push({key:'page:'+page,text:'Book text · Page '+page+'\n'+text});
    }
  }
  // Preserve reading order; place marks before their matching page.
  const locations=new Map(marks.map(e=>['mark:'+e.id,e.page]));
  const location=(u:RevisionUnit)=>locations.get(u.key)??Number(u.key.slice(5));
  units.sort((a,b)=>location(a)-location(b)||Number(a.key.startsWith('page:'))-Number(b.key.startsWith('page:')));
  if(!units.length)throw new Error('No readable material yet. Save a note, highlight or download the pages you have read.');
  return {units,position,coverage:includePages&&!podcast?'pages':'marks'};
}

/** Deterministic source fragments; split on whitespace where possible, never
 * truncate text to fit the limited native context. */
export async function makeRevisionParts(units:RevisionUnit[],sourceLabel='',maxChars=CHARS):Promise<RevisionPart[]>{
  const parts:RevisionPart[]=[];
  for(const unit of units){
    let text=unit.text.trim(),index=0;
    // Repeat the page/mark label for subsequent fragments, preserving citations.
    const firstLine=text.split('\n',1)[0].slice(0,100);
    while(text.length){
      const prefix=index?'Continuation — '+firstLine+'\n':'';
      const capacity=maxChars-prefix.length;
      let end=Math.min(capacity,text.length);
      if(end<text.length){const space=text.lastIndexOf(' ',end);if(space>capacity*.65)end=space;}
      const chunk=prefix+text.slice(0,end).trim();
      const key=unit.key+':'+index++;
      if(key.length>200)throw new Error('Reading entry identifier is too long.');
      parts.push({key,text:chunk,hash:await revisionHash(JSON.stringify([LOCAL_REVISION_FORMAT,sourceLabel,chunk]))});
      if(parts.length>MAX_PARTS)throw new Error('This reading snapshot is too large for one local revision. Use saved marks only.');
      text=text.slice(end).trim();
    }
  }
  return parts;
}

/** Reuse exact previous sections when every input fragment is still present
 * and identical. Editing/deleting a source invalidates that entire section;
 * new reading never forces a model call for unaffected older sections. */
export function planLocalRevision(parts:RevisionPart[],previous:LocalRevisionInput|undefined,modelVersion:string,force=false,maxChars=CHARS):PlannedSection[]{
  const byKey=new Map(parts.map(p=>[p.key,p]));
  const reused=new Map<string,{section:LocalRevisionSection;parts:RevisionPart[]}>();
  const claimed=new Set<string>();
  if(!force&&previous?.format_version===LOCAL_REVISION_FORMAT&&previous.model_version===modelVersion){
    for(const section of previous.sections){
      const matched=section.parts.map(p=>byKey.get(p.key));
      if(matched.every((p,i)=>p&&p.hash===section.parts[i].hash&&!claimed.has(p.key))){
        const valid=matched as RevisionPart[];
        if(valid.length){for(const part of valid){claimed.add(part.key);reused.set(part.key,{section,parts:valid});}}
      }
    }
  }
  const plan:PlannedSection[]=[];const emitted=new Set<LocalRevisionSection>();
  let batch:RevisionPart[]=[];let size=0;
  const flush=()=>{if(batch.length){plan.push({parts:batch});batch=[];size=0;}};
  for(const part of parts){
    const old=reused.get(part.key);
    if(old){flush();if(!emitted.has(old.section)){emitted.add(old.section);plan.push({parts:old.parts,reused:old.section});}continue;}
    if(size+part.text.length+2>maxChars)flush();
    batch.push(part);size+=part.text.length+2;
  }
  flush();
  if(plan.length>MAX_SECTIONS)throw new Error('Too many sections for one local revision. Choose saved marks only or a shorter reading range.');
  return plan;
}
export async function revisionFingerprint(parts:RevisionPart[],position:number,coverage:string,modelVersion:string){
  return revisionHash(JSON.stringify([LOCAL_REVISION_FORMAT,modelVersion,position,coverage,parts.map(({key,hash})=>({key,hash}))]));
}

export function localRevisionWordCap(position:number,sourceType:'book'|'podcast'){
  const pages=Math.max(1,sourceType==='book'?position:Math.ceil(position/120));
  return pages<=50?250:pages<=100?600:pages<250?1000:1200;
}
export function localRevisionWordCount(text:string){
  return text.match(/[\p{L}\p{N}]+(?:[’'][\p{L}\p{N}]+)*/gu)?.length??0;
}
/** A structural check only: it cannot prove the model stayed factual. Reject
 * incomplete or over-budget drafts rather than sync a truncated generation. */
export function validatedRevisionText(raw:string,allowance=130){
  const text=raw.trim();
  if(text.length<12||text.length>1500||localRevisionWordCount(text)>allowance||!/[.!?。！？](?:["'”’)]*)$/.test(text))
    throw new Error('The local model returned an incomplete or over-budget passage. Your previous revision is safe; try again.');
  return text;
}
/** Bounded final synthesis takes only the existing section summaries, not the
 * entire PDF again. Allocate an explicit word budget to each batch. */
export function synthesisBatches(texts:string[],cap:number,maxChars=CHARS){
  const batches:string[]=[];let batch='';
  for(const text of texts){
    if(text.length>maxChars)throw new Error('A model section exceeded the synthesis input limit.');
    if(batch&&batch.length+text.length+2>maxChars){batches.push(batch);batch='';}
    batch+=(batch?'\n\n':'')+text;
  }
  if(batch)batches.push(batch);
  const allowance=Math.min(130,Math.max(15,Math.floor(cap/batches.length)));
  return batches.map(input=>({input,allowance}));
}
