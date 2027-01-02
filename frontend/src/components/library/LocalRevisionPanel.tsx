import { useEffect, useRef, useState } from 'react';
import { RefreshCw, BookOpen } from 'lucide-react';
import type { LocalRevisionInput, LocalRevisionRecord, LocalRevisionSection, PdfTextDoc } from '@mypro/shared';
import type { LibraryItem } from '../../types/library';
import type { KnowledgeGroup } from '../../lib/knowledgeGroups';
import { offlineOwner, offlineGeneration } from '../../lib/offlineStore';
import { apiForOwner } from '../../lib/ownerApi';
import { outbox, uuid, isUuid } from '../../lib/outbox';
import { cachedLocalRevisions, putLocalRevisionReceipt, readRevisionCheckpoint, saveRevisionCheckpoint } from '../../lib/localRevisionCache';
import { localAiRequest, type LocalAiResult, type LocalAiStatus } from '../../lib/localAi';
import { inShell, shellVersion } from '../../lib/shell';
import { loadExtractedText } from '../../utils/pdfStorage';
import { readReaderCache } from "../../lib/readerCache";
import { revisionContext, sourceContextLabel } from '../../lib/localAiContext';
import { collectRevisionEntries, LOCAL_REVISION_FORMAT, makeRevisionParts, planLocalRevision, revisionFingerprint, revisionUnits, localRevisionWordCap, localRevisionWordCount, synthesisBatches, revisionCheck, trimRevisionText, revisionBudget, splitRevisionInput, revisionHash, revisionPageNumbers } from '../../lib/localRevisionComposer';

import { prepareRevisionPages } from '../../lib/localRevisionPages';

type Version={record:LocalRevisionInput;sync:'pending'|'review'|'synced'};
function ordered(rows:Version[]){return rows.sort((a,b)=>Date.parse(b.record.generated_at)-Date.parse(a.record.generated_at)||b.record.id.localeCompare(a.record.id));}

export function LocalRevisionPanel({group,item,renderNote}:{group:KnowledgeGroup;item?:LibraryItem;renderNote:(text:string)=>React.ReactNode}){
  const sourceId=item?.id??group.entries.find(e=>e.sourceId)?.sourceId;
  const sourceRef=useRef(sourceId);sourceRef.current=sourceId;
  const mountOwner=useRef({owner:offlineOwner(),generation:offlineGeneration()});
  const [versions,setVersions]=useState<Version[]>([]);
  const [selected,setSelected]=useState<string|null>(null);
  const [includePages,setIncludePages]=useState(false);
  const [busy,setBusy]=useState(false);
  const [progress,setProgress]=useState('');
  const [error,setError]=useState('');
  const [retryForce,setRetryForce]=useState<boolean|null>(null);
  const [unsaved,setUnsaved]=useState<LocalRevisionInput|null>(null);
  const job=useRef<{stopped:boolean;cancel?:()=>void}|null>(null);
  const mounted=useRef(false);
  const refreshSequence=useRef(0);
  const loaded=useRef(false);
  const canGenerate=inShell&&Number(shellVersion)>=1.6;
  const previous=versions[0]?.record;
  const shown=unsaved??versions.find(v=>v.record.id===selected)?.record??previous;
  const sync=versions.find(v=>v.record.id===shown?.id)?.sync;

  const refresh=async(fetchCloud:boolean)=>{
    const owner=offlineOwner(),generation=offlineGeneration(),seq=++refreshSequence.current;
    if(!owner||!sourceId)return;
    const sameSource=()=>mounted.current&&sourceRef.current===sourceId&&offlineOwner()===owner&&offlineGeneration()===generation;
    const valid=()=>sameSource()&&seq===refreshSequence.current;
    const publish=async()=>{
      let cached:LocalRevisionRecord[]=[];
      let cacheOk=true;
      try{cached=await cachedLocalRevisions(owner,sourceId);}catch{cacheOk=false;}
      if(!valid())return;
      if(!cacheOk)setError('Revision history storage could not be opened. Saved queue entries remain available.');
      if(!valid())return;
      const rows=new Map<string,Version>(cached.map(record=>[record.id,{record,sync:'synced'}]));
      for(const op of outbox.pendingFor(sourceId)){
        if(op.kind==='revision.save')rows.set(op.body.id,{record:op.body,sync:op.blocked?'review':'pending'});
      }
      setVersions(ordered([...rows.values()]));loaded.current=cacheOk;
    };
    await publish();
    if(fetchCloud&&navigator.onLine!==false){
      try{
        const rows=await apiForOwner(owner).reader.localRevisions(sourceId);
        if(!sameSource())return;
        for(const row of rows){if(!sameSource())return;await putLocalRevisionReceipt(owner,row);}
        if(sameSource())await refresh(false);
      }catch{/* Local cache and pending notes remain visible if server is unavailable. */}
    }
  };
  useEffect(()=>{
    mounted.current=true; mountOwner.current={owner:offlineOwner(),generation:offlineGeneration()}; loaded.current=false;setVersions([]);setSelected(null);setUnsaved(null);setError('');setBusy(false);setProgress('');setRetryForce(null);
    void refresh(true);
    const unsubscribe=outbox.subscribe(()=>void refresh(false));
    const resume=()=>void refresh(true);
    window.addEventListener('online',resume);
    return ()=>{mounted.current=false;refreshSequence.current++;unsubscribe();window.removeEventListener('online',resume);if(job.current){job.current.stopped=true;job.current.cancel?.();job.current=null;}};
  },[sourceId]);

  const persist=(row:LocalRevisionInput)=>{
    if(!mountOwner.current.owner||offlineOwner()!==mountOwner.current.owner||offlineGeneration()!==mountOwner.current.generation){setError('Account changed. Reopen the original account to generate a revision.');return;}
    if(!sourceId||!outbox.push({kind:'revision.save',itemId:sourceId,body:row},row.id)){
      setUnsaved(row);setError('Device storage could not save this revision. Copy it or retry saving before leaving.');return;
    }
    setUnsaved(null);setSelected(row.id);setVersions(v=>ordered([{record:row,sync:'pending'},...v.filter(x=>x.record.id!==row.id)]));
    setProgress('Saved on this device. Sync will continue when connected.');
  };
  const generate=async(force=false)=>{
    if(job.current||unsaved)return;
    if(!sourceId||!item||!isUuid(sourceId)){setError('Open a synced library source before generating a revision.');return;}
    if(!loaded.current){setError('Wait until revision history has loaded.');return;}
    const owner=offlineOwner(),generation=offlineGeneration();
    if(!owner)return;
    // Knowledge groups may intentionally combine editions by title. Never
    // feed or upload another edition's notes under the selected source ID.
    if(group.entries.some(e=>e.sourceId&&e.sourceId!==sourceId)){setError('This group contains multiple library editions. Open one edition separately before generating a revision.');return;}
    const current={stopped:false,cancel:undefined as (()=>void)|undefined};job.current=current;
    const valid=()=>mounted.current&&job.current===current&&!current.stopped&&offlineOwner()===owner&&offlineGeneration()===generation;
    const check=()=>{if(!valid())throw new Error('Revision canceled.');};
    setBusy(true);setError('');setRetryForce(null);setProgress('Preparing reading material…');
    try{
      const request=localAiRequest<LocalAiStatus>('status');current.cancel=request.cancel;
      const status=await request.promise;check();
      const model=status.models.find(m=>m.id===status.selected&&m.installed&&m.supported);
      if(!model)throw new Error('Download and select a model in Settings → On-device AI.');
      let doc=includePages&&group.sourceType==='book'?await loadExtractedText<PdfTextDoc>(sourceId):null;check();
      const marks=collectRevisionEntries(group.entries,item,outbox.pendingFor(sourceId),readReaderCache(sourceId)?.annotations??[]);
      let skipped:number[]=[];
      if(includePages&&group.sourceType==='book'){
        const prepared=await prepareRevisionPages(sourceId,doc,revisionPageNumbers(marks,item),check,page=>setProgress('Checking page '+page+' · on-device OCR if needed'));
        check();doc=prepared.doc;skipped=prepared.skipped;
      }
      const material=revisionUnits(marks,item,doc,includePages);
      const type=group.sourceType==='podcast'?'podcast' as const:'book' as const;
      const source={title:item.title,creator:item.creator,type};
      const budget=revisionBudget(model.contextTokens??1280,model.maxInputChars??1600,Math.max(revisionContext(source,'','source').length,revisionContext(source,'','draft').length));
      const maxChars=budget.maxChars;
      const parts=await makeRevisionParts(material.units,sourceContextLabel(source),maxChars);check();
      const baseFingerprint=await revisionFingerprint(parts,material.position,material.coverage,model.version);
      const fingerprint=skipped.length?await revisionHash(JSON.stringify([baseFingerprint,skipped])):baseFingerprint;check();
      if(!force&&previous?.source_fingerprint===fingerprint){
        setSelected(previous.id);setProgress('Nothing changed. Your saved revision is up to date.');return;
      }
      const plan=planLocalRevision(parts,previous,model.version,force,maxChars);
      const draftKey=await revisionHash(JSON.stringify([fingerprint,previous?.id??null,force,'checkpoint-v1',maxChars]));
      const existing=await readRevisionCheckpoint(owner,sourceId);check();
      const draft=existing?.key===draftKey?existing:{key:draftKey,answers:{} as Record<string,string>};
      let diagnosticSection='';
      const infer=async (input:string,task:'revision'|'revision-synthesis',allowance:number,depth=0):Promise<string>=>{
        check();
        const key=await revisionHash(JSON.stringify([task,input,allowance,depth]));check();
        if(draft.answers[key])return draft.answers[key];
        const context=revisionContext(source,input,task==='revision'?'source':'draft');
        const req=localAiRequest<LocalAiResult>('infer',{task,input:context,wordLimit:allowance});current.cancel=req.cancel;
        let answer:LocalAiResult;
        try{answer=await req.promise;}catch(e){
          const reason=(e as Error).message;console.info('[revision section]',{section:diagnosticSection,model:model.name,task,depth,inputTokens:Math.ceil(context.length/3)+budget.promptReserve,outputTokens:null,contextTokens:budget.contextTokens,stopReason:reason,estimated:true});
          if(depth<1&&input.length>180&&allowance>=30&&/context|shorter passage|token limit/i.test(reason)){
            const [left,right]=splitRevisionInput(input);
            const a=await infer(left,task,Math.floor(allowance/2),depth+1);
            const b=await infer(right,task,Math.ceil(allowance/2),depth+1);
            const text=trimRevisionText(a+'\n\n'+b,allowance);
            if(text){check();draft.answers[key]=text;await saveRevisionCheckpoint(owner,sourceId,draft);check();return text;}
          }
          throw e;
        }check();
        if(answer.version!==model.version||answer.model!==model.name)throw new Error('The selected model changed. Retry to keep one model per revision.');
        const issue=revisionCheck(answer.text,allowance);
        console.info('[revision section]',{section:diagnosticSection,model:model.name,task,depth,inputTokens:answer.inputTokens??Math.ceil(context.length/3)+budget.promptReserve,outputTokens:answer.outputTokens??Math.ceil(answer.text.length/3),contextTokens:answer.contextTokens??budget.contextTokens,stopReason:answer.stopReason??'not reported by installed shell',estimated:answer.tokenCountsEstimated??true,check:issue});
        let text=issue==='ok'?answer.text.trim():trimRevisionText(answer.text,allowance);
        const cutoff=issue==='unfinished-sentence'||/length|token.limit|character-cap|max.tokens/i.test(answer.stopReason??'')||(!answer.tokenCountsEstimated&&answer.outputTokens!==undefined&&answer.outputTokens>=budget.outputReserve);
        if((cutoff||!text&&issue==='over-budget')&&depth<1&&input.length>180&&allowance>=30){
          const [left,right]=splitRevisionInput(input);
          const a=await infer(left,task,Math.floor(allowance/2),depth+1);
          const b=await infer(right,task,Math.ceil(allowance/2),depth+1);
          text=trimRevisionText(a+'\n\n'+b,allowance);
        }
        if(!text)throw new Error('Local model passage could not be completed ('+issue+'). Retry to resume saved sections.');
        check();draft.answers[key]=text;await saveRevisionCheckpoint(owner,sourceId,draft);check();
        return text;
      };
      const sections:LocalRevisionSection[]=[];
      const calls=plan.filter(p=>!p.reused).length;let completed=0;
      for(const section of plan){
        check();
        if(section.reused){sections.push(section.reused);continue;}
        diagnosticSection='source '+(completed+1)+'/'+calls;
        setProgress('Writing new or changed sections · '+(completed+1)+' of '+calls);
        const text=await infer(section.parts.map(p=>p.text).join('\n\n'),'revision',130);
        sections.push({parts:section.parts.map(({key,hash})=>({key,hash})),text});
        completed++;
      }
      check();
      const skippedNote=skipped.length?'Pages skipped (blank, missing or unreadable): '+skipped.reduce<string[]>((ranges,page,i)=>{if(i&&skipped[i-1]===page-1){const last=ranges[ranges.length-1];ranges[ranges.length-1]=last.split('–')[0]+'–'+page;}else ranges.push(String(page));return ranges;},[]).join(', ')+'.':'';
      const cap=Math.max(15,localRevisionWordCap(material.position,type)-localRevisionWordCount(skippedNote));
      let summaries=sections.map(s=>s.text);
      // Retain reusable original section outputs, but synthesize a readable
      // final note within the existing page-based word cap. Never cut words
      // or publish a partial answer. Two bounded compression passes maximum.
      // Join small multi-section notes too, when one model call can do so
      // without imposing a smaller word budget than the existing content.
      const shouldJoin=()=>summaries.length>1&&summaries.join('\n\n').length<=maxChars&&localRevisionWordCount(summaries.join('\n\n'))<=Math.min(130,cap);
      for(let pass=0;pass<2&&(localRevisionWordCount(summaries.join('\n\n'))>cap||(pass===0&&shouldJoin()));pass++){
        const batches=synthesisBatches(summaries,pass?Math.floor(cap*.8):cap,maxChars);
        const reduced:string[]=[];
        for(let index=0;index<batches.length;index++){
          check();diagnosticSection='synthesis '+(pass+1)+' · '+(index+1)+'/'+batches.length;setProgress('Connecting the revision · '+(index+1)+' of '+batches.length);
          const {input,allowance}=batches[index];
          reduced.push(await infer(input,'revision-synthesis',allowance));
        }
        summaries=reduced;
      }
      const combined=summaries.join('\n\n');
      const body=localRevisionWordCount(combined)>cap?trimRevisionText(combined,cap,100000):combined;
      if(!body)throw new Error('Could not finish the revision within its word limit. Retry to resume.');
      const content=[body,skippedNote].filter(Boolean).join('\n\n');
      if(localRevisionWordCount(content)>localRevisionWordCap(material.position,type))throw new Error('Too many skipped pages to fit within the revision word budget.');
      check();
      const note:LocalRevisionInput={id:uuid(),source_type:type,parent_id:previous?.id??null,model:model.name,model_version:model.version,
        format_version:LOCAL_REVISION_FORMAT,source_fingerprint:fingerprint,sections,content,position:material.position,coverage:material.coverage,generated_at:new Date().toISOString()};
      // Persist first, then publish. All sections must succeed; partial output
      // never replaces the last note. Queue operations are replayable by UUID.
      check();persist(note);
    }catch(e){if(valid()){setError((e as Error).message);setProgress('');setRetryForce(force);}}
    finally{if(job.current===current){job.current=null;if(mounted.current)setBusy(false);}}
  };
  const cancel=()=>{if(job.current){job.current.stopped=true;job.current.cancel?.();setProgress('Canceled. Your previous revision is safe.');}};

  return <section className="revision-screen" data-no-tab-swipe>
    <header className="revision-card-head"><span className="section-kicker">ON-DEVICE REVISIONS</span><h1>{group.title}</h1>
      <p>Device-generated versions sync as separate notes. Cloud-generated revisions are preserved.</p>
    </header>
    {canGenerate&&group.sourceType==='book'&&<label className="settings-switch-row"><span>Include text from marked pages and current reading page</span><input type="checkbox" checked={includePages} disabled={busy} onChange={e=>setIncludePages(e.target.checked)}/></label>}
    {!canGenerate&&<p>Generate on the updated Android app. Saved device revisions can be read here.</p>}
    {canGenerate&&<div className="revision-meta">
      <button className="revision-regenerate" disabled={busy||!!unsaved||!sourceId} onClick={()=>void generate(false)}><RefreshCw size={14}/>{previous?'Update revision':'Generate offline'}</button>
      {previous&&<button className="revision-regenerate" disabled={busy||!!unsaved} onClick={()=>void generate(true)}>Regenerate all</button>}
      {busy&&<button className="revision-regenerate" onClick={cancel}>Cancel</button>}
    </div>}
    <button className="revision-regenerate revision-history-refresh" disabled={busy} onClick={()=>void refresh(true)}>Refresh history</button>
    {progress&&<p role="status">{progress}</p>}
    {error&&<div className="data-banner data-banner-error" role="alert">{error}{retryForce!==null&&!busy&&!unsaved&&<button className="revision-regenerate" onClick={()=>void generate(retryForce)}>Retry</button>}</div>}
    {unsaved&&<div className="revision-meta"><button className="revision-regenerate" onClick={()=>persist(unsaved)}>Retry saving</button><button className="revision-regenerate" onClick={()=>void navigator.clipboard.writeText(unsaved.content).catch(()=>setError('Could not copy; keep this screen open.'))}>Copy note</button></div>}
    {shown?<article className="revision-reading-card">
      <header className="revision-card-head"><span className="section-kicker">{shown.model} · {shown.coverage==='pages'?'Selected page context + marks':'Saved marks only'}</span><h2>{group.title}</h2>
        <div className="revision-meta"><span>{unsaved?'Not saved':sync==='synced'?'Synced to cloud':sync==='review'?'Sync needs review — device note retained':'Saved locally · waiting to sync'}</span><time>{new Date(shown.generated_at).toLocaleString()}</time>
          {!unsaved&&sync!=='synced'&&<button className="revision-regenerate" onClick={()=>{if(sync==='review')void outbox.retryBlocked(shown.id).then(()=>outbox.flush());else void outbox.flush();}}>Retry sync</button>}
        </div>
      </header><div className="revision-scroll" tabIndex={0}>{renderNote(shown.content)}</div>
    </article>:<div className="revision-empty"><BookOpen size={24}/><h2>No device revision yet</h2><p>Generate from the saved reading material using your downloaded model.</p></div>}
    {versions.length>1&&<section aria-label="Saved revision versions"><h3>Previous versions</h3>{versions.map(v=><button className="settings-row" key={v.record.id} disabled={busy||!!unsaved} onClick={()=>setSelected(v.record.id)}><span>{new Date(v.record.generated_at).toLocaleString()} · {v.record.model}</span><small>{v.sync==='synced'?'Synced':v.sync==='review'?'Review':'Pending'}</small></button>)}</section>}
  </section>;
}
