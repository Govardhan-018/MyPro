import { describe, expect, it } from "vitest";
import { activeTick, addReadingSeconds, emptyHabit, estimatedFinish, locateOffset, passageOffset, readingStreak, todayReading, type ReadingAnchor } from "./readingHabit";
const d = (day: number) => new Date(2026, 11, day, 12);
describe("reading habit", () => {
  it("uses a 10 minute default and local day boundaries", () => {
    const habit = addReadingSeconds(emptyHabit(), 600, d(24));
    expect(todayReading(habit, d(24))).toEqual({ goal: 10, seconds: 600 });
    expect(todayReading(habit, d(25))).toEqual({ goal: 10, seconds: 0 });
  });
  it("does not count idle, background, blocked UI, or suspended timers", () => {
    expect(activeTick(1000, 100, true, true)).toBe(1);
    for (const args of [[1000, 120000, true, true], [1000, 0, false, true], [1000, 0, true, false], [60000, 0, true, true]] as const)
      expect(activeTick(args[0], args[1], args[2], args[3])).toBe(0);
  });
  it("allows one rest day per week without counting it as reading", () => {
    let habit = emptyHabit();
    for (const day of [21, 22, 24, 25]) habit = addReadingSeconds(habit, 600, d(day));
    expect(readingStreak(habit, d(25))).toBe(4);
    expect(readingStreak(habit, d(26))).toBe(4);
    expect(readingStreak(habit, d(28))).toBe(0);
  });
  it("estimates finish with remaining time today and the chosen goal", () => {
    expect(estimatedFinish(25, 10, 5, d(25)).getDate()).toBe(27);
    expect(estimatedFinish(3, 10, 5, d(25)).getDate()).toBe(25);
  });
  it("recovers a unique passage offset after text shifts without guessing", () => {
    const text = "A public-domain passage. This is a distinctive, exact line to resume. A second sentence.";
    const offset = text.indexOf("distinctive");
    const anchor: ReadingAnchor = { page: 2, paragraph: 1, updatedAt: 1, ...passageOffset(text, offset) };
    expect(locateOffset("New intro. " + text, anchor)).toBe(offset + 11);
    expect(locateOffset(text + text, anchor)).toBeNull();
    expect(locateOffset("Different text", anchor)).toBeNull();
  });
});
