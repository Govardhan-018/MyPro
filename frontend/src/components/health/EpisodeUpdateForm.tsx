import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { HealthRecordRow, HealthUpdateRow, HealthRecordInput, HealthMedicationRow, HealthSeverity, HealthUpdateInput } from "@mypro/shared";
import { healthRequestId, activeMedicines, continuationProblem, latestUpdate, medicationProblem, shortDate, updateAt, SEVERITIES, SEVERITY } from "./healthModel";
import { MedicationFields } from "./MedicationFields";
import { useHealthDraftGuard } from "./useHealthSheet";

type Props = {
  records: HealthRecordRow[]; initialId?: string; edit?: HealthUpdateRow; today: string;
  onClose: () => void;
  onContinue: (id: string, input: HealthUpdateInput) => Promise<void>;
  onEdit: (id: string, input: Partial<HealthRecordInput> & { update_id: string; expected_update_id: string }) => Promise<void>;
};
type Draft = {
  name: string; severity: HealthSeverity | ""; doctor_visited: boolean | null; doctor: string;
  hospital_location: string; consultation_on: string; notes: string; medications: HealthMedicationRow[];
};
function fromUpdate(update: HealthUpdateRow | undefined, editing: boolean, date: string): Draft {
  return {
    name: update?.name ?? "", severity: update?.severity ?? "", doctor_visited: update?.doctor_visited ?? null,
    doctor: update?.doctor ?? "", hospital_location: update?.hospital_location ?? "", consultation_on: update?.consultation_on ?? "",
    notes: editing ? update?.notes ?? "" : "",
    medications: (editing ? update?.health_medications??[] : activeMedicines(update?.health_medications??[],date)).map(m => ({ ...m })),
  };
}

export function EpisodeUpdateForm({ records, initialId, edit, today, onClose, onContinue, onEdit }: Props) {
  const [id, setId] = useState(initialId ?? "");
  const episode = records.find(r => r.id === id);
  const firstDate = edit?.update_on ?? (episode?.ended_on && episode.ended_on<today ? episode.ended_on : today);
  const [base, setBase] = useState(()=>({id:episode?latestUpdate(episode).id:"",revision:episode?.revision}));
  const [date, setDate] = useState(firstDate);
  const [draft, setDraft] = useState(() => fromUpdate(edit ?? (episode ? updateAt(episode,firstDate) : undefined), !!edit,firstDate));
  const [dirty,setDirty] = useState(false);
  const [fieldsChanged,setFieldsChanged] = useState(false);
  const [medChanged, setMedChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight=useRef(false), request=useRef(healthRequestId());
  useHealthDraftGuard(dirty,busy);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {setDirty(true);setFieldsChanged(true);setDraft(d => ({ ...d, [key]: value }));setError("");};
  const pick = (nextId: string) => {
    if(dirty&&!window.confirm("Discard changes for this episode?"))return;
    const next = records.find(r => r.id === nextId);
    const nextDate=next?.ended_on&&next.ended_on<today?next.ended_on:today;
    setId(nextId); setDate(nextDate);setBase({id:next?latestUpdate(next).id:"",revision:next?.revision});
    setDraft(fromUpdate(next ? updateAt(next,nextDate) : undefined,false,nextDate));
    setMedChanged(false);setDirty(false);setFieldsChanged(false);setError("");request.current=healthRequestId();
  };
  const changeDate=(value:string)=>{
    setDate(value);setDirty(true);setError("");
    if(!edit&&episode&&!fieldsChanged)setDraft(fromUpdate(updateAt(episode,value),false,value));
  };
  const submit = async () => {
    if(inFlight.current)return;
    if (!episode) return setError("Choose an episode.");
    if (!draft.name.trim()) return setError("Enter a symptom.");
    const problem=continuationProblem(date,episode,today);
    if(problem)return setError(problem);
    if(edit?.episode_position===1&&date!==episode.started_on)return setError("Change the start date in Edit episode.");
    if (draft.consultation_on > today) return setError("Doctor visit cannot be in the future.");
    const medProblem=medicationProblem(draft.medications,today);if(medProblem)return setError(medProblem);
    const data = {
      name: draft.name.trim(), severity: draft.severity || null, doctor_visited: draft.doctor_visited,
      doctor: draft.doctor.trim() || null, hospital_location: draft.hospital_location.trim() || null,
      consultation_on: draft.consultation_on || null, notes: draft.notes.trim() || null,
      ...(medChanged || !edit ? { medications: draft.medications.map(m=>edit?m:{...m,id:undefined}) } : {}),
      update_on: date, expected_update_id:base.id, expected_revision:base.revision,
    };
    inFlight.current=true;setBusy(true);setError("");
    try {
      if (edit) await onEdit(id,{ ...data, update_id: edit.id });
      else await onContinue(id,{ ...data, request_id:request.current });
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save update."); }
    finally { inFlight.current=false;setBusy(false); }
  };
  return createPortal(<div className="hw-layer" data-no-tab-swipe="true">
    <div className="hw-backdrop" onClick={onClose}/>
    <section className="hw-sheet" role="dialog" aria-modal="true" aria-label={edit ? "Edit update" : "Add update"}>
      <div className="hw-grip"/>
      <header className="hw-head"><div><span className="hw-kicker">{episode?.name??"Health episode"}</span><h2>{edit ? "Edit update" : "What changed?"}</h2></div>
        <button className="hw-close" onClick={onClose} disabled={busy} aria-label="Close"><X size={18}/></button></header>
      <div className="hw-body hl-update-form">
        {!edit&&!initialId && <label className="hw-field"><span>Episode</span><select aria-label="Episode" value={id} onChange={e=>pick(e.target.value)}>
          <option value="">Pick an episode…</option>{records.map(r=><option key={r.id} value={r.id}>{r.name} · {r.ended_on ? "Recovered" : "Ongoing"} · {shortDate(r.started_on,Number(today.slice(0,4)))}</option>)}
        </select></label>}
        {episode && <>
          <div className="hl-start-reference">Started {shortDate(episode.started_on,Number(today.slice(0,4)))}{episode.ended_on&&` · Recovered ${shortDate(episode.ended_on,Number(today.slice(0,4)))}`}</div>
          {edit?.episode_position===1?<p className="hw-hint">Change the first date in Edit episode.</p>:<label className="hw-field"><span>Update date</span><input type="date" value={date} min={episode.started_on} max={episode.ended_on??today} onChange={e=>changeDate(e.target.value)}/></label>}
          {!edit&&<p className="hw-hint">Doctor and active medicines are filled in from the previous update. Change only what is different.{episode.ended_on&&" To log after recovery, reopen first."}</p>}
          <label className="hw-field"><span>Symptom</span><input value={draft.name} maxLength={200} onChange={e=>set("name",e.target.value)}/></label>
          <label className="hw-field"><span>Severity</span><select aria-label="Severity" value={draft.severity} onChange={e=>set("severity",e.target.value as Draft["severity"])}>
            <option value="">Not recorded</option>{SEVERITIES.map(s=><option key={s} value={s}>{SEVERITY[s].label}</option>)}</select></label>
          <label className="hw-field"><span>{edit ? "Notes" : "What changed? (optional)"}</span><textarea aria-label={edit?"Notes":"What changed? (optional)"} rows={3} maxLength={10000} value={draft.notes} onChange={e=>set("notes",e.target.value)} placeholder="New symptoms, improvement, or other changes…"/></label>
          <details className="hl-change-group"><summary>Doctor <span>{draft.doctor || (draft.doctor_visited===true ? "Visited" : draft.doctor_visited===false ? "Not visited" : "Not recorded")}</span></summary>
            <label className="hw-field"><span>Doctor visited</span><select value={draft.doctor_visited===null?"":String(draft.doctor_visited)} onChange={e=>set("doctor_visited",e.target.value===""?null:e.target.value==="true")}><option value="">Not recorded</option><option value="true">Yes</option><option value="false">No</option></select></label>
            <label className="hw-field"><span>Doctor / hospital</span><input value={draft.doctor} maxLength={200} onChange={e=>set("doctor",e.target.value)}/></label>
            <label className="hw-field"><span>Location</span><input value={draft.hospital_location} maxLength={200} onChange={e=>set("hospital_location",e.target.value)}/></label>
            <label className="hw-field"><span>Visit date</span><input type="date" max={today} value={draft.consultation_on} onChange={e=>set("consultation_on",e.target.value)}/></label>
          </details>
          <details className="hl-change-group"><summary>Medicines <span>{draft.medications.length} recorded</span></summary>
            <MedicationFields medicines={draft.medications} today={today} onChange={m=>{setMedChanged(true);set("medications",m);}}/>
          </details>
        </>}
      </div>
      <footer className="hw-foot">{error&&<p className="hw-error" role="alert">{error}</p>}<div className="hw-actions"><button className="hw-back" disabled={busy} onClick={onClose}>Cancel</button><button className="hw-next" onClick={submit} disabled={!episode||busy}>{busy?"Saving…":edit?"Save changes":"Save update"}</button></div></footer>
    </section>
  </div>,document.querySelector(".app-shell")??document.body);
}
