/**
 * What the daily list shows, and in what order. Pure, so it is tested.
 */
import type { HabitRow, HabitSummary } from "@mypro/shared";

/** 0: still owed today · 1: done today, weekly target still open · 2: on target. */
export function habitTier(s: HabitSummary): 0 | 1 | 2 {
  if (s.targetMet) return 2;
  return s.doneToday ? 1 : 0;
}

/**
 * Whether a habit has a bar on today's list.
 *
 * "Show every day" keeps it there always. Otherwise it is there while it is
 * still owed, and on any day it was ticked (so today can be revoked) — and it
 * steps off once its target is met, until it is due again.
 */
export function onDailyList(h: Pick<HabitRow, "show_every_day">, s: HabitSummary): boolean {
  return h.show_every_day || !s.targetMet || s.doneToday;
}
