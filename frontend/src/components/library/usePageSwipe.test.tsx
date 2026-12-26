// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePageSwipe } from "./usePageSwipe";

describe("Page swipe", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const turn = vi.fn();
  const tap = vi.fn();
  const foldAnimate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null as (() => void) | null }));
  const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null as (() => void) | null }));
  let frames: Map<number, FrameRequestCallback>;
  let frameId = 0;
  const paint = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  };
  const finish = () => animate.mock.results.at(-1)?.value.onfinish?.();
  function Probe({ enabled = true, reduced = false, startingPage = 2, step = 1, total = 3, duration = 220, folio = false }) {
    const [page, setPage] = useState(startingPage);
    const swipe = usePageSwipe(enabled, reduced, page, total, (direction) => {
      turn(direction);
      setPage((current) => Math.max(1, Math.min(total, current + direction * step)));
    }, { step, duration, folio });
    return <div className="canvas" onClick={() => { if (!swipe.consumeClick()) tap(); }}>
      <div ref={swipe.ref} {...swipe.handlers} data-page={page}><p>Reading text</p><input type="range" /></div>
      <div ref={swipe.stageRef} className="stage"><div ref={swipe.stripRef} className="strip">
        <div data-swipe-preview="previous"><div className="reader-page-wrapper" /></div>
        <div data-swipe-preview="next"><div className="reader-page-wrapper" /></div>
      </div></div>
    </div>;
  }
  const wrapper = () => host.querySelector<HTMLDivElement>("[data-page]")!;
  const stage = () => host.querySelector<HTMLDivElement>(".stage")!;
  const strip = () => host.querySelector<HTMLDivElement>(".strip")!;
  const pointer = (type: string, x: number, y: number, target = wrapper().querySelector("p")!, time?: number) => {
    const event = new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true,
      pointerId: 1, clientX: x, clientY: y,
    });
    if (time !== undefined) Object.defineProperty(event, "timeStamp", { value: time });
    target.dispatchEvent(event);
  };
  const render = async (options: { enabled?: boolean; reduced?: boolean; startingPage?: number; step?: number; total?: number; duration?: number; folio?: boolean } = {}) => {
    await act(async () => root.render(<Probe {...options} />));
    Object.defineProperty(wrapper(), "clientWidth", { value: 360 });
    strip().animate = animate as unknown as HTMLElement["animate"];
    stage().querySelectorAll<HTMLElement>(".reader-page-wrapper").forEach(sheet => { sheet.animate = foldAnimate as unknown as HTMLElement["animate"]; });
    wrapper().setPointerCapture = vi.fn();
    wrapper().hasPointerCapture = vi.fn(() => true);
    wrapper().releasePointerCapture = vi.fn();
  };
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    frames = new Map();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    turn.mockReset(); tap.mockReset(); animate.mockClear(); foldAnimate.mockClear();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  it("continues after implicit capture is transferred from text to wrapper, and commits once", async () => {
    await render();
    await act(async () => {
      pointer("pointerdown", 100, 200);
      pointer("pointermove", 150, 200);
      pointer("lostpointercapture", 150, 200);
      pointer("pointermove", 240, 200);
      expect(frames.size).toBe(1);
      paint();
      expect(strip().style.transform).toContain("140px");
      expect(wrapper().style.transform).toBe("");
      expect(stage().hasAttribute("data-swiping")).toBe(true);
      pointer("pointerup", 240, 200);
      pointer("pointerup", 240, 200);
      expect(turn).not.toHaveBeenCalled();
      expect(wrapper().hasAttribute("data-swiping")).toBe(true);
      finish();
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(-1);
    expect(wrapper().dataset.page).toBe("1");
    expect(animate).toHaveBeenCalledWith(
      [{ transform: "translate3d(140px, 0, 0)" }, { transform: "translate3d(360px, 0, 0)" }],
      expect.any(Object),
    );
  });
  it("advances on a left swipe and brings the next sheet in from the right", async () => {
    await render();
    await act(async () => {
      pointer("pointerdown", 250, 200);
      pointer("pointermove", 110, 200);
      paint();
      expect(strip().style.transform).toContain("-140px");
      pointer("pointerup", 110, 200);
      expect(turn).not.toHaveBeenCalled();
      finish();
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(1);
    expect(wrapper().dataset.page).toBe("3");
    expect(animate).toHaveBeenCalledWith(
      [{ transform: "translate3d(-140px, 0, 0)" }, { transform: "translate3d(-360px, 0, 0)" }],
      expect.any(Object),
    );
  });
  it("resists rightward dragging at the first page", async () => {
    await render({ startingPage: 1 });
    await act(async () => {
      pointer("pointerdown", 100, 200);
      pointer("pointermove", 250, 200);
      paint();
      expect(strip().style.transform).toContain("24px");
      pointer("pointerup", 250, 200);
      finish();
    });
    expect(turn).not.toHaveBeenCalled();
  });
  it("returns a short drag without switching the current sheet", async () => {
    await render();
    await act(async () => {
      pointer("pointerdown", 100, 200);
      pointer("pointermove", 130, 200);
      paint();
      pointer("pointerup", 130, 200);
      expect(wrapper().hasAttribute("data-swiping")).toBe(true);
      finish();
    });
    expect(turn).not.toHaveBeenCalled();
    expect(strip().style.transform).toBe("");
    expect(wrapper().hasAttribute("data-swiping")).toBe(false);
    expect(stage().hasAttribute("data-swiping")).toBe(false);
    expect(stage().hasAttribute("data-prepared")).toBe(false);
  });
  it("prepares the viewport at pointerdown, preserves a long page's scroll and never moves the reading column", async () => {
    await render();
    const canvas = wrapper().parentElement!;
    Object.defineProperty(canvas, "clientWidth", { value: 390 });
    canvas.style.padding = "18px 12px 132px";
    canvas.scrollTop = 1430;
    await act(async () => {
      pointer("pointerdown", 250, 200);
      expect(stage().hasAttribute("data-prepared")).toBe(true);
      expect(stage().style.getPropertyValue("--reader-swipe-scroll")).toBe("1430px");
      expect(stage().style.getPropertyValue("--reader-swipe-padding")).toBe("18px 12px 132px");
      expect(stage().hasAttribute("data-swiping")).toBe(false);
      pointer("pointermove", 100, 200);
      paint();
      expect(strip().style.transform).toContain("-150px");
      expect(wrapper().style.transform).toBe("");
      expect(canvas.scrollTop).toBe(1430);
      pointer("pointerup", 100, 200);
      finish();
    });
    expect(animate).toHaveBeenCalledWith(
      [{ transform: "translate3d(-150px, 0, 0)" }, { transform: "translate3d(-390px, 0, 0)" }],
      expect.any(Object),
    );
    expect(turn).toHaveBeenCalledExactlyOnceWith(1);
  });
  it("does not lose a horizontal swipe when the browser delivers a late move", async () => {
    await render({ reduced: true });
    const text = wrapper().querySelector("p")!;
    await act(async () => {
      pointer("pointerdown", 250, 200, text, 100);
      pointer("pointermove", 100, 200, text, 600);
      pointer("pointerup", 100, 200, text, 610);
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(1);
  });
  it("allows native long-press menus without turning a page", async () => {
    await render();
    await act(async () => {
      const text = wrapper().querySelector("p")!;
      pointer("pointerdown", 100, 200);
      text.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      pointer("pointermove", 250, 200);
      pointer("pointerup", 250, 200);
    });
    expect(turn).not.toHaveBeenCalled();
  });
  it("ignores vertical gestures, edge starts and slider interactions", async () => {
    await render();
    await act(async () => {
      pointer("pointerdown", 100, 200);
      pointer("pointermove", 102, 240);
      pointer("pointermove", 260, 245);
      pointer("pointerup", 260, 245);
      pointer("pointerdown", 10, 200);
      pointer("pointermove", 220, 200);
      pointer("pointerup", 220, 200);
      pointer("pointerdown", 100, 200, wrapper().querySelector("input")!);
      pointer("pointermove", 260, 200);
      pointer("pointerup", 260, 200);
    });
    expect(turn).not.toHaveBeenCalled();
  });
  it("matches Folio's original tactile easing and folds the incoming paper until the page commits", async () => {
    await render({ duration: 350, folio: true });
    Object.defineProperty(wrapper().parentElement!, "clientWidth", { value: 390 });
    const incoming = stage().querySelector<HTMLElement>('[data-swipe-preview="next"] .reader-page-wrapper')!;
    await act(async () => {
      pointer("pointerdown", 300, 200, undefined, 100);
      pointer("pointermove", 150, 200, undefined, 220);
      paint();
      expect(incoming.style.transform).toContain("rotateY(-8deg)");
      // The final finger position changes before the next animation frame.
      pointer("pointerup", 120, 200, undefined, 240);
      expect(animate).toHaveBeenCalledWith(
        [{ transform: "translate3d(-180px, 0, 0)" }, { transform: "translate3d(-390px, 0, 0)" }],
        expect.objectContaining({ duration: expect.any(Number), easing: "cubic-bezier(.2,.8,.2,1)" }),
      );
      expect(foldAnimate).toHaveBeenCalledWith(
        [{ transform: expect.stringContaining("rotateY(-") }, { transform: "perspective(1000px) rotateY(0deg)" }],
        expect.objectContaining({ fill: "forwards" }),
      );
      expect(turn).not.toHaveBeenCalled();
      finish();
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(1);
    expect(incoming.style.transform).toBe("");
    expect(stage().hasAttribute("data-swiping")).toBe(false);
  });
  it("uses the proper spread step and blocks the last spread", async () => {
    await render({ step: 2, total: 5, startingPage: 2 });
    await act(async () => {
      pointer("pointerdown", 250, 200);
      pointer("pointermove", 100, 200);
      pointer("pointerup", 100, 200);
      finish();
    });
    expect(wrapper().dataset.page).toBe("4");
    await act(async () => {
      pointer("pointerdown", 250, 200);
      pointer("pointermove", 100, 200);
      paint();
      expect(strip().style.transform).toContain("-24px");
      pointer("pointerup", 100, 200);
      finish();
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(1);
  });
  it("ignores the synthetic click after a swipe but accepts a subsequent real tap", async () => {
    await render();
    await act(async () => {
      pointer("pointerdown", 250, 200);
      pointer("pointermove", 100, 200);
      pointer("pointerup", 100, 200);
      wrapper().click();
      expect(tap).not.toHaveBeenCalled();
      finish();
    });
    await act(async () => {
      pointer("pointerdown", 150, 200);
      pointer("pointerup", 150, 200);
      wrapper().click();
    });
    expect(tap).toHaveBeenCalledTimes(1);
  });
  it("does not animate under reduced motion or go past a boundary", async () => {
    await render({ reduced: true, startingPage: 3 });
    await act(async () => {
      pointer("pointerdown", 250, 200);
      pointer("pointermove", 100, 200);
      expect(strip().style.transform).toBe("");
      pointer("pointerup", 100, 200);
    });
    expect(turn).not.toHaveBeenCalled();
    await act(async () => {
      pointer("pointerdown", 100, 200);
      pointer("pointermove", 250, 200);
      pointer("pointerup", 250, 200);
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(-1);
    expect(animate).not.toHaveBeenCalled();
  });
});
