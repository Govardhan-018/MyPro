/** Passive touch events leave vertical scroll and nested controls native.
 * Once a direction is chosen it cannot be reinterpreted as another gesture. */
import { useEffect, useRef } from "react";
import type { SwipeDirection } from "./navigationRing";

const CLAIM_PX = 14;
const AXIS_RATIO = 1.6;
const ABANDON_Y = 10;
const EDGE_PX = 24;
const FLICK_PX = 40;
const FLICK_SPEED = 0.5;
const FLICK_MAX_AGE = 100;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const BLOCKED = '[data-no-tab-swipe], input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="dialog"], .modal-backdrop, .bottom-nav';

export function swipeBlocked(target: EventTarget | null, root: HTMLElement): boolean {
  if (!(target instanceof Element) || !root.contains(target)) return true;
  if (target.closest(BLOCKED)) return true;
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 2) {
      const x = getComputedStyle(el).overflowX;
      if (x === "auto" || x === "scroll") return true;
    }
  }
  return false;
}

export const edgeBlocked = (x: number, viewportWidth: number) => x <= EDGE_PX || x >= viewportWidth - EDGE_PX;

export function modalBlocked(): boolean {
  // Fading popovers remain mounted but inert when closed; only active dialogs block swipes.
  if (document.body.style.overflow === "hidden") return true;
  return Array.from(document.querySelectorAll(
    '.bottom-nav.expanded, .bottom-nav.dragging, .modal-backdrop:not(.collapsed), [role="dialog"]:not([aria-modal="false"]), dialog[open]',
  )).some((el) => !el.closest('[hidden], [aria-hidden="true"], [inert]'));
}

export function swipeAxis(dx: number, dy: number): "x" | "y" | null {
  if (Math.abs(dx) >= CLAIM_PX && Math.abs(dx) > Math.abs(dy) * AXIS_RATIO) return "x";
  if (Math.abs(dy) >= ABANDON_Y) return "y";
  return null;
}

export function dragOffset(dx: number, width: number): number {
  return Math.max(-width, Math.min(width, dx));
}

export function shouldCommit(dx: number, velocity: number, width: number, moveAge: number): boolean {
  return Math.abs(dx) >= width * 0.3 ||
    (Math.abs(dx) >= FLICK_PX && Math.abs(velocity) >= FLICK_SPEED &&
      Math.sign(velocity) === Math.sign(dx) && moveAge <= FLICK_MAX_AGE);
}

export function useTabSwipe({ rootRef, stageRef, enabled, onCommit }: {
  rootRef: React.RefObject<HTMLElement | null>;
  stageRef: React.RefObject<HTMLElement | null>;
  enabled: () => boolean;
  onCommit: (dir: SwipeDirection, offset: number) => void;
}) {
  const opts = useRef({ enabled, onCommit });
  opts.current = { enabled, onCommit };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let g: { x: number; y: number; top: number; t: number; v: number; dx: number; width: number; id: number; axis: "x" | null } | null = null;
    let resetTimer: number | undefined;
    let suppressClickUntil = 0;
    const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const clear = (animate: boolean) => {
      window.clearTimeout(resetTimer);
      const stage = stageRef.current;
      if (!stage) return;
      stage.style.transition = animate && !reduced() ? `transform 280ms ${EASE}, opacity 280ms ease-out` : "";
      stage.style.transform = "";
      stage.style.opacity = "";
      if (animate && !reduced()) resetTimer = window.setTimeout(() => { stage.style.transition = ""; }, 300);
    };

    const cancel = () => {
      if (g?.axis === "x") {
        suppressClickUntil = performance.now() + 400;
        clear(true);
      }
      g = null;
    };

    const onStart = (e: TouchEvent) => {
      if (g) cancel();
      suppressClickUntil = 0;
      if (e.touches.length !== 1 || !opts.current.enabled() || modalBlocked() || swipeBlocked(e.target, root)) return;
      const t = e.touches[0];
      if (edgeBlocked(t.clientX, window.innerWidth)) return;
      g = { x: t.clientX, y: t.clientY, top: root.scrollTop, t: e.timeStamp, v: 0, dx: 0,
        width: Math.max(1, root.clientWidth || window.innerWidth), id: t.identifier, axis: null };
    };

    const onMove = (e: TouchEvent) => {
      if (!g) return;
      if (e.touches.length !== 1 || !opts.current.enabled() || modalBlocked()) { cancel(); return; }
      const t = e.touches[0];
      if (t.identifier !== g.id || Math.abs(root.scrollTop - g.top) > 1) { cancel(); return; }
      const dx = t.clientX - g.x;
      const dy = t.clientY - g.y;
      if (!g.axis) {
        if (swipeAxis(dx, dy) === "y") { g = null; return; }
        if (swipeAxis(dx, dy) !== "x") return;
        if (window.getSelection()?.toString()) { g = null; return; }
        g.axis = "x";
        window.clearTimeout(resetTimer);
        stageRef.current?.getAnimations?.().forEach((animation) => animation.cancel());
      }
      const dt = Math.max(1, e.timeStamp - g.t);
      g.v = (dx - g.dx) / dt;
      g.t = e.timeStamp;
      g.dx = dx;
      const stage = stageRef.current;
      if (stage && !reduced()) {
        const off = dragOffset(dx, g.width);
        stage.style.transition = "none";
        stage.style.transform = `translate3d(${off}px, 0, 0)`;
        stage.style.opacity = String(1 - Math.min(0.35, Math.abs(off) / 600));
      }
    };

    const onEnd = (e: TouchEvent) => {
      const cur = g;
      g = null;
      if (!cur || cur.axis !== "x") return;
      suppressClickUntil = performance.now() + 400;
      if (opts.current.enabled() && !modalBlocked() && Math.abs(root.scrollTop - cur.top) <= 1 &&
        shouldCommit(cur.dx, cur.v, cur.width, e.timeStamp - cur.t)) {
        opts.current.onCommit(cur.dx < 0 ? 1 : -1, dragOffset(cur.dx, cur.width));
        clear(false);
      } else {
        clear(true);
      }
    };

    const onClick = (e: MouseEvent) => {
      if (performance.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        suppressClickUntil = 0;
      }
    };

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: true });
    root.addEventListener("touchend", onEnd, { passive: true });
    root.addEventListener("touchcancel", cancel, { passive: true });
    root.addEventListener("click", onClick, true);
    return () => {
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", cancel);
      root.removeEventListener("click", onClick, true);
      clear(false);
    };
  }, [rootRef, stageRef]);
}
