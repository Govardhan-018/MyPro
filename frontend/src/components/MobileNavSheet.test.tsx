// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileNavSheet } from "./MobileNavSheet";
import { SWIPE_TABS, swipeTarget, tabAt, windowStartForView } from "../lib/navigationRing";
import { useTabSwipe } from "../lib/useTabSwipe";

const names = ["Today", "Calendar", "Library", "Habits", "Knowledge", "Health", "Ledger", "Schedules"];
const items = [...SWIPE_TABS, "assistant"].map((id) => ({ id, label: id, icon: () => <svg /> }));

function Probe({ initial = "today" }: { initial?: string }) {
  const [view, setView] = useState(initial);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useTabSwipe({
    rootRef, stageRef, enabled: () => swipeTarget(view, 1) !== null,
    onCommit: (dir) => { const next = swipeTarget(view, dir); if (next) setView(next); },
  });
  return <>
    <main ref={rootRef}><div ref={stageRef} data-view={view}><p>Page</p><input type="range" /><div data-no-tab-swipe>Swipe card</div></div></main>
    <MobileNavSheet items={items} view={view} onNavigate={setView} colorMode={true}
      onToggleColor={() => {}} unreadCount={0} onOpenNotifications={() => {}} onSignOut={() => {}} />
  </>;
}

describe("circular navigation window", () => {
  it("moves exactly one slot at an edge through repeated forward and reverse wraps", () => {
    for (const dir of [1, -1] as const) {
      let start = 0, view = "today";
      for (let i = 0; i < SWIPE_TABS.length * 3; i++) {
        view = swipeTarget(view, dir)!;
        const next = windowStartForView(start, view);
        expect([0, dir]).toContain(next - start);
        expect(Array.from({ length: 4 }, (_, j) => tabAt(next + j))).toContain(view);
        start = next;
      }
      expect(view).toBe("today");
    }
    expect(swipeTarget("today", -1)).toBe("schedules");
    expect(swipeTarget("schedules", 1)).toBe("today");
    expect(swipeTarget("assistant", 1)).toBeNull();
  });
});

describe("mobile bar and real swipe hook", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let time = 0;
  const view = () => host.querySelector<HTMLElement>("[data-view]")!.dataset.view;
  const stage = () => host.querySelector<HTMLElement>("[data-view]")!;
  const tabs = () => Array.from(host.querySelectorAll<HTMLElement>(".mobile-ring-tab:not([inert])"));
  const labels = () => tabs().map((el) => el.textContent);
  const ai = () => host.querySelector(".assistant-tab");
  const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); };
  const render = async (initial = "today") => {
    await act(async () => root.render(<Probe initial={initial} />));
    Object.defineProperty(host.querySelector("main"), "clientWidth", { value: 360 });
  };
  const touch = (type: string, x: number, y: number, dt: number, target: Element = stage().querySelector("p")!) => {
    time += dt;
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { timeStamp: { value: time },
      touches: { value: type === "touchend" || type === "touchcancel" ? [] : [{ clientX: x, clientY: y, identifier: 1 }] } });
    target.dispatchEvent(event);
  };
  const swipe = async (dir: 1 | -1) => {
    const start = dir === 1 ? 250 : 100, end = start - dir * 140;
    await act(async () => {
      touch("touchstart", start, 100, 100);
      touch("touchmove", end, 101, 250);
      expect(stage().style.transform).toContain(`${-dir * 140}px`);
      touch("touchend", end, 101, 10);
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    host = document.createElement("div"); document.body.append(host);
    root = createRoot(host); time = 0;
  });
  afterEach(async () => {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  });

  it("swipes both directions through every page and wraps, preserving the fixed AI", async () => {
    await render();
    expect(labels()).toEqual(names.slice(0, 4));
    const assistant = ai();
    for (const expected of [...SWIPE_TABS.slice(1), "today"]) {
      await swipe(1);
      expect(view()).toBe(expected);
      expect(tabs().filter((el) => el.getAttribute("aria-current") === "page")).toHaveLength(1);
      expect(ai()).toBe(assistant);
    }
    for (const expected of [...SWIPE_TABS.slice(1).reverse(), "today"]) {
      await swipe(-1);
      expect(view()).toBe(expected);
      expect(ai()).toBe(assistant);
    }
  });

  it("right from Today slides Schedules in on the left; tap a visible tab without shifting", async () => {
    await render();
    const initial = tabs();
    await swipe(-1);
    expect(labels()).toEqual(["Schedules", "Today", "Calendar", "Library"]);
    expect(tabs()[1]).toBe(initial[0]);
    const visible = tabs();
    await click(visible[2]);
    expect(view()).toBe("calendar");
    expect(tabs()).toEqual(visible);
  });

  it("Go to tiles update the window and close the drawer; assistant preserves the window", async () => {
    await render();
    await click(host.querySelector(".mobile-nav-grabber")!);
    expect(host.querySelector(".bottom-nav.expanded")).not.toBeNull();
    await click(host.querySelector('[data-nav-id="knowledge"]')!);
    expect(view()).toBe("knowledge");
    expect(labels()).toEqual(["Calendar", "Library", "Habits", "Knowledge"]);
    expect(host.querySelector(".bottom-nav.expanded")).toBeNull();
    await click(ai()!);
    expect(view()).toBe("assistant");
    expect(labels()).toEqual(["Calendar", "Library", "Habits", "Knowledge"]);
  });

  it("vertical scroll locks out swipes, short pulls snap back, and cancelled gestures never navigate", async () => {
    await render();
    const scroll = host.querySelector("main")!;
    await act(async () => {
      touch("touchstart", 180, 100, 100);
      touch("touchmove", 175, 145, 30);
      scroll.scrollTop = 85;
      touch("touchmove", 30, 150, 30);
      touch("touchend", 30, 150, 10);
    });
    expect(view()).toBe("today");
    expect(scroll.scrollTop).toBe(85);
    expect(stage().style.transform).toBe("");
    await act(async () => {
      touch("touchstart", 180, 100, 100);
      touch("touchmove", 140, 100, 200);
      touch("touchend", 140, 100, 20);
    });
    expect(view()).toBe("today");
    expect(stage().style.transform).toBe("");
    await act(async () => {
      touch("touchstart", 250, 100, 100);
      touch("touchmove", 90, 100, 200);
      touch("touchcancel", 90, 100, 10);
    });
    expect(view()).toBe("today");
  });

  it("does not claim controls, edge swipes or the expanded drawer", async () => {
    await render();
    for (const target of [stage().querySelector("input")!, stage().querySelector("[data-no-tab-swipe]")!, stage().querySelector("p")!]) {
      await act(async () => {
        const x = target.tagName === "P" ? 10 : 100;
        touch("touchstart", x, 100, 100, target);
        touch("touchmove", x + 160, 100, 100, target);
        touch("touchend", x + 160, 100, 10, target);
      });
      expect(view()).toBe("today");
    }
    await click(host.querySelector(".mobile-nav-grabber")!);
    await act(async () => {
      touch("touchstart", 250, 100, 100);
      touch("touchmove", 90, 100, 100);
      touch("touchend", 90, 100, 10);
    });
    expect(view()).toBe("today");
  });

  it("supports a fast flick with reduced motion without moving the stage", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    await render();
    await act(async () => {
      touch("touchstart", 200, 100, 100);
      touch("touchmove", 150, 100, 30);
      expect(stage().style.transform).toBe("");
      touch("touchend", 150, 100, 10);
    });
    expect(view()).toBe("calendar");
  });

  it("opens a deep-linked ordinary route with that route visible in the window", async () => {
    await render("health");
    expect(view()).toBe("health");
    expect(labels()).toContain("Health");
    expect(tabs().filter((el) => el.getAttribute("aria-current") === "page")[0].textContent).toBe("Health");
  });
});
