/**
 * Swipe sideways between the bottom-bar tabs (Today ↔ Calendar ↔ Library ↔
 * Habits), with the page following the finger.
 *
 * Touch events, not pointer events, on purpose: the page has no
 * `touch-action` restriction (vertical scrolling stays fully native), and a
 * browser that starts scrolling cancels a pointer but keeps delivering
 * touchmove. All listeners are passive — this never blocks a scroll.
 *
 * Arbitration — the whole point. A gesture is only ever claimed when:
 *  - it is clearly sideways: |dx| > 14px and |dx| > |dy| × 1.6 (a vertical
 *    start abandons it for good, so scrolling is never second-guessed);
 *  - it did not start inside anything that swipes or scrolls sideways
 *    itself: an element marked `data-no-tab-swipe` (the calendar's month
 *    deck, the habit strip and bars, notification cards, sheets), a
 *    horizontally scrollable element, a text field, or a dialog;
 *  - no sheet/modal is open (they lock body scroll) and text isn't being
 *    selected;
 *  - `enabled()` says so (a bottom-bar tab, on a phone, not a sub-page).
 */
import { useEffect, useRef } from "react";

const CLAIM_PX = 14;
const AXIS_RATIO = 1.6;
const ABANDON_Y = 10;
/** Release past this (or a flick past FLICK_PX) to change tab. */
const COMMIT_PX = 90;
const FLICK_PX = 40;
const FLICK_SPEED = 0.5; // px per ms

const BLOCKED = '[data-no-tab-swipe], input, textarea, select, [contenteditable="true"], [role="dialog"]';

/** Whether a touch starting at `target` belongs to something else. */
export function swipeBlocked(target: EventTarget | null, root: HTMLElement): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest(BLOCKED)) return true;
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 2) {
      const x = getComputedStyle(el).overflowX;
      if (x === "auto" || x === "scroll") return true;
    }
  }
  return false;
}

/** Rubber-band: free up to the commit distance, then reluctant. */
export function dragOffset(dx: number, canGo: boolean): number {
  if (!canGo) return dx * 0.18;
  const abs = Math.abs(dx);
  return Math.sign(dx) * (abs <= COMMIT_PX ? abs * 0.55 : COMMIT_PX * 0.55 + (abs - COMMIT_PX) * 0.3);
}

export function useTabSwipe({
  rootRef,
  stageRef,
  enabled,
  canGo,
  onCommit,
}: {
  /** Where touches are heard (the scrolling page area). */
  rootRef: React.RefObject<HTMLElement | null>;
  /** What moves with the finger (the page stage). */
  stageRef: React.RefObject<HTMLElement | null>;
  enabled: () => boolean;
  /** Is there a tab that way? -1 = previous (swipe right), 1 = next (swipe left). */
  canGo: (dir: 1 | -1) => boolean;
  /** Change tab; `offset` is where the stage was left, for the exit. */
  onCommit: (dir: 1 | -1, offset: number) => void;
}) {
  // Latest callbacks without re-binding listeners.
  const opts = useRef({ enabled, canGo, onCommit });
  opts.current = { enabled, canGo, onCommit };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let g: { x: number; y: number; t: number; v: number; dx: number; axis: "x" | "y" | null } | null = null;

    const reset = (animate: boolean) => {
      const stage = stageRef.current;
      if (!stage) return;
      stage.style.transition = animate ? "transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease" : "";
      stage.style.transform = "";
      stage.style.opacity = "";
      if (animate) window.setTimeout(() => (stage.style.transition = ""), 340);
    };

    const onStart = (e: TouchEvent) => {
      g = null;
      if (e.touches.length !== 1 || !opts.current.enabled()) return;
      if (document.body.style.overflow === "hidden") return; // a sheet is open
      if (swipeBlocked(e.target, root)) return;
      const t = e.touches[0];
      g = { x: t.clientX, y: t.clientY, t: e.timeStamp, v: 0, dx: 0, axis: null };
    };

    const onMove = (e: TouchEvent) => {
      if (!g) return;
      if (e.touches.length !== 1) {
        g = null;
        reset(true);
        return;
      }
      const t = e.touches[0];
      const dx = t.clientX - g.x;
      const dy = t.clientY - g.y;
      if (!g.axis) {
        if (Math.abs(dy) > ABANDON_Y && Math.abs(dy) >= Math.abs(dx)) {
          g = null; // a scroll — native, untouched
          return;
        }
        if (Math.abs(dx) <= CLAIM_PX || Math.abs(dx) <= Math.abs(dy) * AXIS_RATIO) return;
        if (window.getSelection()?.toString()) {
          g = null;
          return;
        }
        g.axis = "x";
      }
      const dt = Math.max(1, e.timeStamp - g.t);
      g.v = (dx - g.dx) / dt;
      g.t = e.timeStamp;
      g.dx = dx;
      const stage = stageRef.current;
      if (stage) {
        const dir = dx < 0 ? 1 : -1;
        const off = dragOffset(dx, opts.current.canGo(dir));
        stage.style.transition = "none";
        stage.style.transform = `translate3d(${off}px, 0, 0)`;
        stage.style.opacity = String(1 - Math.min(0.35, Math.abs(off) / 600));
      }
    };

    const onEnd = () => {
      const cur = g;
      g = null;
      if (!cur || cur.axis !== "x") return;
      const dir: 1 | -1 = cur.dx < 0 ? 1 : -1;
      const far = Math.abs(cur.dx) > COMMIT_PX;
      const flick = Math.abs(cur.dx) > FLICK_PX && Math.abs(cur.v) > FLICK_SPEED && Math.sign(cur.v) === Math.sign(cur.dx);
      if ((far || flick) && opts.current.canGo(dir)) {
        opts.current.onCommit(dir, dragOffset(cur.dx, true));
        reset(false);
      } else {
        reset(true);
      }
    };

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: true });
    root.addEventListener("touchend", onEnd, { passive: true });
    root.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", onEnd);
    };
  }, [rootRef, stageRef]);
}
