/**
 * Small, pure pieces of the Health page: labels, the edit countdown and the
 * card order. Kept apart from the components so they are tested.
 */
import type { HealthRecordRow, HealthUpdateRow, HealthSeverity, MedicationForm } from "@mypro/shared";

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

/**
 * The edit window, for the badge: "7d left", "5h left", or locked. Mirrors
 * the server (`editable`, `editable_until`), which is what actually decides.
 */
export function editBadge(
  r: Pick<HealthRecordRow, "editable" | "editable_until" | "ended_on">,
  now: number = Date.now(),
): { editable: boolean; label: string } {
  if (!r.ended_on) return { editable: true, label: "Editable while ongoing" };
  if (!r.editable) return { editable: false, label: "Locked" };
  if (!r.editable_until) return { editable: true, label: "Editable" };
  const left = Date.parse(r.editable_until) - now;
  if (left <= 0) return { editable: false, label: "Locked" };
  const hours = Math.ceil(left / 3_600_000);
  return { editable: true, label: hours < 24 ? `Editable · ${hours}h left` : `Editable · ${Math.ceil(hours / 24)}d left` };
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
export function timeline(r: HealthRecordRow): HealthUpdateRow[] {
  return r.updates?.length ? r.updates : [{ ...r, update_on: r.started_on, episode_position: 1 }];
}
export function latestUpdate(r: HealthRecordRow): HealthUpdateRow {
  return timeline(r).at(-1)!;
}
export function continuationProblem(date: string, r: HealthRecordRow, today: string): string | null {
  if (!date || date > today) return "Choose an update date no later than today.";
  if (date < latestUpdate(r).update_on || date < r.started_on || (r.ended_on && date < r.ended_on))
    return "The update cannot precede the previous update or recovery.";
  return null;
}
