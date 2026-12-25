// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readReadingPositions, saveReadingAnchor, locateOffset, passageOffset, type ReadingAnchor } from "./readingHabit";
describe("saved reading positions", () => {
  const text = "A public-domain passage. This is a distinctive, exact line to resume. A second sentence.";
  const offset = text.indexOf("distinctive");
  const anchor: ReadingAnchor = { page: 2, paragraph: 1, updatedAt: 1, ...passageOffset(text, offset) };
  it("recovers a unique passage offset after text shifts without guessing", () => {
    expect(locateOffset("New intro. " + text, anchor)).toBe(offset + 11);
    expect(locateOffset(text + text, anchor)).toBeNull();
    expect(locateOffset("Different text", anchor)).toBeNull();
  });
  it("retains existing saved positions and does not modify legacy goal history", () => {
    localStorage.setItem("mypro.session", JSON.stringify({ user: { id: "reader-test" } }));
    const key = "mypro.reading-habit.reader-test";
    const legacy = { goal: 10, days: { "2026-12-24": { goal: 10, seconds: 600 } }, anchors: { oldBook: anchor } };
    localStorage.setItem(key, JSON.stringify(legacy));
    expect(readReadingPositions().anchors.oldBook).toEqual(anchor);
    saveReadingAnchor("newBook", { ...anchor, page: 3 });
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...legacy, anchors: { oldBook: anchor, newBook: { ...anchor, page: 3 } } });
    localStorage.clear();
  });
});
