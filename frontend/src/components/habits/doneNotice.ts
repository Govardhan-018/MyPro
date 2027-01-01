/**
 * What the Habits page says after a notification's "Done" (Phase 30.2).
 *
 * Pure, so every outcome's wording is pinned by a test. Computed at render
 * time from the live summary, so the streak it quotes is the one *after* the
 * day was logged.
 */
import { dayNumber, weekdayOf, type HabitSummary } from "@mypro/shared";
import type { MarkDoneResult } from "../../lib/useHabits";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface DoneNoticeText {
  title: string;
  detail: string;
  /** Logged (or already was): drawn in the habit's colour, with a tick. */
  positive: boolean;
}

/** "yesterday", "tomorrow", or "Sat 5 Dec". */
function dayName(date: string, today: string): string {
  const gap = dayNumber(date) - dayNumber(today);
  if (gap === -1) return "yesterday";
  if (gap === 1) return "tomorrow";
  const [, m, d] = date.split("-").map(Number);
  return `${DAY[weekdayOf(date)]} ${d} ${MON[m - 1]}`;
}

function progress(summary: HabitSummary | undefined): string | null {
  if (!summary) return null;
  if (summary.week) return `${summary.week.done}/${summary.week.target} this week`;
  if (summary.current >= 2) return `${summary.current}-${summary.unit} streak`;
  return null;
}

export function doneNoticeText(
  kind: MarkDoneResult,
  habitTitle: string | undefined,
  summary: HabitSummary | undefined,
  date: string,
  today: string,
): DoneNoticeText {
  const name = habitTitle?.trim() || "Your habit";
  switch (kind) {
    case "pending":
      return { title: `${name} — saved on this device`, detail: "Waiting for server confirmation; past dates stay locked", positive: false };
    case "done": {
      const extra = progress(summary);
      return {
        title: `${name} — done`,
        detail: extra ? `Logged from your notification · ${extra}` : "Logged from your notification",
        positive: true,
      };
    }
    case "already":
      return { title: `${name} was already done`, detail: "Today’s already logged — nothing changed", positive: true };
    case "stale":
      return {
        title: `That nudge was for ${dayName(date, today)}`,
        detail: "Only today can be logged, so nothing changed",
        positive: false,
      };
    case "missing":
      return {
        title: "That habit isn’t here any more",
        detail: "It may have been archived or deleted",
        positive: false,
      };
    case "failed":
      return {
        title: `Couldn’t log ${name}`,
        detail: "Check your connection, then swipe it done here",
        positive: false,
      };
  }
}
