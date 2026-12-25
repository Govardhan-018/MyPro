import { useRef, type CSSProperties, type MouseEvent, type PointerEvent, type RefObject } from "react";
import { edgeBlocked, shouldCommit, swipeAxis } from "./useTabSwipe";

export const sheetTabOffset = (dx: number, index: number, count: number, width: number) => {
  const limited = Math.max(-width, Math.min(width, dx));
  return (index === 0 && dx > 0) || (index === count - 1 && dx < 0)
    ? limited * 0.24 : limited;
};

export function sheetSwipeBlocked(target: EventTarget | null, viewport: HTMLElement) {
  if (!(target instanceof Element)) return true;
  for (let el: Element | null = target; el && el !== viewport; el = el.parentElement) {
    if (el.matches("input, textarea, select, [contenteditable], [role=slider], iframe, [data-no-sheet-swipe]")) return true;
    if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

/** Only the sheet viewport owns this gesture. Vertical pans stay native;
 * the outer dialog's grip and OS edge-back gesture are not captured. */
export function useSheetTabs(root: RefObject<HTMLElement | null>, index: number, count: number, onChange: (index: number) => void, enabled = true) {
  const gesture = useRef<{ id: number; x: number; y: number; width: number; dx: number; last: number; velocity: number; claimed: boolean; origin: number } | null>(null);
  const suppress = useRef(0);
  const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const reset = () => {
    root.current?.removeAttribute("data-sheet-dragging");
    root.current?.style.removeProperty("--sheet-drag");
  };
  const finish = (event: PointerEvent<HTMLElement>, cancel: boolean) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    gesture.current = null;
    if (!g.claimed) return;
    suppress.current = performance.now() + 450;
    const next = index + (g.dx < 0 ? 1 : -1);
    const commit = !cancel && enabled && next >= 0 && next < count &&
      shouldCommit(g.dx, g.velocity, g.width, event.timeStamp - g.last);
    if (!commit) root.current?.setAttribute("data-sheet-rebound", "");
    reset();
    if (commit) onChange(next);
  };
  return {
    style: { "--sheet-index": index } as CSSProperties,
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        suppress.current = 0;
        root.current?.removeAttribute("data-sheet-rebound");
        if (!enabled || !e.isPrimary || e.button !== 0 || (e.pointerType === "touch" && edgeBlocked(e.clientX, window.innerWidth)) || sheetSwipeBlocked(e.target, e.currentTarget)) return;
        const width = e.currentTarget.clientWidth;
        if (!width) return;
        gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, width, dx: 0, last: e.timeStamp, velocity: 0, claimed: false, origin: 0 };
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const g = gesture.current;
        if (!g || g.id !== e.pointerId) return;
        const dx = e.clientX - g.x, dy = e.clientY - g.y;
        if (!g.claimed) {
          const axis = swipeAxis(dx, dy);
          if (axis === "y") { gesture.current = null; return; }
          if (axis !== "x") return;
          if (window.getSelection()?.toString()) { gesture.current = null; return; }
          g.claimed = true;
          const track = root.current?.querySelector<HTMLElement>(".sheet-tab-track");
          // A second gesture can take over a settling transform without a jump.
          if (track && typeof DOMMatrixReadOnly !== "undefined") {
            const matrix = getComputedStyle(track).transform;
            if (matrix !== "none") g.origin = new DOMMatrixReadOnly(matrix).m41 + index * g.width;
          }
          root.current?.setAttribute("data-sheet-dragging", "");
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
        }
        g.velocity = (dx - g.dx) / Math.max(1, e.timeStamp - g.last);
        g.dx = dx; g.last = e.timeStamp;
        if (!reduced()) root.current?.style.setProperty("--sheet-drag", `${(sheetTabOffset(dx, index, count, g.width) + g.origin) / g.width * 100}%`);
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => finish(e, false),
      onPointerCancel: (e: PointerEvent<HTMLElement>) => finish(e, true),
      onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
        // Touch browsers give the original child implicit capture. When the
        // viewport claims the axis, that child's lostcapture bubbles here;
        // it is not a cancellation of the viewport's new capture.
        if (e.target === e.currentTarget) finish(e, true);
      },
      onTransitionEnd: (e: React.TransitionEvent<HTMLElement>) => {
        if (e.propertyName === "transform" && (e.target as Element).classList.contains("sheet-tab-track"))
          root.current?.removeAttribute("data-sheet-rebound");
      },
      onClickCapture: (e: MouseEvent<HTMLElement>) => {
        if (performance.now() < suppress.current) { e.preventDefault(); e.stopPropagation(); suppress.current = 0; }
      },
      "data-no-tab-swipe": true as const,
    },
  };
}
