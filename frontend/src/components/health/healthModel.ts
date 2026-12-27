/**
 * Small, pure pieces of the Health page: labels, the edit countdown and the
 * card order. Kept apart from the components so they are tested.
 */
import type { HealthRecordRow, HealthUpdateRow, HealthSeverity, MedicationForm, HealthMedicationRow } from "@mypro/shared";

export const SEVERITY: Record<HealthSeverity, { label: string; hint: string }> = {
  mild: { label: "Mild", hint: "Uncomfortable, carrying on" },
  moderate: { label: "Moderate", hint: "Slowed you down" },
  severe: { label: "Severe", hint: "Stopped you" },
};
export const SEVERITIES: HealthSeverity[] = ["mild", "moderate", "severe"];

export const MED_FORMS: { id: MedicationForm; label: string }[] = [
  { id: "pills", label: "Pills" },
  { id: "syrup", label: "Syrup" },
  { id: "other", label: "Other" },
];

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "12 Nov" (this year) or "12 Nov 2025". */
export function shortDate(iso: string | null | undefined, thisYear?: number): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const year = thisYear ?? new Date().getFullYear();
  return `${d} ${MON[m - 1]}${y === year ? "" : ` ${y}`}`;
}

/** "Ongoing", or "12 Nov – 18 Nov". */
export function statusLabel(r: Pick<HealthRecordRow, "started_on" | "ended_on">, thisYear?: number): string {
  if (!r.ended_on) return "Ongoing";
  return `${shortDate(r.started_on, thisYear)} – ${shortDate(r.ended_on, thisYear)}`;
}

/** A client mutation token, also usable on older/insecure development WebViews. */
export function healthRequestId():string {
  return globalThis.crypto?.randomUUID?.() ?? "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{
    const n=Math.floor(Math.random()*16);return (c==="x"?n:(n&3)|8).toString(16);
  });
}

/** Old deadline flags are historical; no episode is locked. */
export function editBadge(_r: Pick<HealthRecordRow, "editable" | "editable_until" | "ended_on">, _now?: number) {
  return { editable: true, label: "Editable" };
}

/** Match PostgreSQL's account-local calendar, even when the device is travelling. */
export function accountToday(timezone: string, now = new Date()): string {
  const format = (zone: string) => new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  let parts: Intl.DateTimeFormatPart[];
  try { parts = format(timezone || "UTC"); } catch { parts = format("UTC"); }
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Ongoing first, then most recent start first. */
export function sortRecords(records: HealthRecordRow[]): HealthRecordRow[] {
  return [...records].sort((a, b) => {
    const ongoing = Number(!b.ended_on) - Number(!a.ended_on);
    return ongoing || (b.started_on ?? "").localeCompare(a.started_on ?? "");
  });
}

/** "Pills × 21", "Syrup", or "" for a medicine with no form. */
export function medLabel(m: { form?: MedicationForm | null; quantity?: number | null }): string {
  const form = MED_FORMS.find((f) => f.id === m.form)?.label ?? "";
  if (m.quantity && form) return `${form} × ${m.quantity}`;
  if (m.quantity) return `× ${m.quantity}`;
  return form;
}

/** Dates are calendar days, not elapsed 24-hour intervals (DST safe). */
export function episodeDay(started: string, until: string): number {
  return Math.max(1, Math.round((Date.parse(until) - Date.parse(started)) / 86_400_000) + 1);
}
export function durationLabel(started:string,until:string):string {
  const days=episodeDay(started,until);return `${days} ${days===1?"day":"days"}`;
}
export function timeline(r: HealthRecordRow): HealthUpdateRow[] {
  return r.updates?.length ? [...r.updates].sort((a,b) => a.update_on.localeCompare(b.update_on) || a.episode_position-b.episode_position) : [{ ...r, update_on: r.started_on, episode_position: 1 }];
}
export function latestUpdate(r: HealthRecordRow): HealthUpdateRow {
  return timeline(r).at(-1)!;
}
export function continuationProblem(date: string, r: HealthRecordRow, today: string): string | null {
  if (!date || date > today) return "Choose an update date no later than today.";
  if (date < r.started_on) return "An update cannot precede the episode start.";
  if (r.ended_on && date > r.ended_on) return "Choose a date through recovery, or reopen the episode first.";
  return null;
}

export function updateAt(r: HealthRecordRow, date: string): HealthUpdateRow {
  return timeline(r).filter(u => u.update_on <= date).at(-1) ?? timeline(r)[0];
}

export function activeMedicines(meds: HealthMedicationRow[], date: string): HealthMedicationRow[] {
  return meds.filter(m => (!m.course_status || m.course_status === "active")
    && (!m.started_on || m.started_on <= date) && (!m.ended_on || m.ended_on >= date));
}

export function medicationProblem(meds: HealthMedicationRow[], today: string): string | null {
  for (const m of meds) {
    if (!m.name.trim()) return "Name each medicine or remove the empty row.";
    if (m.quantity != null && (!Number.isInteger(m.quantity) || m.quantity < 1 || m.quantity > 10000)) return "Enter a valid medicine quantity.";
    if ((m.started_on && m.started_on > today) || (m.ended_on && m.ended_on > today)
      || (m.started_on && m.ended_on && m.ended_on < m.started_on)) return "Check the medicine dates.";
    if ((m.course_status === "completed" || m.course_status === "stopped") && !m.ended_on) return "Choose when the medicine ended.";
  }
  return null;
}

export function matchesEpisode(record: HealthRecordRow, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  return [record.name, record.recovery_note, record.started_on, record.ended_on,
    ...timeline(record).flatMap(u => [u.name,u.notes,u.doctor,u.hospital_location,u.diagnosis,u.update_on,
      ...(u.health_medications??[]).map(m=>m.name), ...(u.health_symptoms??[]).map(s=>s.name)])]
    .some(value=>value?.toLocaleLowerCase().includes(q));
}
