/** One card per illness episode, with a chronological timeline and linked recurrences. */
import { useEffect, useMemo, useRef, useState, memo } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, HeartPulse, MoreHorizontal, Pencil, Pill, Plus, Search, Stethoscope, Trash, X } from "lucide-react";
import type { HealthRecordRow, HealthUpdateRow, HealthTrashRow } from "@mypro/shared";
import { useHealth } from "../../lib/useHealth";
import { AnimatedNumber } from "../ui/AnimatedNumber";
import { ProgressBar } from "../ui/Progress";
import { useTimelineSheetMotion } from "./useTimelineSheetMotion";
import { HealthWizard } from "./HealthWizard";
import { EpisodeUpdateForm } from "./EpisodeUpdateForm";
import { SEVERITY, accountToday, durationLabel, latestUpdate, matchesEpisode, medLabel, shortDate, sortRecords, timeline } from "./healthModel";
import { requestHealthClose, useHealthDraftGuard, useHealthSheet } from "./useHealthSheet";

type Form = {kind:"trash"} | {kind:"create"; recurrence?:HealthRecordRow} | {kind:"update"; id?:string; edit?:HealthUpdateRow} | {kind:"episode"|"recovery";id:string};
type Undo = {message:string; action:()=>Promise<unknown>};

function chainRoot(record:HealthRecordRow, all:HealthRecordRow[]) {
  let root=record;const seen=new Set([root.id]);
  for(;;){const parent=all.find(r=>r.id===root.previous_episode_id);if(!parent||seen.has(parent.id))return root.id;seen.add(parent.id);root=parent;}
}

export function HealthView({timezone=""}:{timezone?:string}) {
  const health=useHealth();
  const [healthPass,setHealthPass]=useState('');
  const cache=health.privateCache;
  const [form,setForm]=useState<Form|null>(null);
  const [detailId,setDetailId]=useState<string|null>(null);
  const [newUpdateId,setNewUpdateId]=useState<string|null>(null);
  const [now,setNow]=useState(Date.now);
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState<"all"|"ongoing"|"recovered">("all");
  const [undo,setUndo]=useState<Undo[]>([]);
  const [undoBusy,setUndoBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const undoLock=useRef(false);
  const today=accountToday(timezone,new Date(now));
  useEffect(()=>{const refresh=()=>setNow(Date.now());const timer=window.setInterval(refresh,15_000);window.addEventListener("focus",refresh);return()=>{window.clearInterval(timer);window.removeEventListener("focus",refresh);};},[]);
  const records=useMemo(()=>sortRecords(health.records),[health.records]);
  const ongoing=records.filter(r=>!r.ended_on).length;
  const detail=records.find(r=>r.id===detailId);
  const formRecord=form&&"id" in form?records.find(r=>r.id===form.id):undefined;
  const groups=useMemo(()=>{
    const byRoot=new Map<string,HealthRecordRow[]>();
    for(const r of records){const root=chainRoot(r,records);byRoot.set(root,[...(byRoot.get(root)??[]),r]);}
    return [...byRoot.values()].map(chain=>chain.sort((a,b)=>a.started_on.localeCompare(b.started_on)).filter(r=>matchesEpisode(r,query)&&(filter==="all"||(filter==="ongoing"?!r.ended_on:!!r.ended_on)))).filter(g=>g.length);
  },[records,query,filter]);
  const closeTop=()=>{
    if(!requestHealthClose())return true;
    if(form){setForm(null);return !!detailId;}
    setDetailId(null);setNewUpdateId(null);return false;
  };
  useHealthSheet(!!form||!!detail,closeTop);
  const openDetail=(id:string)=>{setNewUpdateId(null);setDetailId(id);};
  const remember=(message:string,action:Undo["action"])=>{setUndo(list=>[...list,{message,action}]);setNotice("");};
  const undoLast=async()=>{
    if(undoLock.current||!undo.length)return;undoLock.current=true;setUndoBusy(true);setNotice("");
    const item=undo.at(-1)!;
    try{await item.action();setUndo(list=>list.filter(i=>i!==item));}catch(e){setNotice(e instanceof Error?e.message:"Could not undo.");}
    finally{undoLock.current=false;setUndoBusy(false);}
  };
  const undoBanner=()=>undo.length?<div className="hl-undo" role="status"><span>{undo.at(-1)!.message}</span><button type="button" disabled={undoBusy} onClick={()=>void undoLast()}>Undo</button>{notice&&<p className="hw-error">{notice}</p>}</div>:null;
  const deleteEpisode=async(r:HealthRecordRow)=>{
    await health.remove(r.id);setDetailId(null);remember("Episode deleted",()=>health.restore(r.id));
  };
  return <div className="page-content health-view hl-view">
    <header className="page-heading hl-heading"><div>
      <div className="eyebrow muted-eyebrow">HEALTH</div><h1>How you’ve been.</h1>
      <p className="page-meta">{health.loading?"Loading…":health.error&&!records.length?"Could not load episodes":records.length?`${ongoing} ongoing · ${records.length} logged`:"Log it while you’re unwell — fill the rest in later."}</p>
    </div><button type="button" className="habits-add" onClick={()=>setForm({kind:"create"})} disabled={!health.configured||health.loading||!!health.error&&!cache.data} aria-label="Log a sickness"><Plus size={22} strokeWidth={2.4}/></button></header>
    {!health.configured&&<div className="data-banner" role="status">Health records need the backend configured — set VITE_API_URL.</div>}
    <details className="data-banner" style={{display:"block"}}><summary>Private offline Health {cache.data?`· unlocked · ${cache.data.drafts.length} draft(s)`:cache.exists?"· locked":""}</summary>
      {!cache.data?<div><p>Optional encrypted local working cache only. No cloud backup or AI access. Keep the passphrase safe.</p>
        <input type="password" autoComplete="off" aria-label="Health offline passphrase" value={healthPass} onChange={e=>setHealthPass(e.target.value)} placeholder={cache.exists?"Unlock passphrase":"New passphrase (12+ characters)"}/>
        <button disabled={cache.working||!healthPass} onClick={async()=>{await cache.unlock(healthPass);setHealthPass('');}}>{cache.exists?"Unlock":"Enable private cache"}</button>
      </div>:<div><p>{cache.data.drafts.length} private draft(s). The confirmed timeline is unchanged until sync.</p>
        <button disabled={cache.working||!cache.data.drafts.length} onClick={()=>void cache.sync()}>Sync drafts</button>
        <button disabled={cache.working} onClick={()=>{cache.lock();setHealthPass('');setDetailId(null);setForm(null);}}>Lock cache</button>
        {cache.data.drafts.map(d=><div key={d.id}><details><summary>{d.kind==="create"?"New episode":"Episode update"} · {d.state==="blocked"?"Review required":"Pending"}</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:160,overflow:"auto"}}>{JSON.stringify(d.input,null,2)}</pre></details><button disabled={cache.working} onClick={()=>{if(window.confirm("Discard this private draft? Confirmed cloud records are unchanged."))void cache.discard(d.id);}}>Discard draft</button></div>)}
      </div>}
      {cache.exists&&<button disabled={cache.working} onClick={()=>{if(window.confirm("Erase this device cache and any unsynced Health drafts? The cloud records are unchanged.")){setDetailId(null);setForm(null);setHealthPass('');void cache.erase();}}}>Erase device cache</button>}
      {cache.error&&<p role="alert">{cache.error}</p>}
    </details>
    {!!cache.data?.drafts.length&&<div className="data-banner" role="status">{cache.data.drafts.length} encrypted draft(s) await cloud confirmation.</div>}
    {cache.cachedAt&&<div className="data-banner" role="status">Saved confirmed Health timeline · {new Date(cache.cachedAt).toLocaleString()}.</div>}
    {health.error&&<div className="data-banner data-banner-error habits-banner" role="alert"><span>{health.error}</span><button onClick={()=>void health.reload()} aria-label="Retry loading episodes">Retry</button></div>}
    {!detail&&!form&&undoBanner()}
    {!health.loading&&health.configured&&<button className="hl-trash-link" onClick={()=>setForm({kind:"trash"})}>Recently deleted</button>}
    {health.loading?<div className="habits-skeleton" aria-label="Loading records">{[0,1,2].map(i=><i key={i} className="bar"/>)}</div>:health.error&&!records.length?null:!records.length?
      <section className="habits-empty"><span className="habits-empty-mark"><HeartPulse size={26}/></span><h2>Nothing logged</h2><p>Log your symptom and start date. Add updates until you recover.</p><button className="hsheet-save" disabled={!health.configured} onClick={()=>setForm({kind:"create"})}>Log a sickness</button></section>:
      <>
        <section className="health-record-summary glass-card" aria-label="Episode status breakdown">
          {([{label:"Ongoing",value:ongoing},{label:"Recovered",value:records.length-ongoing}]).map(item=><div key={item.label} className="health-record-summary-row"><div><span>{item.label}</span><strong><AnimatedNumber value={item.value}/></strong></div><ProgressBar value={item.value/records.length} height={6}/></div>)}
        </section>
        <div className="hl-history-filter"><label className="hl-search"><Search size={17}/><input aria-label="Search health history" placeholder="Search health history" value={query} onChange={e=>setQuery(e.target.value)}/></label>
          <div className="hw-segment" aria-label="Filter history">{(["all","ongoing","recovered"] as const).map(f=><button key={f} className={filter===f?"selected":""} onClick={()=>setFilter(f)} aria-pressed={filter===f}>{f==="all"?"All":f==="ongoing"?"Ongoing":"Recovered"}</button>)}</div></div>
        <div className="hl-cards">{groups.map(group=><div className={group.length>1?"hl-related-group":"hl-single-group"} key={group[0].id}>{group.length>1&&<p className="hl-chain-heading">Linked episodes · {group.length}</p>}
          {group.map(r=><HealthCard key={r.id} record={r} today={today} linked={records.find(p=>p.id===r.previous_episode_id)} onOpen={()=>openDetail(r.id)} onEdit={()=>{openDetail(r.id);setForm({kind:"episode",id:r.id});}}/>)}</div>)}</div>
        {!groups.length&&<p className="hw-hint" role="status">No matching episodes.</p>}
      </>}
    {form?.kind==="trash"&&<TrashSheet onClose={closeTop} load={health.trash} restore={async item=>{
      if(item.kind==="episode")await health.restore(item.episode_id);
      else await health.restoreUpdate(item.episode_id,item.id);
      setUndo([]); // A manual restoration invalidates older transient undo actions.
    }}/>}
    {form?.kind==="create"&&<HealthWizard open record={null} recurrence={form.recurrence} records={records} today={today} onClose={closeTop}
      onContinue={()=>{if(requestHealthClose())setForm({kind:"update"});}} onSave={async input=>{if(navigator.onLine===false){await cache.queue({id:input.request_id??crypto.randomUUID(),kind:"create",input,state:"pending"});setForm(null);return;}const row=await health.save(input);setForm(null);openDetail(row.id);}}/>}
    {form?.kind==="update"&&<EpisodeUpdateForm records={records} initialId={form.id} edit={form.edit} today={today} onClose={closeTop}
      onContinue={async(id,input)=>{if(navigator.onLine===false){if(input.expected_revision==null)throw new Error("Refresh this episode online first.");await cache.queue({kind:"continue",episodeId:id,id:input.request_id??crypto.randomUUID(),input,state:"pending"});setForm(null);return;}const before=new Set(timeline(records.find(r=>r.id===id)!).map(u=>u.id));const row=await health.continueEpisode(id,input);setForm(null);setDetailId(id);setNewUpdateId(timeline(row).find(u=>!before.has(u.id))?.id??null);}}
      onEdit={async(id,input)=>{await health.save(input,id);setForm(null);openDetail(id);}}/>}
    {form?.kind==="episode"&&formRecord&&<EpisodeMetaForm record={formRecord} today={today} onClose={closeTop} onSave={async(title,start,revision)=>{await health.editEpisode(formRecord.id,{title,started_on:start,expected_revision:revision});setForm(null);openDetail(formRecord.id);}}/>}
    {form?.kind==="recovery"&&formRecord&&<RecoveryForm record={formRecord} today={today} onClose={closeTop}
      onSave={async(date,note,revision,latest)=>{const before={date:formRecord.ended_on,note:formRecord.recovery_note};const saved=await health.recover(formRecord.id,date,latest,note,revision);setForm(null);
        remember("Recovery saved",()=>before.date?health.recover(saved.id,before.date,latestUpdate(saved).id,before.note,saved.revision):health.reopen(saved.id,saved.revision));}}/>}
    {detail&&!form&&<HealthDetail key={detail.id} record={detail} today={today} newUpdateId={newUpdateId} related={records.filter(r=>r.id!==detail.id&&chainRoot(r,records)===chainRoot(detail,records))}
      undoBanner={undoBanner()} onRelated={openDetail} onClose={closeTop} onContinue={()=>setForm({kind:"update",id:detail.id})}
      onEdit={u=>setForm({kind:"update",id:detail.id,edit:u})} onEditEpisode={()=>setForm({kind:"episode",id:detail.id})}
      onRecover={()=>setForm({kind:"recovery",id:detail.id})}
      onReopen={async()=>{const before=detail;const row=await health.reopen(detail.id,detail.revision);if(before.ended_on)remember("Episode reopened",()=>health.recover(row.id,before.ended_on!,latestUpdate(row).id,before.recovery_note,row.revision));}}
      onRecurrence={()=>setForm({kind:"create",recurrence:detail})}
      onDeleteUpdate={async id=>{await health.removeUpdate(detail.id,id);remember("Update deleted",()=>health.restoreUpdate(detail.id,id));}}
      onDeleteEpisode={()=>deleteEpisode(detail)}/>}
  </div>;
}

function HealthCard({record:r,today,linked,onOpen,onEdit}:{record:HealthRecordRow;today:string;linked?:HealthRecordRow;onOpen:()=>void;onEdit:()=>void}) {
  const meds=r.health_medications?.length??0,history=timeline(r);
  return <article className={`hl-card ${r.ended_on?"":"ongoing"}`} data-severity={r.severity??"none"}>
    <button className="hl-open" onClick={onOpen} aria-label={`${r.name}: timeline`}>
      <span className="hl-badge" aria-hidden="true"><HeartPulse size={20}/></span>
      <span className="hl-text"><span className="hl-title">{r.name}</span>
        <span className="hl-meta">
          {r.severity&&<span className="hl-sev">{SEVERITY[r.severity].label}</span>}
          <span className="hl-status">{r.ended_on?"Recovered":"Ongoing"}</span>
          <span className="hl-day">{durationLabel(r.started_on,r.ended_on??today)}</span>
          {r.doctor_visited&&<span className="hl-flag"><Stethoscope size={12}/> Doctor</span>}
          {!!meds&&<span className="hl-flag"><Pill size={12}/> {meds}</span>}
        </span>
      </span>
    </button>
    <div className="hl-side"><button className="hl-edit" aria-label={`Edit ${r.name}`} onClick={onEdit}><Pencil size={16}/></button></div>
    <button className="hl-chain" onClick={onOpen} aria-label={`View ${history.length} episode entries`}><span>{shortDate(r.started_on,Number(today.slice(0,4)))} {r.ended_on?`– ${shortDate(r.ended_on,Number(today.slice(0,4)))}`:"· Ongoing"}{linked?" · Recurrence":""}</span><ChevronRight size={15}/></button>
    <div className="hl-card-footer"><span>{history.length-1} {history.length===2?"update":"updates"}</span><span>View timeline</span></div>
  </article>;
}

function HealthDetail({record:r,today,newUpdateId,related,undoBanner,onRelated,onClose,onContinue,onEdit,onEditEpisode,onRecover,onReopen,onRecurrence,onDeleteUpdate,onDeleteEpisode}:{
  record:HealthRecordRow;today:string;newUpdateId:string|null;related:HealthRecordRow[];undoBanner:React.ReactNode;onRelated:(id:string)=>void;
  onClose:()=>void;onContinue:()=>void;onEdit:(u:HealthUpdateRow)=>void;onEditEpisode:()=>void;onRecover:()=>void;onReopen:()=>Promise<void>;onRecurrence:()=>void;
  onDeleteUpdate:(id:string)=>Promise<void>;onDeleteEpisode:()=>Promise<void>;
}) {
  const history=useMemo(()=>timeline(r),[r]);
  const [menu,setMenu]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const lock=useRef(false),latestRef=useRef<HTMLLIElement>(null);
  const motion=useTimelineSheetMotion(onClose,busy);
  useHealthDraftGuard(false,busy);
  useEffect(()=>{if(motion.ready&&newUpdateId&&latestRef.current)latestRef.current.scrollIntoView({block:"nearest",behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});},[motion.ready,newUpdateId]);
  const run=async(action:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setError("");setMenu(null);try{await action();}catch(e){setError(e instanceof Error?e.message:"Could not save change.");}finally{lock.current=false;setBusy(false);}};
  const confirm=(label:string,action:()=>Promise<void>)=>{setMenu(null);if(window.confirm(label+" You can undo this."))void run(action);};
  return createPortal(<div className="hw-layer hl-detail-layer" data-no-tab-swipe="true" data-motion-owned>
    <div ref={motion.backdrop} className="hw-backdrop" onClick={motion.dismiss}/>
    <section ref={motion.sheet} className="hw-sheet hl-timeline-sheet" role="dialog" aria-modal="true" aria-label="Episode timeline" data-severity={r.severity??"none"}>
      <button className="hl-grip" type="button" aria-label="Drag to close" disabled={busy} {...motion.grip} onClick={e=>{if(e.detail===0)motion.dismiss();}}><span/></button>
      <header className="hw-head hl-detail-head"><div><span className="hw-kicker">{r.ended_on?"Recovered":"Ongoing"} · {durationLabel(r.started_on,r.ended_on??today)}</span><h2>{r.name}</h2></div>
        <button className="hw-close" aria-label="Edit episode" disabled={busy} onClick={onEditEpisode}><Pencil size={17}/></button>
        <div className="hl-menu-anchor"><button className="hw-close" aria-label="Episode options" aria-expanded={menu==="episode"} disabled={busy} onClick={()=>setMenu(menu==="episode"?null:"episode")}><MoreHorizontal size={20}/></button>
          {menu==="episode"&&<div className="hl-overflow"><button onClick={()=>confirm("Delete entire episode?",onDeleteEpisode)}><Trash size={15}/> Delete episode</button></div>}</div>
        <button className="hw-close" disabled={busy} onClick={motion.dismiss} aria-label="Close"><X size={18}/></button></header>
      <div className="hw-body">
        <div className="hl-episode-info"><span>Started <strong>{shortDate(r.started_on,Number(today.slice(0,4)))}</strong></span><span>{r.ended_on?<>Recovered <strong>{shortDate(r.ended_on,Number(today.slice(0,4)))}</strong></>:<strong>Still ongoing</strong>}</span></div>
        <div className="hl-episode-actions"><button className="hw-back" disabled={busy} onClick={onContinue}><Plus size={16}/> Add update</button>
          {!r.ended_on?<button className="hw-next" disabled={busy} onClick={onRecover}><Check size={16}/> Mark recovered</button>:<button className="hw-next" disabled={busy} onClick={()=>void run(onReopen)}>Reopen</button>}</div>
        {r.ended_on&&<div className="hl-recovered-actions"><button onClick={onRecover} disabled={busy}>Edit recovery</button><button onClick={onRecurrence} disabled={busy}>It came back</button></div>}
        {undoBanner}{error&&<p className="hw-error" role="alert">{error}</p>}
        {!!related.length&&<div className="hl-linked"><span>Linked episodes</span>{related.map(e=><button key={e.id} onClick={()=>onRelated(e.id)} disabled={busy}>{e.name} · {shortDate(e.started_on,Number(today.slice(0,4)))} <ChevronRight size={14}/></button>)}</div>}
        <h3 className="hl-timeline-heading">Timeline <span>{history.length-1} {history.length===2?"update":"updates"}</span></h3>
        <ol className="hl-timeline">{history.map((u,i)=><TimelineUpdate key={u.id} u={u} i={i} total={history.length} year={Number(today.slice(0,4))} newUpdate={u.id===newUpdateId} latestRef={latestRef}
          busy={busy} menu={menu===u.id} onMenu={()=>setMenu(menu===u.id?null:u.id)} onEdit={onEdit} onDelete={()=>confirm("Delete this update?",()=>onDeleteUpdate(u.id))}/>)}
          {r.ended_on&&<li><div className="hl-timeline-date"><span className="hl-timeline-dot"/>{shortDate(r.ended_on,Number(today.slice(0,4)))} <span>Recovered</span></div><div className="hl-update-card hl-recovered-event"><h3><Check size={15}/> Recovered</h3>{r.recovery_note&&<p className="hl-notes">{r.recovery_note}</p>}<button className="hl-text-button" onClick={onRecover} disabled={busy}>Edit recovery</button></div></li>}
        </ol>
        {!!r.recovery_history?.length&&<details className="hl-change-group hl-recovery-history"><summary>Earlier recovery notes <span>{r.recovery_history.length}</span></summary>{r.recovery_history.map((event,i)=><p key={i}>{shortDate(event.ended_on,Number(today.slice(0,4)))} · {event.note||"Recovered"}</p>)}</details>}
      </div>
    </section>
  </div>,document.querySelector(".app-shell")??document.body);
}

const TimelineUpdate=memo(function TimelineUpdate({u,i,total,year,newUpdate,latestRef,busy,menu,onMenu,onEdit,onDelete}:{
  u:HealthUpdateRow;i:number;total:number;year:number;newUpdate:boolean;latestRef:React.RefObject<HTMLLIElement|null>;
  busy:boolean;menu:boolean;onMenu:()=>void;onEdit:(u:HealthUpdateRow)=>void;onDelete:()=>void;
}) {
  return <li ref={newUpdate?latestRef:undefined} className={newUpdate?"hl-timeline-new":""} data-severity={u.severity??"none"}>
    <div className="hl-timeline-date"><span className="hl-timeline-dot"/>{shortDate(u.update_on,year)} <span>{i===0?"Started":i===total-1?"Latest update":`Update ${i}`}</span></div>
    <div className="hl-update-card">
      <div className="hl-update-title"><h3>{u.name}</h3>{u.severity&&<span className="hl-sev">{SEVERITY[u.severity].label}</span>}</div>
      <div className="hl-update-line"><span><Stethoscope size={14}/> Doctor</span><strong>{u.doctor|| (u.doctor_visited===true?"Visited":u.doctor_visited===false?"Not visited":"Not recorded")}</strong></div>
      {(u.hospital_location||u.consultation_on)&&<p className="hl-update-sub">{[u.hospital_location,shortDate(u.consultation_on,year)].filter(Boolean).join(" · ")}</p>}
      <div className="hl-update-line"><span><Pill size={14}/> Medicines</span><strong>{u.health_medications?.length??0}</strong></div>
      {!!u.health_medications?.length&&<ul className="hl-timeline-meds">{u.health_medications.map((m,j)=><li key={m.id??j}>{m.name}{[medLabel(m),m.dosage,m.frequency,m.course_status,m.started_on&&shortDate(m.started_on,year),m.ended_on&&`Ended ${shortDate(m.ended_on,year)}`,m.reason,m.observations].filter(Boolean).length>0&&<small>{[medLabel(m),m.dosage,m.frequency,m.course_status,m.started_on&&shortDate(m.started_on,year),m.ended_on&&`Ended ${shortDate(m.ended_on,year)}`,m.reason,m.observations].filter(Boolean).join(" · ")}</small>}</li>)}</ul>}
      {!!u.health_symptoms?.length&&<p className="hl-update-sub">Symptoms: {u.health_symptoms.map(s=>[s.name,s.severity,s.notes].filter(Boolean).join(" · ")).join("; ")}</p>}
      {!!u.health_documents?.length&&<p className="hl-update-sub">Documents: {u.health_documents.map(d=>d.filename).join(", ")}</p>}
      {u.diagnosis&&<p className="hl-update-sub">Diagnosis: {u.diagnosis}</p>}
      {u.notes&&<p className="hl-notes">{u.notes}</p>}
      {u.recovery_days!=null&&<p className="hl-update-sub">Recovery recorded: {u.recovery_days} days</p>}
      <div className="hl-update-actions"><button disabled={busy} onClick={()=>onEdit(u)}><Pencil size={14}/> Edit</button>{u.episode_position!==1&&<div className="hl-menu-anchor"><button disabled={busy} aria-label={`Update options ${i}`} aria-expanded={menu} onClick={onMenu}><MoreHorizontal size={17}/></button>{menu&&<div className="hl-overflow"><button onClick={onDelete}><Trash size={14}/> Delete update</button></div>}</div>}</div>
    </div>
  </li>;
});

function EpisodeMetaForm({record,today,onClose,onSave}:{record:HealthRecordRow;today:string;onClose:()=>void;onSave:(title:string,start:string,revision?:number)=>Promise<void>}) {
  const [title,setTitle]=useState(record.name),[start,setStart]=useState(record.started_on),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const revision=useRef(record.revision),lock=useRef(false);
  useHealthDraftGuard(title!==record.name||start!==record.started_on,busy);
  const submit=async()=>{if(lock.current)return;if(!title.trim()||!start||start>today||start>(record.ended_on??today)||timeline(record).some(u=>u.episode_position!==1&&u.update_on<start))return setError("Enter a title and a start date on or before every update.");
    lock.current=true;setBusy(true);setError("");try{await onSave(title.trim(),start,revision.current);}catch(e){setError(e instanceof Error?e.message:"Could not save.");}finally{lock.current=false;setBusy(false);}};
  return <SmallSheet title="Edit episode" busy={busy} error={error} onClose={onClose} onSave={submit} saveLabel="Save changes">
    <label className="hw-field"><span>Episode title</span><input maxLength={200} value={title} onChange={e=>setTitle(e.target.value)}/></label>
    <label className="hw-field"><span>Start date</span><input type="date" value={start} max={record.ended_on??today} onChange={e=>setStart(e.target.value)}/></label>
    <p className="hw-hint">Your previous symptoms and notes stay in the timeline.</p>
  </SmallSheet>;
}

function RecoveryForm({record,today,onClose,onSave}:{record:HealthRecordRow;today:string;onClose:()=>void;onSave:(date:string,note:string|null,revision:number|undefined,latest:string)=>Promise<void>}) {
  const initialDate=record.ended_on??today, initialNote=record.recovery_note??"";
  const [date,setDate]=useState(initialDate),[note,setNote]=useState(initialNote),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const lock=useRef(false),base=useRef({revision:record.revision,latest:latestUpdate(record).id});
  useHealthDraftGuard(date!==initialDate||note!==initialNote,busy);
  const submit=async()=>{if(lock.current)return;if(!date||date<record.started_on||date<latestUpdate(record).update_on||date>today)return setError("Choose a date between the last update and today.");
    lock.current=true;setBusy(true);setError("");try{await onSave(date,note.trim()||null,base.current.revision,base.current.latest);}catch(e){setError(e instanceof Error?e.message:"Could not save recovery.");}finally{lock.current=false;setBusy(false);}};
  return <SmallSheet title={record.ended_on?"Edit recovery":"Mark recovered"} busy={busy} error={error} onClose={onClose} onSave={submit} saveLabel="Save recovery">
    <label className="hw-field"><span>Recovery date</span><input type="date" value={date} min={latestUpdate(record).update_on} max={today} onChange={e=>setDate(e.target.value)}/></label>
    {date&&date>=record.started_on&&<p className="hw-hint">Duration: {durationLabel(record.started_on,date)}.</p>}
    <label className="hw-field"><span>Recovery note (optional)</span><textarea aria-label="Recovery note (optional)" rows={4} maxLength={10000} value={note} onChange={e=>setNote(e.target.value)} placeholder="How are you feeling?"/></label>
    <p className="hw-hint">You can still edit the episode after recovery.</p>
  </SmallSheet>;
}

function TrashSheet({onClose,load,restore}:{onClose:()=>void;load:()=>Promise<HealthTrashRow[]>;restore:(row:HealthTrashRow)=>Promise<void>}) {
  const [rows,setRows]=useState<HealthTrashRow[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  useHealthDraftGuard(false,busy);
  useEffect(()=>{let alive=true;load().then(r=>{if(alive)setRows(r);}).catch(e=>{if(alive)setError(e instanceof Error?e.message:"Could not load deleted records.");}).finally(()=>{if(alive)setLoading(false);});return()=>{alive=false;};},[load]);
  const run=async(row:HealthTrashRow)=>{if(lock.current)return;lock.current=true;setBusy(true);setError("");try{await restore(row);setRows(list=>list.filter(r=>r.id!==row.id));}catch(e){setError(e instanceof Error?e.message:"Could not restore.");}finally{lock.current=false;setBusy(false);}};
  return createPortal(<div className="hw-layer" data-no-tab-swipe="true"><div className="hw-backdrop" onClick={onClose}/>
    <section className="hw-sheet" role="dialog" aria-modal="true" aria-label="Recently deleted"><div className="hw-grip"/>
      <header className="hw-head"><div><span className="hw-kicker">Health records</span><h2>Recently deleted</h2></div><button className="hw-close" disabled={busy} onClick={onClose} aria-label="Close"><X size={18}/></button></header>
      <div className="hw-body hl-update-form">{error&&<p role="alert" className="hw-error">{error}</p>}{loading?<p>Loading…</p>:!rows.length?<p className="hw-hint">No deleted entries.</p>:rows.map(row=><div key={row.id} className="hl-undo"><span>{row.name}<small> · {row.kind}</small></span><button disabled={busy} onClick={()=>void run(row)}>Restore</button></div>)}</div>
    </section></div>,document.querySelector(".app-shell")??document.body);
}

function SmallSheet({title,busy,error,onClose,onSave,saveLabel,children}:{title:string;busy:boolean;error:string;onClose:()=>void;onSave:()=>void;saveLabel:string;children:React.ReactNode}) {
  return createPortal(<div className="hw-layer" data-no-tab-swipe="true"><div className="hw-backdrop" onClick={onClose}/>
    <section className="hw-sheet" role="dialog" aria-modal="true" aria-label={title}><div className="hw-grip"/>
      <header className="hw-head"><div><span className="hw-kicker">Health episode</span><h2>{title}</h2></div><button className="hw-close" disabled={busy} onClick={onClose} aria-label="Close"><X size={18}/></button></header>
      <div className="hw-body hl-update-form">{children}</div><footer className="hw-foot">{error&&<p className="hw-error" role="alert">{error}</p>}<div className="hw-actions"><button className="hw-back" disabled={busy} onClick={onClose}>Cancel</button><button className="hw-next" disabled={busy} onClick={onSave}>{busy?"Saving…":saveLabel}</button></div></footer>
    </section></div>,document.querySelector(".app-shell")??document.body);
}
