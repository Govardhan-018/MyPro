// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { dragOffset, edgeBlocked, modalBlocked, shouldCommit, swipeAxis, swipeBlocked } from "./useTabSwipe";

afterEach(() => { document.body.innerHTML = ""; document.body.style.overflow = ""; });

describe("gesture arbitration", () => {
  const page = () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <p id="text">Hello</p>
      <div data-no-tab-swipe><div id="deck-cell"></div></div>
      <div id="scroll" style="overflow-x: auto"><p id="scroll-child">Wide</p></div>
      <input id="field" /><textarea id="notes"></textarea>
      <input type="range" id="range" /><div role="slider" id="slider"></div>
      <div role="dialog"><button id="in-dialog"></button></div>`;
    document.body.append(root);
    Object.defineProperties(root.querySelector("#scroll"), {
      scrollWidth: { value: 500 }, clientWidth: { value: 200 },
    });
    return root;
  };
  it("claims only ordinary page content", () => {
    const root = page();
    expect(swipeBlocked(root.querySelector("#text"), root)).toBe(false);
    for (const id of ["deck-cell", "scroll-child", "field", "notes", "range", "slider", "in-dialog"]) {
      expect(swipeBlocked(root.querySelector(`#${id}`), root)).toBe(true);
    }
    expect(swipeBlocked(null, root)).toBe(true);
  });
  it("leaves both Android edges untouched", () => {
    expect(edgeBlocked(12, 360)).toBe(true);
    expect(edgeBlocked(348, 360)).toBe(true);
    expect(edgeBlocked(100, 360)).toBe(false);
  });
  it("blocks expanded drawer and modal, not a collapsed podcast", () => {
    document.body.innerHTML = '<nav class="bottom-nav expanded"></nav>';
    expect(modalBlocked()).toBe(true);
    document.body.innerHTML = '<div class="modal-backdrop"></div>';
    expect(modalBlocked()).toBe(true);
    document.body.innerHTML = '<div class="modal-backdrop collapsed"><div role="dialog" aria-modal="false"></div></div>';
    expect(modalBlocked()).toBe(false);
  });
  it("claims only a clearly horizontal start", () => {
    expect(swipeAxis(8, 4)).toBeNull();
    expect(swipeAxis(-16, 5)).toBe("x");
    expect(swipeAxis(12, 11)).toBe("y");
  });
});

describe("release", () => {
  it("tracks the finger at full speed, bounded to the viewport", () => {
    expect(dragOffset(-50, 360)).toBe(-50);
    expect(dragOffset(500, 360)).toBe(360);
  });
  it("commits at 30% in both directions or on a recent fast flick", () => {
    for (const dir of [-1, 1]) {
      expect(shouldCommit(dir * 108, 0, 360, 200)).toBe(true);
      expect(shouldCommit(dir * 107, 0, 360, 0)).toBe(false);
      expect(shouldCommit(dir * 45, dir, 360, 30)).toBe(true);
      expect(shouldCommit(dir * 45, dir, 360, 150)).toBe(false);
      expect(shouldCommit(dir * 45, -dir, 360, 30)).toBe(false);
    }
  });
});
