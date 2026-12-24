import type { ScheduleRow } from "@mypro/shared";

/** Presentation only: the server still owns the run times and statuses. */
function nextTime(row: ScheduleRow): number {
  const time = row.next_run_at ? Date.parse(row.next_run_at) : NaN;
  return row.enabled && Number.isFinite(time) ? time : Infinity;
}

export function groupSchedules(rows: readonly ScheduleRow[]) {
  const upcoming: ScheduleRow[] = [];
  const done: ScheduleRow[] = [];
  const other: ScheduleRow[] = [];
  for (const row of rows) {
    if (Number.isFinite(nextTime(row))) upcoming.push(row);
    else if (row.recurrence === "once" && !row.next_run_at && row.last_run?.status === "success")
      done.push(row);
    else other.push(row);
  }
  upcoming.sort((a, b) => nextTime(a) - nextTime(b));
  const latestFirst = (a: ScheduleRow, b: ScheduleRow) =>
    (Date.parse(b.last_run_at ?? "") || 0) - (Date.parse(a.last_run_at ?? "") || 0);
  done.sort(latestFirst);
  other.sort(latestFirst);
  return { upcoming, done, other, next: upcoming[0]?.next_run_at ?? null };
}

/** No negative countdowns, and never imply an overdue task has run. */
export function countdown(iso: string | null, now: number): string {
  const target = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(target)) return "Time pending";
  const remaining = target - now;
  if (remaining <= 0) return "Due now";
  if (remaining < 60_000) return "In <1 min";
  const minutes = Math.floor(remaining / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days) return `In ${days}d${hours ? ` ${hours}h` : ""}`;
  if (hours) return `In ${hours}h${mins ? ` ${mins}m` : ""}`;
  return `In ${mins}m`;
}
