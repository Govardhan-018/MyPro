import { dayNumber, weekdayOf } from "@mypro/shared";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Due today", "Tomorrow", "Next Wed", "Next 12 Dec" — short enough for a pill. */
export function dueLabel(nextDue: string | null, today: string): string | null {
  if (!nextDue) return null;
  const gap = dayNumber(nextDue) - dayNumber(today);
  if (gap <= 0) return "Due today";
  if (gap === 1) return "Tomorrow";
  if (gap < 7) return `Next ${DAY[weekdayOf(nextDue)]}`;
  const [, m, d] = nextDue.split("-").map(Number);
  return `Next ${d} ${MON[m - 1]}`;
}
