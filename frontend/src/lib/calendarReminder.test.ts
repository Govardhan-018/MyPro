import { describe, expect, it } from "vitest";
import {
  choiceError,
  choiceMoment,
  eventAnchor,
  offsetFromInput,
  reminderWords,
} from "./calendarReminder";
import { eventBody, rowToEvent, remindAt } from "./useCalendar";
describe("custom calendar reminder", () => {
  const anchor = new Date("2026-12-29T12:45:00Z"); // 18:15 IST
  const now = Date.parse("2026-12-29T09:00:00Z");
  it("accepts minutes, hours, days and weeks without rounding", () => {
    expect(offsetFromInput("7", "minutes")).toBe(7);
    expect(offsetFromInput("2", "hours")).toBe(120);
    expect(offsetFromInput("3", "days")).toBe(4320);
    expect(offsetFromInput("6", "weeks")).toBe(60480);
    expect(reminderWords({ mode: "offset", minutes: 120 })).toBe("2 hours before");
  });
  it.each(["0", "-1", "1.2", "1e2", "", "Infinity"])("rejects amount %s", (value) =>
    expect(offsetFromInput(value, "hours")).toBeNull(),
  );
  it("moves a relative reminder with the event time but holds an exact time fixed", () => {
    const offset = { mode: "offset", minutes: 60 } as const;
    const exact = { mode: "exact", at: "2026-12-29T11:45:00Z" } as const;
    const later = new Date(anchor.getTime() + 3600_000);
    expect(choiceMoment(offset, anchor)?.toISOString()).toBe("2026-12-29T11:45:00.000Z");
    expect(choiceMoment(offset, later)?.toISOString()).toBe("2026-12-29T12:45:00.000Z");
    expect(choiceMoment(exact, later)?.toISOString()).toBe("2026-12-29T11:45:00.000Z");
    expect(choiceError(exact, new Date("2026-12-29T11:00Z"), now)).toMatch(/after/);
    expect(choiceError({ mode: "offset", minutes: 240 }, anchor, now)).toMatch(/passed/);
    expect(choiceError({ mode: "offset", minutes: 0 }, anchor, now)).toBeNull();
  });
  it("writes minute offsets and ISO exact timestamps separately and reads them back", () => {
    const common = {
      title: "Calendar test",
      date: "2027-01-02",
      startTime: "15:00",
      allDay: false,
    };
    const body = eventBody({
      ...common,
      reminderChoice: { mode: "offset", minutes: 120 },
      recurrence: "weekly",
    });
    expect(body).toMatchObject({
      reminder_offset_minutes: 120,
      reminder_at: null,
      recurrence: "weekly",
    });
    expect(body).not.toHaveProperty("reminders");
    const exact = new Date("2027-01-02T12:00:00").toISOString();
    const edit = eventBody({
      ...common,
      reminderChoice: { mode: "exact", at: exact },
      recurrence: "once",
    });
    expect(edit).toMatchObject({ reminder_at: exact, reminder_offset_minutes: null });
    const loaded = rowToEvent({ id: "1", ...edit });
    expect(loaded.reminderChoice).toEqual({ mode: "exact", at: exact });
    expect(remindAt(loaded)?.toISOString()).toBe(exact);
    expect(() =>
      eventBody({ ...common, reminderChoice: { mode: "exact", at: exact }, recurrence: "daily" }),
    ).toThrow(/relative/);
  });
  it("uses morning anchor without collapsing sub-day explicit offsets", () => {
    const at = eventAnchor("2027-01-02", "", true)!;
    expect(at.getHours()).toBe(9);
    expect(choiceMoment({ mode: "offset", minutes: 30 }, at)?.getMinutes()).toBe(30);
  });
});
