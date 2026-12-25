import { describe, expect, it } from "vitest";
import { sheetTabOffset } from "./useSheetTabs";
import { edgeBlocked, shouldCommit, swipeAxis } from "./useTabSwipe";

describe("sheet tab swipe bounds and intent", () => {
  it("tracks the finger, resists the outside edges and never crosses more than one tab", () => {
    expect(sheetTabOffset(-117, 0, 3, 390)).toBe(-117);
    expect(sheetTabOffset(100, 0, 3, 390)).toBe(24);
    expect(sheetTabOffset(-100, 2, 3, 390)).toBe(-24);
    expect(sheetTabOffset(-900, 1, 3, 390)).toBe(-390);
  });
  it("commits at thirty percent or on a recent flick; vertical and system edge gestures yield", () => {
    expect(shouldCommit(-117, 0, 390, 200)).toBe(true);
    expect(shouldCommit(-100, 0, 390, 200)).toBe(false);
    expect(shouldCommit(-45, -.65, 390, 10)).toBe(true);
    expect(shouldCommit(-45, -.65, 390, 150)).toBe(false);
    expect(swipeAxis(4, 20)).toBe("y");
    expect(swipeAxis(20, 2)).toBe("x");
    expect(edgeBlocked(8, 390)).toBe(true);
    expect(edgeBlocked(382, 390)).toBe(true);
  });
});
