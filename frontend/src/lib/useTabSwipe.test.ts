// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { dragOffset, swipeBlocked } from "./useTabSwipe";

/**
 * The tab swipe's arbitration: anything that swipes or types on its own keeps
 * its gesture. (Real swipes and scroll hand-off are checked in a browser.)
 */
describe("swipeBlocked", () => {
  const page = () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <section id="plain"><p id="text">Hello</p></section>
      <div data-no-tab-swipe="true"><div id="deck-cell"></div></div>
      <input id="field" />
      <textarea id="notes"></textarea>
      <div role="dialog"><button id="in-dialog"></button></div>`;
    document.body.append(root);
    return root;
  };

  it("claims plain page content", () => {
    const root = page();
    expect(swipeBlocked(root.querySelector("#text"), root)).toBe(false);
  });

  it("leaves marked zones, text fields and dialogs alone", () => {
    const root = page();
    for (const id of ["deck-cell", "field", "notes", "in-dialog"]) {
      expect(swipeBlocked(root.querySelector(`#${id}`), root)).toBe(true);
    }
    expect(swipeBlocked(null, root)).toBe(true);
  });
});

describe("dragOffset", () => {
  it("follows the finger, reluctantly past the commit distance, barely at an end", () => {
    expect(dragOffset(-50, true)).toBeCloseTo(-27.5);
    expect(dragOffset(-200, true)).toBeCloseTo(-(90 * 0.55 + 110 * 0.3));
    expect(Math.abs(dragOffset(100, false))).toBeLessThan(20);
  });
});
