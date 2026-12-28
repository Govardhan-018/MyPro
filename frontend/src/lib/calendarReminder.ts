export type ReminderChoice = { mode: "offset"; minutes: number } | { mode: "exact"; at: string };
export type CalendarRecurrence = "once" | "daily" | "weekly" | "monthly";
export const units = { minutes: 1, hours: 60, days: 1440, weeks: 10080 } as const;
export type ReminderUnit = keyof typeof units;
export const MAX_OFFSET = 2_147_483_647; // PostgreSQL integer storage, not a preset limit.

export function offsetFromInput(value: string, unit: ReminderUnit): number | null {
  if (!/^\d+$/.test(value) || Number(value) <= 0) return null;
  const minutes = Number(value) * units[unit];
  return Number.isSafeInteger(minutes) && minutes <= MAX_OFFSET ? minutes : null;
}

export function eventAnchor(date: string, time: string, allDay: boolean): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (!allDay && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)))
    return null;
  const at = new Date(`${date}T${allDay ? "09:00" : time}:00`);
  return Number.isFinite(at.getTime()) ? at : null;
}

export function choiceMoment(choice: ReminderChoice, anchor: Date | null): Date | null {
  if (!anchor) return null;
  const at =
    choice.mode === "exact"
      ? new Date(choice.at)
      : new Date(anchor.getTime() - choice.minutes * 60_000);
  return Number.isFinite(at.getTime()) ? at : null;
}

export function choiceError(
  choice: ReminderChoice,
  anchor: Date | null,
  now = Date.now(),
): string | null {
  if (!anchor) return "Choose the event date and time first.";
  if (
    choice.mode === "offset" &&
    (!Number.isInteger(choice.minutes) || choice.minutes < 0 || choice.minutes > MAX_OFFSET)
  )
    return "Enter a valid whole number of minutes.";
  const at = choiceMoment(choice, anchor);
  if (!at) return "Choose a valid date and time.";
  if (at.getTime() > anchor.getTime()) return "The reminder cannot be after the event.";
  if (at.getTime() <= now) return "That reminder time has already passed.";
  return null;
}

export function reminderWords(choice: ReminderChoice, allDay = false): string {
  if (choice.mode === "exact") return formatReminderDate(new Date(choice.at));
  if (!choice.minutes) return allDay ? "Morning of (9 AM)" : "At time of event";
  for (const [unit, multiplier] of Object.entries(units).reverse()) {
    if (choice.minutes % multiplier === 0) {
      const n = choice.minutes / multiplier;
      return `${n} ${n === 1 ? unit.slice(0, -1) : unit} before`;
    }
  }
  return `${choice.minutes} minutes before`;
}
export function formatReminderDate(date: Date): string {
  if (!Number.isFinite(date.getTime())) return "Choose date and time";
  const day = date.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const time = date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `${day}, ${time}`;
}
