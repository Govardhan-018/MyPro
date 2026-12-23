// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePageSwipe } from "./usePageSwipe";

describe("Page swipe", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const turn = vi.fn();
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  function Probe({ enabled = true, reduced = false, startingPage = 2 }) {
    const [page, setPage] = useState(startingPage);
    const swipe = usePageSwipe(enabled, reduced, page, 3, (direction) => {
      turn(direction);
      setPage((current) => current + direction);
    });
    return <div ref={swipe.ref} {...swipe.handlers} data-page={page}><p>Reading text</p><input type="range" /></div>;
  }
  const wrapper = () => host.firstElementChild as HTMLDivElement;
  const pointer = (type: string, x: number, y: number, target = wrapper().querySelector("p")!) =>
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true,
      pointerId: 1, clientX: x, clientY: y,
    }));
  const render = async (options: { enabled?: boolean; reduced?: boolean; startingPage?: number } = {}) => {
    await act(async () => root.render(<Probe {...options} />));
    Object.defineProperty(wrapper(), "clientWidth", { value: 360 });
    wrapper().animate = animate as unknown as HTMLElement["animate"];
    wrapper().setPointerCapture = vi.fn();
    wrapper().hasPointerCapture = vi.fn(() => true);
    wrapper().releasePointerCapture = vi.fn();
  };
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    turn.mockReset(); animate.mockClear();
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
      expect(wrapper().style.transform).toContain("140px");
      pointer("pointerup", 240, 200);
      pointer("pointerup", 240, 200);
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(1);
    expect(wrapper().dataset.page).toBe("3");
    expect(animate).toHaveBeenCalled();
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
  it("does not animate under reduced motion or go past a boundary", async () => {
    await render({ reduced: true, startingPage: 3 });
    await act(async () => {
      pointer("pointerdown", 100, 200);
      pointer("pointermove", 250, 200);
      expect(wrapper().style.transform).toBe("");
      pointer("pointerup", 250, 200);
    });
    expect(turn).not.toHaveBeenCalled();
    await act(async () => {
      pointer("pointerdown", 250, 200);
      pointer("pointermove", 100, 200);
      pointer("pointerup", 100, 200);
    });
    expect(turn).toHaveBeenCalledExactlyOnceWith(-1);
    expect(animate).not.toHaveBeenCalled();
  });
});
