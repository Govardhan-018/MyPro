import { Plus, Trash } from "lucide-react";
import type { HealthMedicationRow } from "@mypro/shared";

export function MedicationFields({ medicines, onChange, today }: {
  medicines: HealthMedicationRow[]; onChange: (next: HealthMedicationRow[]) => void; today: string;
}) {
  const patch = (i:number, change:Partial<HealthMedicationRow>) => onChange(medicines.map((m,j)=>i===j?{...m,...change}:m));
  return <div className="hl-med-fields">
    {!medicines.length && <p className="hw-hint">No medicines recorded.</p>}
    {medicines.map((m,i)=><div className="hl-med-edit" key={m.id??i}>
      <div className="hw-med-top">
        <label className="hw-field"><span>Medicine {i+1}</span><input maxLength={200} value={m.name} onChange={e=>patch(i,{name:e.target.value})}/></label>
        <button type="button" className="hw-icon" aria-label={`Remove medicine ${i+1}`} onClick={()=>onChange(medicines.filter((_,j)=>i!==j))}><Trash size={16}/></button>
      </div>
      <div className="hw-row"><label className="hw-field"><span>Dose</span><input value={m.dosage??""} placeholder="e.g. 500 mg" onChange={e=>patch(i,{dosage:e.target.value||null})}/></label>
        <label className="hw-field"><span>Frequency</span><input value={m.frequency??""} placeholder="e.g. twice daily" onChange={e=>patch(i,{frequency:e.target.value||null})}/></label></div>
      <div className="hw-row"><label className="hw-field"><span>Form</span><select aria-label="Form" value={m.form??""} onChange={e=>patch(i,{form:(e.target.value||null) as HealthMedicationRow["form"]})}><option value="">Not recorded</option><option value="pills">Pills</option><option value="syrup">Syrup</option><option value="other">Other</option></select></label>
        <label className="hw-field"><span>Quantity</span><input type="number" inputMode="numeric" min={1} max={10000} value={m.quantity??""} onChange={e=>patch(i,{quantity:e.target.value?Number(e.target.value):null})}/></label></div>
      <div className="hw-row"><label className="hw-field"><span>Started</span><input type="date" max={today} value={m.started_on??""} onChange={e=>patch(i,{started_on:e.target.value||null})}/></label>
        <label className="hw-field"><span>Ended</span><input type="date" min={m.started_on??undefined} max={today} value={m.ended_on??""} onChange={e=>patch(i,{ended_on:e.target.value||null})}/></label></div>
      <label className="hw-field"><span>Status</span><select aria-label="Status" value={m.course_status??""} onChange={e=>patch(i,{course_status:(e.target.value||null) as HealthMedicationRow["course_status"]})}>
        <option value="">Not recorded</option><option value="active">Active</option><option value="completed">Completed</option><option value="stopped">Stopped</option>
      </select></label>
      {(m.reason||m.observations)&&<details className="hl-change-group"><summary>Previous medicine details</summary>
        <label className="hw-field"><span>Reason</span><input value={m.reason??""} onChange={e=>patch(i,{reason:e.target.value||null})}/></label>
        <label className="hw-field"><span>Observations</span><textarea value={m.observations??""} onChange={e=>patch(i,{observations:e.target.value||null})}/></label>
      </details>}
    </div>)}
    <button type="button" className="hw-add" disabled={medicines.length>=30} onClick={()=>onChange([...medicines,{name:"",course_status:"active"}])}><Plus size={16}/> Add medicine</button>
  </div>;
}
