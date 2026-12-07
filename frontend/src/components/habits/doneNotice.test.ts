import { describe, expect, it } from "vitest";
import type { HabitSummary } from "@mypro/shared";
import { doneNoticeText } from "./doneNotice";

const summary = (patch: Partial<HabitSummary>): HabitSummary =>
  ({ current: 0, unit: "day", week: null, ...patch }) as HabitSummary;
const TODAY = "2026-12-07"; // a Monday

describe("doneNoticeText — the note after a notification's Done", () => {
  it("confirms a logged day, quoting the streak it now stands at", () => {
    expect(doneNoticeText("done", "Morning Walk", summary({ current: 5 }), TODAY, TODAY)).toEqual({
      title: "Morning Walk — done",
      detail: "Logged from your notification · 5-day streak",
      positive: true,
    });
  });

  it("quotes a weekly target's tally rather than a streak", () => {
    const s = summary({ current: 3, unit: "week", week: { done: 2, target: 3 } });
    expect(doneNoticeText("done", "Gym", s, TODAY, TODAY).detail).toBe("Logged from your notification · 2/3 this week");
  });

  it("does not boast about a one-day streak", () => {
    expect(doneNoticeText("done", "Read", summary({ current: 1 }), TODAY, TODAY).detail).toBe(
      "Logged from your notification",
    );
  });

  it("says plainly when the day was already logged", () => {
    const t = doneNoticeText("already", "Read", summary({}), TODAY, TODAY);
    expect(t.title).toBe("Read was already done");
    expect(t.positive).toBe(true);
  });

  it("names the day a stale nudge was for, and that nothing changed", () => {
    expect(doneNoticeText("stale", "Read", undefined, "2026-12-06", TODAY).title).toBe("That nudge was for yesterday");
    expect(doneNoticeText("stale", "Read", undefined, "2026-12-03", TODAY).title).toBe("That nudge was for Thu 3 Dec");
    expect(doneNoticeText("stale", "Read", undefined, "2026-12-03", TODAY).positive).toBe(false);
  });

  it("covers a missing habit and a failed request without blaming the user", () => {
    expect(doneNoticeText("missing", undefined, undefined, TODAY, TODAY).title).toBe("That habit isn’t here any more");
    expect(doneNoticeText("failed", "  ", undefined, TODAY, TODAY).title).toBe("Couldn’t log Your habit");
  });
});
