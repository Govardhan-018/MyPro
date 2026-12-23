// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { pageAtReadingLine, swipeDirection } from "./readerNavigation";

function geometry(scrollTop: number, intervals: [number, number][], scrollHeight = 0) {
  const root = document.createElement("main");
  Object.defineProperties(root, { clientHeight: { value: 800 }, scrollTop: { value: scrollTop }, scrollHeight: { value: scrollHeight } });
  root.getBoundingClientRect = () => ({ top: 60 }) as DOMRect;
  const sheets = intervals.map(([top, bottom], i) => {
    const sheet = document.createElement("article");
    sheet.dataset.sheetPage = String(i + 12);
    sheet.getBoundingClientRect = () => ({ top: top + 60 - scrollTop, bottom: bottom + 60 - scrollTop }) as DOMRect;
    return sheet;
  });
  return pageAtReadingLine(root, sheets);
}

describe("Continuous reading position", () => {
  const longPages: [number, number][] = [[0, 4200], [4220, 9700], [9720, 13500], [13520, 16000]];
  it("finds the page covering the reading line even when sheets dwarf the viewport", () => {
    expect(geometry(0, longPages)).toBe(12);
    expect(geometry(5000, longPages)).toBe(13);
    expect(geometry(11000, longPages)).toBe(14);
    expect(geometry(14400, longPages)).toBe(15);
    expect(geometry(4300, longPages)).toBe(13);
  });
  it("chooses the closer sheet in a gap, and the explicit first sheet at the top", () => {
    expect(geometry(3885, longPages)).toBe(12);
    expect(geometry(3898, longPages)).toBe(13);
    expect(geometry(0, [[0, 100], [120, 1500]])).toBe(12);
    expect(geometry(4000, [[0, 4500], [4520, 4700]], 4800)).toBe(13);
  });
});

describe("Paginated swipe threshold", () => {
  it("turns left to next and right to previous, by distance or speed", () => {
    expect(swipeDirection(120, 0.1, 360)).toBe(-1);
    expect(swipeDirection(-120, -0.1, 360)).toBe(1);
    expect(swipeDirection(45, 0.8, 360)).toBe(-1);
    expect(swipeDirection(-45, -0.8, 360)).toBe(1);
  });
  it("rejects short slow drags, tiny flicks and reversed flicks", () => {
    expect(swipeDirection(45, 0.1, 360)).toBe(0);
    expect(swipeDirection(15, 2, 360)).toBe(0);
    expect(swipeDirection(-45, 0.8, 360)).toBe(0);
  });
});
