/**
 * Log or edit a sickness, one focused screen at a time.
 *
 *   1. Origin, symptom & dates      (symptom + start date: the only required fields)
 *   2. Severity & doctor visit
 *   3. Doctor / hospital details    (only when "Did you visit a doctor?" = Yes)
 *   4. Medications                  (both paths)
 *   5. Recovery & notes             → Save Record
 *
 * Swipe left for the next step, right for the previous; the dots and the
 * Back / Next buttons do the same for anyone not swiping. Once step 1 is
 * filled, Save is available from every step — log it now, finish it later.
 *
 * The swipe is axis-locked like the habit bars: nothing moves until 10px of
 * travel, and it is claimed only when clearly sideways. A mouse drag that
 * starts in a text field is left alone so text can be selected.
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { HealthRecordInput, HealthRecordRow, HealthSeverity, HealthMedicationRow } from "@mypro/shared";
import { MedicationFields } from "./MedicationFields";
import { useHealthDraftGuard } from "./useHealthSheet";
import { healthRequestId, SEVERITIES, SEVERITY, shortDate, durationLabel, medicationProblem } from "./healthModel";

type StepId = "origin" | "severity" | "doctor" | "meds" | "recovery";

const STEP_TITLE: Record<StepId, string> = {
  origin: "What’s going on?",
  severity: "How bad is it?",
  doctor: "The doctor visit",
  meds: "Medicines",
  recovery: "Recovery & notes",
};

interface Draft {
  origin: "new" | "continuation";
  parentId: string;
  name: string;
  startedOn: string;
  endedOn: string;
  severity: HealthSeverity | "";
  doctor: "" | "yes" | "no";
  doctorName: string;
  location: string;
  visitOn: string;
  meds: HealthMedicationRow[];
  recoveryNote: string;
  notes: string;
}

function draftFrom(record: HealthRecordRow | null | undefined, today: string): Draft {
  if (!record) {
    return {
      origin: "new",
      parentId: "",
      name: "",
      startedOn: today,
      endedOn: "",
      severity: "",
      doctor: "",
      doctorName: "",
      location: "",
      visitOn: "",
      meds: [],
      recoveryNote: "",
      notes: "",
    };
  }
  return {
    origin: record.parent_record_id ? "continuation" : "new",
    parentId: record.parent_record_id ?? "",
    name: record.name,
    startedOn: record.started_on,
    endedOn: record.ended_on ?? "",
    severity: record.severity ?? "",
    doctor: record.doctor_visited === true ? "yes" : record.doctor_visited === false ? "no" : "",
    doctorName: record.doctor ?? "",
    location: record.hospital_location ?? "",
    visitOn: record.consultation_on ?? "",
    meds: (record.health_medications ?? []).map(m=>({...m})),
    recoveryNote: record.recovery_note??"",
    notes: record.notes ?? "",
  };
}

const orNull = (v: string) => (v.trim() ? v.trim() : null);

function toInput(d: Draft): HealthRecordInput {
  const doctorVisited = d.doctor === "yes" ? true : d.doctor === "no" ? false : null;
  return {
    name: d.name.trim(),
    started_on: d.startedOn,
    ended_on: orNull(d.endedOn),
    severity: d.severity || null,
    parent_record_id: d.origin === "continuation" ? orNull(d.parentId) : null,
    doctor_visited: doctorVisited,
    // Details belong to a visit; saying "No" clears them.
    doctor: doctorVisited ? orNull(d.doctorName) : null,
    hospital_location: doctorVisited ? orNull(d.location) : null,
    consultation_on: doctorVisited ? orNull(d.visitOn) : null,
    recovery_note: d.endedOn ? orNull(d.recoveryNote) : null,
    notes: orNull(d.notes),
    medications: d.meds,

  };
}

/** Travel before a swipe is decided, and how sideways it must be. */
const SLOP = 10;
const AXIS_RATIO = 1.5;

export function HealthWizard({
  open,
  record,
  records,
  today,
  onClose,
  onSave,
  onContinue,
  recurrence,
}: {
  open: boolean;
  /** Edit this record; absent → a new one. */
  record?: HealthRecordRow | null;
  /** Everything logged, for the Continuation picker. */
  records: HealthRecordRow[];
  today: string;
  onClose: () => void;
  onSave: (input: HealthRecordInput) => Promise<void>;
  onContinue: () => void;
  recurrence?: HealthRecordRow;
}) {
  const initial = () => ({...draftFrom(record,today),...(recurrence?{name:recurrence.name}:{} )});
  const [draft, setDraft] = useState<Draft>(initial);
  const [dirty,setDirty] = useState(false);
  const request=useRef(healthRequestId()), inFlight=useRef(false);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const stepRefs = useRef<(HTMLDivElement | null)[]>([]);
  const gesture = useRef<{ x: number; y: number; axis: "x" | "y" | null; dx: number; id: number } | null>(null);
  const swallowClick = useRef(false);

  const steps = useMemo<StepId[]>(
    () => ["origin", "severity", ...(draft.doctor === "yes" ? (["doctor"] as const) : []), "meds", "recovery"],
    [draft.doctor],
  );
  const current = Math.min(step, steps.length - 1);
  const last = current === steps.length - 1;

  const firstStepProblem = !draft.name.trim()
    ? "Name the symptom to continue"
    : !draft.startedOn
      ? "Pick when it started"
      : draft.startedOn > today || draft.endedOn > today || draft.visitOn > today
        ? "Dates cannot be in the future"
        : recurrence?.ended_on && draft.startedOn<recurrence.ended_on
          ? "Recurrence cannot precede the previous recovery"
      : draft.endedOn && draft.endedOn < draft.startedOn
        ? "It can’t end before it started"
        : draft.origin === "continuation" && !draft.parentId
          ? "Pick the sickness this continues"
          : null;

  useHealthDraftGuard(open&&dirty,open&&saving);
  // The viewport takes the height of the step on screen, so a short step
  // doesn't leave a tall empty sheet behind it.
  useLayoutEffect(() => {
    const el = stepRefs.current[current];
    const vp = viewportRef.current;
    if (!open || !el || !vp) return;
    const fit = () => (vp.style.height = `${el.offsetHeight}px`);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, current, steps.length]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDirty(true);
    setDraft((d) => ({ ...d, [key]: value }));
    setError(null);
  };

  const go = (to: number) => {
    const target = Math.max(0, Math.min(steps.length - 1, to));
    if (target > 0 && current === 0 && firstStepProblem) {
      setError(firstStepProblem);
      return;
    }
    setError(null);
    setStep(target);
  };

  const save = async () => {
    if(inFlight.current)return;
    const medProblem=medicationProblem(draft.meds,today);
    if(medProblem){setStep(steps.indexOf("meds"));setError(medProblem);return;}
    if (firstStepProblem) {
      setStep(0);
      setError(firstStepProblem);
      return;
    }
    inFlight.current=true;setSaving(true);
    setError(null);
    try {
      await onSave({...toInput(draft),request_id:request.current,previous_episode_id:recurrence?.id});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
      setSaving(false);
    } finally { inFlight.current=false; }
  };

  // ---- swipe between steps --------------------------------------------
  const paint = (dx: number) => {
    const track = trackRef.current;
    if (!track) return;
    // Resist past either end.
    const edge = (dx > 0 && current === 0) || (dx < 0 && current === steps.length - 1);
    track.style.transform = `translate3d(calc(${-current * 100}% + ${edge ? dx * 0.25 : dx}px), 0, 0)`;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    // A mouse drag in a field selects text; a finger drag there is a swipe
    // (touch selects with a long-press), and most steps are mostly fields.
    if ((e.target as HTMLElement).closest("input, textarea, select, button")) return;
    gesture.current = { x: e.clientX, y: e.clientY, axis: null, dx: 0, id: e.pointerId };
    swallowClick.current = false;
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.axis) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      if (Math.abs(dx) > Math.abs(dy) * AXIS_RATIO) {
        g.axis = "x";
        trackRef.current?.classList.add("dragging");
      } else {
        gesture.current = null;
        return;
      }
    }
    g.dx = dx;
    paint(dx);
  };
  const onPointerEnd = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.axis !== "x") return;
    swallowClick.current = true;
    const track = trackRef.current;
    track?.classList.remove("dragging");
    // Back to this step's own position (React re-renders it if the step changes).
    if (track) track.style.transform = `translate3d(${-current * 100}%, 0, 0)`;
    const width = viewportRef.current?.offsetWidth ?? 320;
    if (Math.abs(g.dx) > Math.min(90, width * 0.22)) go(current + (g.dx < 0 ? 1 : -1));
  };

  if (!open) return null;

  const others = records.filter((r) => r.id !== record?.id);
  const accent = draft.severity || "none";

  const stepBody = (id: StepId) => {
    switch (id) {
      case "origin":
        return (
          <>
            {recurrence?<p className="hw-hint">Linked to {recurrence.name} · recovered {shortDate(recurrence.ended_on,Number(today.slice(0,4)))}</p>:<div className="hw-segment" role="radiogroup" aria-label="Is this new?">
              {(["new", "continuation"] as const).map((o) => (
                <button
                  key={o}
                  type="button"
                  role="radio"
                  aria-checked={draft.origin === o}
                  className={draft.origin === o ? "selected" : ""}
                  onClick={() => o === "continuation" ? onContinue() : set("origin", o)}
                  disabled={o === "continuation" && !others.some(r => r.editable)}
                >
                  {o === "new" ? "New sickness" : "Continuation"}
                </button>
              ))}
            </div>}
            <label className="hw-field">
              <span>
                Symptom <em>required</em>
              </span>
              <input
                value={draft.name}
                maxLength={200}
                placeholder="Fever, sore throat…"
                autoComplete="off"
                enterKeyHint="next"
                onChange={(e) => set("name", e.target.value)}
              />
            </label>
            <div className="hw-row">
              <label className="hw-field">
                <span>
                  Started <em>required</em>
                </span>
                <input type="date" value={draft.startedOn} min={recurrence?.ended_on??undefined} max={today} onChange={(e) => set("startedOn", e.target.value)} />
              </label>
              <label className="hw-field">
                <span>Ended</span>
                <input
                  type="date"
                  value={draft.endedOn}
                  min={draft.startedOn || undefined}
                  max={today}
                  onChange={(e) => set("endedOn", e.target.value)}
                />
              </label>
            </div>
            <p className="hw-hint">Leave “Ended” empty while it’s still going on.</p>
          </>
        );
      case "severity":
        return (
          <>
            <div className="hw-severity" role="radiogroup" aria-label="Severity">
              {SEVERITIES.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={draft.severity === s}
                  data-severity={s}
                  className={draft.severity === s ? "selected" : ""}
                  onClick={() => set("severity", draft.severity === s ? "" : s)}
                >
                  <i aria-hidden="true" />
                  <strong>{SEVERITY[s].label}</strong>
                  <small>{SEVERITY[s].hint}</small>
                </button>
              ))}
            </div>
            <div className="hw-question">Did you visit a doctor?</div>
            <div className="hw-segment" role="radiogroup" aria-label="Did you visit a doctor?">
              {(["yes", "no"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={draft.doctor === v}
                  className={draft.doctor === v ? "selected" : ""}
                  onClick={() => set("doctor", draft.doctor === v ? "" : v)}
                >
                  {v === "yes" ? "Yes" : "No"}
                </button>
              ))}
            </div>
          </>
        );
      case "doctor":
        return (
          <>
            <label className="hw-field">
              <span>Doctor or hospital</span>
              <input
                value={draft.doctorName}
                maxLength={200}
                placeholder="Dr. Rao, City Hospital…"
                onChange={(e) => set("doctorName", e.target.value)}
              />
            </label>
            <label className="hw-field">
              <span>Location</span>
              <input value={draft.location} maxLength={200} placeholder="Area or city" onChange={(e) => set("location", e.target.value)} />
            </label>
            <label className="hw-field">
              <span>When you went</span>
              <input
                type="date"
                value={draft.visitOn}
                min={draft.startedOn || undefined}
                max={today}
                onChange={(e) => set("visitOn", e.target.value)}
              />
            </label>
          </>
        );
      case "meds":
        return <MedicationFields medicines={draft.meds} today={today} onChange={m=>set("meds",m)}/>;
      case "recovery":
        return <>
          {draft.endedOn && <>
            <p className="hw-hint">Duration: {durationLabel(draft.startedOn,draft.endedOn)} (inclusive).</p>
            <label className="hw-field"><span>Recovery note</span><textarea rows={3} maxLength={10000} value={draft.recoveryNote} onChange={e=>set("recoveryNote",e.target.value)}/></label>
          </>}
          <label className="hw-field"><span>Notes</span><textarea rows={5} value={draft.notes} maxLength={10000} placeholder="Anything to remember…" onChange={e=>set("notes",e.target.value)}/></label>
        </>;

    }
  };

  return createPortal(
    <div className="hw-layer" role="presentation" data-no-tab-swipe="true">
      <div className="hw-backdrop" onClick={() => !saving && onClose()} aria-hidden="true" />
      <div
        className="hw-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={record ? "Edit health record" : "Log a sickness"}
        data-severity={accent}
      >
        <div className="hw-grip" aria-hidden="true" />
        <header className="hw-head">
          <div>
            <span className="hw-kicker">
              Step {current + 1} of {steps.length}
            </span>
            <h2>{STEP_TITLE[steps[current]]}</h2>
          </div>
          {!last && !firstStepProblem && (
            <button type="button" className="hw-quicksave" onClick={save} disabled={saving}>
              Save now
            </button>
          )}
          <button type="button" className="hw-close" onClick={onClose} aria-label="Close" disabled={saving}>
            <X size={18} />
          </button>
        </header>

        <div className="hw-dots" role="tablist" aria-label="Steps">
          {steps.map((id, i) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={i === current}
              aria-label={`Step ${i + 1}: ${STEP_TITLE[id]}`}
              className={i === current ? "active" : i < current ? "done" : ""}
              onClick={() => go(i)}
            />
          ))}
        </div>

        <div className="hw-body">
          <div
            ref={viewportRef}
            className="hw-viewport"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onClickCapture={(e) => {
              if (swallowClick.current) {
                e.preventDefault();
                e.stopPropagation();
                swallowClick.current = false;
              }
            }}
          >
            <div ref={trackRef} className="hw-track" style={{ transform: `translate3d(${-current * 100}%, 0, 0)` }}>
              {steps.map((id, i) => (
                <div
                  key={id}
                  ref={(el) => {
                    stepRefs.current[i] = el;
                  }}
                  className="hw-step"
                  aria-hidden={i !== current}
                  inert={i !== current}
                >
                  {stepBody(id)}
                </div>
              ))}
            </div>
          </div>
        </div>

        <footer className="hw-foot">
          {error && (
            <p className="hw-error" role="alert">
              {error}
            </p>
          )}
          <div className="hw-actions">
            <button
              type="button"
              className="hw-back"
              onClick={() => (current === 0 ? onClose() : go(current - 1))}
              disabled={saving}
            >
              {current === 0 ? "Cancel" : "Back"}
            </button>
            {last ? (
              <button type="button" className="hw-next" onClick={save} disabled={saving}>
                {saving ? "Saving…" : "Save Record"}
              </button>
            ) : (
              <button type="button" className="hw-next" onClick={() => go(current + 1)} disabled={saving}>
                Next
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>,
    document.querySelector(".app-shell") ?? document.body,
  );
}
