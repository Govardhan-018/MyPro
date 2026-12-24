import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Plus, Trash, X } from "lucide-react";
import type { HealthRecordRow, HealthUpdateRow, HealthRecordInput, HealthMedicationRow, HealthSeverity, HealthUpdateInput } from "@mypro/shared";
import { continuationProblem, editBadge, latestUpdate, shortDate, SEVERITIES, SEVERITY } from "./healthModel";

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
function fromUpdate(update?: HealthUpdateRow, editing = false): Draft {
  return {
    name: update?.name ?? "", severity: update?.severity ?? "", doctor_visited: update?.doctor_visited ?? null,
    doctor: update?.doctor ?? "", hospital_location: update?.hospital_location ?? "", consultation_on: update?.consultation_on ?? "",
    notes: editing ? update?.notes ?? "" : "", medications: (update?.health_medications ?? []).map(m => ({ ...m })),
  };
}

export function EpisodeUpdateForm({ records, initialId, edit, today, onClose, onContinue, onEdit }: Props) {
  const [id, setId] = useState(initialId ?? "");
  const episode = records.find(r => r.id === id);
  const [baseId, setBaseId] = useState(episode ? latestUpdate(episode).id : "");
  const [draft, setDraft] = useState(() => fromUpdate(edit ?? (episode ? latestUpdate(episode) : undefined), !!edit));
  // Omitted medicines carry forward atomically, including legacy metadata.
  const [medChanged, setMedChanged] = useState(false);
  const [date, setDate] = useState(today);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const eligible = records.filter(r => editBadge(r).editable);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(d => ({ ...d, [key]: value }));
  const pick = (nextId: string) => {
    const next = records.find(r => r.id === nextId);
    setId(nextId); setBaseId(next ? latestUpdate(next).id : "");
    setDraft(fromUpdate(next ? latestUpdate(next) : undefined));
    setConfirmed(false); setMedChanged(false); setError("");
  };
  const changeMed = (i: number, change: Partial<HealthMedicationRow>) => {
    setMedChanged(true); set("medications", draft.medications.map((m,j) => i===j ? { ...m, ...change } : m));
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown",key);
    return () => { window.removeEventListener("keydown",key); document.body.style.overflow = prev; };
  }, [busy,onClose]);
  const submit = async () => {
    if (!episode || !editBadge(episode).editable) return setError("Choose an editable episode.");
    if (!draft.name.trim()) return setError("Enter a symptom.");
    if (!edit && continuationProblem(date,episode,today)) return setError(continuationProblem(date,episode,today)!);
    if (!edit && episode.ended_on && !confirmed) return setError("Confirm that you want to reopen this episode.");
    if (draft.consultation_on > today) return setError("Doctor visit cannot be in the future.");
    if (draft.medications.some(m => !m.name.trim() || (m.quantity != null && (!Number.isInteger(m.quantity) || m.quantity<1 || m.quantity>10000))))
      return setError("Enter a valid name and quantity for each medicine.");
    const data = {
      name: draft.name.trim(), severity: draft.severity || null, doctor_visited: draft.doctor_visited,
      doctor: draft.doctor.trim() || null, hospital_location: draft.hospital_location.trim() || null,
      consultation_on: draft.consultation_on || null, notes: draft.notes.trim() || null,
      ...(medChanged ? { medications: draft.medications.map(({id: _id,...m}) => m) } : {}),
    };
    setBusy(true); setError("");
    try {
      if (edit) await onEdit(id,{ ...data, update_id: edit.id, expected_update_id: baseId });
      else await onContinue(id,{ ...data, update_on: date, confirm_reopen: confirmed, expected_update_id: baseId });
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save update."); }
    finally { setBusy(false); }
  };
  const close = () => { if (!busy) onClose(); };
  return createPortal(<div className="hw-layer" data-no-tab-swipe="true">
    <div className="hw-backdrop" onClick={close}/>
    <section className="hw-sheet" role="dialog" aria-modal="true" aria-label={edit ? "Edit update" : "Continue episode"}>
      <div className="hw-grip"/>
      <header className="hw-head"><div><span className="hw-kicker">Health episode</span><h2>{edit ? "Edit update" : "What changed?"}</h2></div>
        <button className="hw-close" onClick={close} disabled={busy} aria-label="Close"><X size={18}/></button></header>
      <div className="hw-body hl-update-form">
        {!edit && <label className="hw-field"><span>Episode</span><select aria-label="Episode" value={id} onChange={e=>pick(e.target.value)}>
          <option value="">Pick an episode…</option>{eligible.map(r=><option key={r.id} value={r.id}>{r.name} · {r.ended_on ? "Recovered" : "Ongoing"} · {shortDate(r.started_on)}</option>)}
        </select></label>}
        {!eligible.length && <p className="hw-hint">No ongoing or recently recovered episodes.</p>}
        {episode && <>
          <div className="hl-start-reference">Original start · {shortDate(episode.started_on)}{edit && <span> · Update {shortDate(edit.update_on)}</span>}</div>
          {!edit && <>
            <label className="hw-field"><span>Update date</span><input type="date" value={date} min={episode.ended_on ?? latestUpdate(episode).update_on} max={today} onChange={e=>setDate(e.target.value)}/></label>
            {episode.ended_on && <label className="hl-reopen"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Reopen episode recovered on {shortDate(episode.ended_on)}. Its original start and previous updates will stay.</label>}
            <p className="hw-hint">Previous details are filled in. Change only what is different.</p>
          </>}
          <label className="hw-field"><span>Symptom</span><input value={draft.name} maxLength={200} onChange={e=>set("name",e.target.value)}/></label>
          <label className="hw-field"><span>Severity</span><select aria-label="Severity" value={draft.severity} onChange={e=>set("severity",e.target.value as Draft["severity"])}>
            <option value="">Not recorded</option>{SEVERITIES.map(s=><option key={s} value={s}>{SEVERITY[s].label}</option>)}</select></label>
          <details className="hl-change-group"><summary>Doctor <span>{draft.doctor || (draft.doctor_visited===true ? "Visited" : draft.doctor_visited===false ? "Not visited" : "Not recorded")}</span></summary>
            <label className="hw-field"><span>Doctor visited</span><select value={draft.doctor_visited===null?"":String(draft.doctor_visited)} onChange={e=>set("doctor_visited",e.target.value===""?null:e.target.value==="true")}><option value="">Not recorded</option><option value="true">Yes</option><option value="false">No</option></select></label>
            <label className="hw-field"><span>Doctor / hospital</span><input value={draft.doctor} maxLength={200} onChange={e=>set("doctor",e.target.value)}/></label>
            <label className="hw-field"><span>Location</span><input value={draft.hospital_location} maxLength={200} onChange={e=>set("hospital_location",e.target.value)}/></label>
            <label className="hw-field"><span>Visit date</span><input type="date" max={today} value={draft.consultation_on} onChange={e=>set("consultation_on",e.target.value)}/></label>
          </details>
          <details className="hl-change-group"><summary>Medicines <span>{draft.medications.length} recorded</span></summary>
            {draft.medications.map((m,i)=><div key={i} className="hl-med-edit">
              <div className="hw-med-top"><label className="hw-field"><span>Medicine {i+1}</span><input value={m.name} onChange={e=>changeMed(i,{name:e.target.value})}/></label>
              <button aria-label={`Remove medicine ${i+1}`} className="hw-icon" onClick={()=>{setMedChanged(true);set("medications",draft.medications.filter((_,j)=>j!==i));}}><Trash size={16}/></button></div>
              <div className="hw-row"><label className="hw-field"><span>Form</span><select value={m.form??""} onChange={e=>changeMed(i,{form:(e.target.value||null) as HealthMedicationRow["form"]})}><option value="">Not recorded</option><option value="pills">Pills</option><option value="syrup">Syrup</option><option value="other">Other</option></select></label>
              <label className="hw-field"><span>Quantity</span><input type="number" min="1" max="10000" value={m.quantity??""} onChange={e=>changeMed(i,{quantity:e.target.value?Number(e.target.value):null})}/></label></div>
            </div>)}
            <button className="hw-add" disabled={draft.medications.length>=30} onClick={()=>{setMedChanged(true);set("medications",[...draft.medications,{name:"",form:null,quantity:null}]);}}><Plus size={16}/> Add medicine</button>
          </details>
          <label className="hw-field"><span>{edit ? "Notes" : "What changed? (optional)"}</span><textarea rows={3} maxLength={10000} value={draft.notes} onChange={e=>set("notes",e.target.value)} placeholder="New symptoms, improvement, or other changes…"/></label>
        </>}
      </div>
      <footer className="hw-foot">{error&&<p className="hw-error" role="alert">{error}</p>}<div className="hw-actions"><button className="hw-back" disabled={busy} onClick={close}>Cancel</button><button className="hw-next" onClick={submit} disabled={!episode||busy}>{busy?"Saving…":edit?"Save changes":"Save update"}</button></div></footer>
    </section>
  </div>,document.querySelector(".app-shell")??document.body);
}
