/** One card per illness episode. Its updates are independent, ordered snapshots. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, memo } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, HeartPulse, Lock, Pencil, Pill, Plus, Stethoscope, Trash, X } from "lucide-react";
import type { HealthRecordRow, HealthUpdateRow } from "@mypro/shared";
import { useHealth } from "../../lib/useHealth";
import { AnimatedNumber } from "../ui/AnimatedNumber";
import { ProgressBar } from "../ui/Progress";
import { useTimelineSheetMotion } from "./useTimelineSheetMotion";
import { HealthWizard } from "./HealthWizard";
import { EpisodeUpdateForm } from "./EpisodeUpdateForm";
import { SEVERITY, editBadge, episodeDay, latestUpdate, medLabel, shortDate, sortRecords, statusLabel, timeline } from "./healthModel";

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}

export function HealthView() {
  const health = useHealth();
  const [newOpen,setNewOpen] = useState(false);
  const [form,setForm] = useState<{ id?: string; edit?: HealthUpdateRow } | null>(null);
  const [detailId,setDetailId] = useState<string|null>(null);
  const [newUpdateId,setNewUpdateId] = useState<string|null>(null);
  const [now,setNow] = useState(Date.now);
  const today = localToday();
  useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),60_000);return()=>window.clearInterval(timer);},[]);
  const records = useMemo(()=>sortRecords(health.records),[health.records]);
  const ongoing = records.filter(r=>!r.ended_on).length;
  const detail = records.find(r=>r.id===detailId);
  const openDetail = (id:string) => { setNewUpdateId(null);setDetailId(id); };
  return <div className="page-content health-view hl-view">
    <header className="page-heading hl-heading"><div>
      <div className="eyebrow muted-eyebrow">HEALTH</div><h1>How you’ve been.</h1>
      <p className="page-meta">{health.loading?"Loading…":health.error?"Could not load episodes":records.length?`${ongoing} ongoing · ${records.length} logged`:"Log it while you’re unwell — fill the rest in later."}</p>
    </div><button type="button" className="habits-add" onClick={()=>setNewOpen(true)} disabled={!health.configured||health.loading||!!health.error} aria-label="Log a sickness"><Plus size={22} strokeWidth={2.4}/></button></header>
    {!health.configured&&<div className="data-banner" role="status">Health records need the backend configured — set VITE_API_URL.</div>}
    {health.error&&<div className="data-banner data-banner-error habits-banner" role="alert"><span>{health.error}</span><button onClick={()=>void health.reload()} aria-label="Retry loading episodes">Retry</button></div>}
    {health.loading?<div className="habits-skeleton" aria-label="Loading records">{[0,1,2].map(i=><i key={i} className="bar"/>)}</div>:health.error?null:!records.length?
      <section className="habits-empty"><span className="habits-empty-mark"><HeartPulse size={26}/></span><h2>Nothing logged</h2><p>Log your symptom and start date. Add updates until you recover.</p><button className="hsheet-save" disabled={!health.configured} onClick={()=>setNewOpen(true)}>Log a sickness</button></section>:
      <>
        <section className="health-record-summary glass-card" aria-label="Episode status breakdown">
          {([{label:"Ongoing",value:ongoing},{label:"Ended",value:records.length-ongoing}]).map(item=><div key={item.label} className="health-record-summary-row"><div><span>{item.label}</span><strong><AnimatedNumber value={item.value}/></strong></div><ProgressBar value={item.value/records.length} height={6}/></div>)}
        </section>
        <div className="hl-cards">{records.map(r=><HealthCard key={r.id} record={r} now={now} today={today} onOpen={()=>openDetail(r.id)} onEdit={()=>{setDetailId(null);setForm({id:r.id,edit:latestUpdate(r)});}}/>)}</div>
      </>}
    <HealthWizard open={newOpen} record={null} records={records} today={today} onClose={()=>setNewOpen(false)}
      onContinue={()=>{setNewOpen(false);setForm({});}} onSave={async input=>{await health.save(input);}}/>
    {form&&<EpisodeUpdateForm records={records} initialId={form.id} edit={form.edit} today={today}
      onClose={()=>{if(form.id)setDetailId(form.id);setForm(null);}}
      onContinue={async(id,input)=>{const row=await health.continueEpisode(id,input);setForm(null);setDetailId(id);setNewUpdateId(latestUpdate(row).id);}}
      onEdit={async(id,input)=>{await health.save(input,id);setForm(null);openDetail(id);}}/>}
    {detail&&!form&&<HealthDetail key={detail.id} record={detail} now={now} today={today} newUpdateId={newUpdateId}
      onClose={()=>{setDetailId(null);setNewUpdateId(null);}}
      onContinue={()=>setForm({id:detail.id})} onEdit={u=>setForm({id:detail.id,edit:u})}
      onRecover={async date=>{await health.recover(detail.id,date,latestUpdate(detail).id);}}
      onDeleteUpdate={async id=>{await health.removeUpdate(detail.id,id);}}
      onDeleteEpisode={async()=>{await health.remove(detail.id);setDetailId(null);}}/>}
  </div>;
}

function HealthCard({record:r,now,today,onOpen,onEdit}:{record:HealthRecordRow;now:number;today:string;onOpen:()=>void;onEdit:()=>void}) {
  const badge=editBadge(r,now), meds=r.health_medications?.length??0;
  const history=timeline(r);
  return <article className={`hl-card ${r.ended_on?"":"ongoing"}`} data-severity={r.severity??"none"}>
    <button className="hl-open" onClick={onOpen} aria-label={`${r.name}: timeline`}>
      <span className="hl-badge" aria-hidden="true"><HeartPulse size={20}/></span>
      <span className="hl-text"><span className="hl-title">{r.name}</span>
        <span className="hl-meta">
          {r.severity&&<span className="hl-sev">{SEVERITY[r.severity].label}</span>}
          <span className="hl-status">{r.ended_on?"Recovered":"Ongoing"}</span>
          <span className="hl-day">Day {episodeDay(r.started_on,r.ended_on??today)}</span>
          {r.doctor_visited&&<span className="hl-flag"><Stethoscope size={12}/> Doctor</span>}
          {!!meds&&<span className="hl-flag"><Pill size={12}/> {meds}</span>}
        </span>
      </span>
    </button>
    <div className="hl-side">{badge.editable?<button className="hl-edit" aria-label={`Edit ${r.name}`} onClick={onEdit}><Pencil size={16}/></button>:<span className="hl-lock"><Lock size={12}/> Locked</span>}</div>
    <button className="hl-chain" onClick={onOpen} aria-label={`View ${history.length} episode updates`}>
      <span>{history.map((u,i)=><span key={u.id}>{i>0&&<span className="hl-arrow"> → </span>}{u.name}</span>)}</span><ChevronRight size={15}/>
    </button>
    <div className="hl-card-footer"><span>{badge.label}</span><span>{history.length} {history.length===1?"update":"updates"}</span></div>
  </article>;
}

function HealthDetail({record:r,now,today,newUpdateId,onClose,onContinue,onEdit,onRecover,onDeleteUpdate,onDeleteEpisode}:{
  record:HealthRecordRow;now:number;today:string;newUpdateId:string|null;onClose:()=>void;onContinue:()=>void;onEdit:(u:HealthUpdateRow)=>void;
  onRecover:(date:string)=>Promise<void>;onDeleteUpdate:(id:string)=>Promise<void>;onDeleteEpisode:()=>Promise<void>;
}) {
  const badge=editBadge(r,now), history=timeline(r);
  const [recovering,setRecovering]=useState(false), [end,setEnd]=useState(today);
  const [confirm,setConfirm]=useState<string|null>(null), [busy,setBusy]=useState(false), [error,setError]=useState("");
  const latestRef=useRef<HTMLLIElement>(null);
  const motion=useTimelineSheetMotion(onClose,busy);
  const [visibleCount,setVisibleCount]=useState(0);
  // The slide is painted with a stable-height light shell. Populate incrementally
  // only after it has finished; at most one update (and its medicines) per task.
  useEffect(()=>{
    if(!motion.ready||visibleCount>=history.length)return;
    let timer=0;
    const frame=requestAnimationFrame(()=>{timer=window.setTimeout(()=>setVisibleCount(n=>Math.min(history.length,n+1)),0);});
    return()=>{cancelAnimationFrame(frame);clearTimeout(timer);};
  },[motion.ready,visibleCount,history.length]);
  useLayoutEffect(()=>{
    const prev=document.body.style.overflow;document.body.style.overflow="hidden";
    const scroll=document.querySelector<HTMLElement>(".view-scroll"),viewOverflow=scroll?.style.overflow;
    if(scroll)scroll.style.overflow="hidden";
    return()=>{document.body.style.overflow=prev;if(scroll)scroll.style.overflow=viewOverflow??"";};
  },[]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!busy)motion.dismiss();};window.addEventListener("keydown",key);
    return()=>window.removeEventListener("keydown",key);
  },[motion.dismiss,busy]);
  useEffect(()=>{if(newUpdateId&&latestRef.current)latestRef.current.scrollIntoView({block:"nearest",behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});},[newUpdateId,visibleCount]);
  const run=async(action:()=>Promise<void>)=>{setBusy(true);setError("");try{await action();setConfirm(null);}catch(e){setError(e instanceof Error?e.message:"Could not save change.");}finally{setBusy(false);}};
  const deleteItem=(id:string,fn:()=>Promise<void>)=>{if(confirm===id)void run(fn);else setConfirm(id);};
  const deleteUpdate=useCallback((id:string)=>deleteItem(id,()=>onDeleteUpdate(id)),[confirm,onDeleteUpdate]);

  return createPortal(<div className="hw-layer hl-detail-layer" data-no-tab-swipe="true" data-motion-owned>
    <div ref={motion.backdrop} className="hw-backdrop" onClick={motion.dismiss}/>
    <section ref={motion.sheet} className="hw-sheet hl-timeline-sheet" role="dialog" aria-modal="true" aria-label="Episode timeline" data-severity={r.severity??"none"}>
      <button className="hl-grip" type="button" aria-label="Drag to close" disabled={busy} {...motion.grip} onClick={e=>{if(e.detail===0)motion.dismiss();}}><span/></button>
      <header className="hw-head"><div><span className="hw-kicker">{r.ended_on?"Recovered":"Ongoing"} · Day {episodeDay(r.started_on,r.ended_on??today)}</span><h2>{r.name}</h2></div><button className="hw-close" disabled={busy} onClick={motion.dismiss} aria-label="Close"><X size={18}/></button></header>
      <div className="hw-body">
        <div className="hl-episode-info"><span>Started <strong>{shortDate(r.started_on)}</strong></span><span>{r.ended_on?<>Recovered <strong>{shortDate(r.ended_on)}</strong></>:<strong>Still ongoing</strong>}</span></div>
        <h3 className="hl-timeline-heading">Timeline <span>{history.length} {history.length===1?"update":"updates"}</span></h3>
        {visibleCount>0&&<ol className="hl-timeline">{history.slice(0,visibleCount).map((u,i)=>
          <TimelineUpdate key={u.id} u={u} i={i} total={history.length} newUpdate={u.id===newUpdateId} latestRef={latestRef}
            editable={badge.editable} busy={busy} confirmDelete={confirm===u.id} onEdit={onEdit} onDelete={deleteUpdate}/>
        )}</ol>}
        {visibleCount<history.length&&<p className="hl-loading-timeline" role="status">Loading timeline…</p>}
        {recovering&&<div className="hl-recovery-form"><label className="hw-field"><span>End date</span><input type="date" value={end} min={latestUpdate(r).update_on} max={today} onChange={e=>setEnd(e.target.value)}/></label><p className="hw-hint">This closes the entire episode. Its 10-day edit window starts on this date.</p>
          <div className="hw-actions"><button className="hw-back" disabled={busy} onClick={()=>setRecovering(false)}>Cancel</button><button className="hw-next" disabled={busy} onClick={()=>{if(!end||end<latestUpdate(r).update_on||end>today)return setError("Choose an end date between the latest update and today.");void run(async()=>{await onRecover(end);setRecovering(false);});}}>Confirm recovery</button></div></div>}
      </div>
      <footer className="hw-foot"><p className="hl-window-note">{badge.label}{r.ended_on&&badge.editable?" · after recovery":""}</p>
        {error&&<p className="hw-error" role="alert">{error}</p>}
        {badge.editable&&<div className="hl-episode-actions"><button className="hw-back" disabled={busy} onClick={onContinue}><Plus size={16}/> Add update</button>
          {!r.ended_on&&!recovering&&<button className="hw-next" disabled={busy} onClick={()=>{setRecovering(true);setEnd(today);setError("");requestAnimationFrame(()=>document.querySelector(".hl-recovery-form")?.scrollIntoView({block:"nearest"}));}}><Check size={16}/> Mark recovered</button>}</div>}
        <button className="hl-delete-episode" disabled={busy} onClick={()=>deleteItem("episode",onDeleteEpisode)}><Trash size={13}/> {confirm==="episode"?"Confirm deleting entire episode":"Delete episode"}</button>
      </footer>
    </section>
  </div>,document.querySelector(".app-shell")??document.body);
}


// Memoized updates: appending the next chunk does not rebuild the medicine
// lists already committed to the document.
const TimelineUpdate=memo(function TimelineUpdate({u,i,total,newUpdate,latestRef,editable,busy,confirmDelete,onEdit,onDelete}:{
  u:HealthUpdateRow;i:number;total:number;newUpdate:boolean;latestRef:React.RefObject<HTMLLIElement|null>;
  editable:boolean;busy:boolean;confirmDelete:boolean;onEdit:(u:HealthUpdateRow)=>void;onDelete:(id:string)=>void;
}) {
  return <li ref={newUpdate?latestRef:undefined} className={newUpdate?"hl-timeline-new":""} data-severity={u.severity??"none"}>
          <div className="hl-timeline-date"><span className="hl-timeline-dot"/>{shortDate(u.update_on)} <span>{i===0?"Started":i===total-1?"Latest update":`Update ${i+1}`}</span></div>
          <div className="hl-update-card">
            <div className="hl-update-title"><h3>{u.name}</h3>{u.severity&&<span className="hl-sev">{SEVERITY[u.severity].label}</span>}</div>
            <div className="hl-update-line"><span><Stethoscope size={14}/> Doctor</span><strong>{u.doctor|| (u.doctor_visited===true?"Visited":u.doctor_visited===false?"Not visited":"Not recorded")}</strong></div>
            {(u.hospital_location||u.consultation_on)&&<p className="hl-update-sub">{[u.hospital_location,shortDate(u.consultation_on)].filter(Boolean).join(" · ")}</p>}
            <div className="hl-update-line"><span><Pill size={14}/> Medicines</span><strong>{u.health_medications?.length??0}</strong></div>
            {!!u.health_medications?.length&&<ul className="hl-timeline-meds">{u.health_medications.map((m,j)=><li key={m.id??j}>{m.name}{[medLabel(m),m.dosage,m.frequency,m.reason,m.observations].filter(Boolean).length>0&&<small>{[medLabel(m),m.dosage,m.frequency,m.reason,m.observations].filter(Boolean).join(" · ")}</small>}</li>)}</ul>}
            {!!u.health_symptoms?.length&&<p className="hl-update-sub">Symptoms: {u.health_symptoms.map(s=>[s.name,s.severity,s.notes].filter(Boolean).join(" · ")).join("; ")}</p>}
            {u.diagnosis&&<p className="hl-update-sub">Diagnosis: {u.diagnosis}</p>}
            {u.notes&&<p className="hl-notes">{u.notes}</p>}
            {u.recovery_days!=null&&<p className="hl-update-sub">Recovery recorded: {u.recovery_days} days</p>}
            {editable&&<div className="hl-update-actions"><button disabled={busy} onClick={()=>onEdit(u)}><Pencil size={14}/> Edit</button>{i>0&&<button disabled={busy} onClick={()=>onDelete(u.id)}><Trash size={14}/> {confirmDelete?"Confirm delete":"Delete update"}</button>}</div>}
          </div>
        </li>;
});
