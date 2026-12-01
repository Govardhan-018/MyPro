import { describe, expect, it } from "vitest";
import { summarizeHabit, type HabitCadence } from "@mypro/shared";
import { habitTier, onDailyList } from "./habitList";

const every3: HabitCadence = { frequency_type: "every_n_days", interval_days: 3 };
const thrice: HabitCadence = { frequency_type: "times_per_week", interval_days: 1, weekly_target: 3 };
const daily: HabitCadence = { frequency_type: "daily", interval_days: 1 };
// 2026-12-02 is a Wednesday.
const TODAY = "2026-12-02";

describe("onDailyList", () => {
  it("hides a habit whose target is met and that was not ticked today — unless shown every day", () => {
    const s = summarizeHabit(every3, ["2026-12-01"], TODAY); // window satisfied yesterday
    expect(s.targetMet).toBe(true);
    expect(onDailyList({ show_every_day: false }, s)).toBe(false);
    expect(onDailyList({ show_every_day: true }, s)).toBe(true);
  });

  it("a weekly habit steps off once the week's target is met, unless shown every day", () => {
    const short = summarizeHabit(thrice, ["2026-11-30", "2026-12-01"], "2026-12-03");
    expect(onDailyList({ show_every_day: false }, short)).toBe(true); // 2/3: still owed
    const met = summarizeHabit(thrice, ["2026-11-30", "2026-12-01", "2026-12-02"], "2026-12-03");
    expect(met.targetMet).toBe(true);
    expect(onDailyList({ show_every_day: false }, met)).toBe(false);
    expect(onDailyList({ show_every_day: true }, met)).toBe(true);
  });

  it("never hides a habit on a day it was ticked, nor one still owed", () => {
    expect(onDailyList({ show_every_day: false }, summarizeHabit(daily, [TODAY], TODAY))).toBe(true);
    expect(onDailyList({ show_every_day: false }, summarizeHabit(daily, [], TODAY))).toBe(true);
  });
});

describe("habitTier", () => {
  it("orders owed → done today but week open → on target", () => {
    expect(habitTier(summarizeHabit(daily, [], TODAY))).toBe(0);
    expect(habitTier(summarizeHabit(thrice, [TODAY], TODAY))).toBe(1);
    expect(habitTier(summarizeHabit(daily, [TODAY], TODAY))).toBe(2);
  });
});
