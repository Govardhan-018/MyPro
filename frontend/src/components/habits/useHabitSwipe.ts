import { useEffect, useRef, useState, type PointerEvent, type MouseEvent } from "react";

export const SWIPE_THRESHOLD = 85;
export type GestureDirection = "left" | "right";
export function habitSwipeAxis(dx: number, dy: number): "x" | "y" | null {
  if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return null;
  return Math.abs(dx) > Math.abs(dy) * 1.5 ? "x" : "y";
}
/** Shared HabitSwipeBar gesture engine: axis lock, pointer capture, DOM-only
 * per-frame paint, rubber band, haptic threshold, and deliberate release.
 * The card's own visual shell and commit behavior stay with its caller. */
export function useHabitSwipe(onCommit: (direction: GestureDirection) => void, busy = false) {
  const rootRef = useRef<HTMLDivElement>(null),
    cardRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    axis: "x" | null;
    dx: number;
    armed: boolean;
  } | null>(null);
  const swallowClick = useRef(false),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dir, setDir] = useState<GestureDirection | null>(null),
    [armed, setArmed] = useState(false);
  const latest = useRef({ onCommit, busy });
  latest.current = { onCommit, busy };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const paint = (dx: number) => {
    const abs = Math.abs(dx),
      eased = abs <= SWIPE_THRESHOLD ? abs : SWIPE_THRESHOLD + (abs - SWIPE_THRESHOLD) * 0.35;
    if (cardRef.current)
      cardRef.current.style.transform = `translate3d(${Math.sign(dx) * eased}px,0,0)`;
    rootRef.current?.style.setProperty("--swipe-p", Math.min(1, abs / SWIPE_THRESHOLD).toFixed(3));
  };
  const finish = (commit: boolean) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.axis !== "x") return;
    swallowClick.current = true;
    cardRef.current?.classList.remove("dragging");
    if (cardRef.current) cardRef.current.style.transform = "";
    rootRef.current?.style.setProperty("--swipe-p", "0");
    setArmed(false);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setDir(null), 320);
    if (commit && Math.abs(g.dx) >= SWIPE_THRESHOLD && !latest.current.busy)
      latest.current.onCommit(g.dx > 0 ? "right" : "left");
  };
  const handlers = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      if (latest.current.busy || (e.pointerType === "mouse" && e.button !== 0)) return;
      if (timer.current) clearTimeout(timer.current);
      gesture.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        axis: null,
        dx: 0,
        armed: false,
      };
      swallowClick.current = false;
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const g = gesture.current;
      if (!g || e.pointerId !== g.id) return;
      const dx = e.clientX - g.x,
        dy = e.clientY - g.y;
      if (!g.axis) {
        const axis = habitSwipeAxis(dx, dy);
        if (!axis) return;
        if (axis === "y") {
          // Mouse drags within the same button can still emit a click.
          // A vertical gesture should scroll, never open/toggle the card.
          swallowClick.current = true;
          gesture.current = null;
          return;
        }
        g.axis = "x";
        cardRef.current?.classList.add("dragging");
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
      }
      g.dx = dx;
      const next = dx > 0 ? "right" : "left";
      if (next !== dir) setDir(next);
      paint(dx);
      const past = Math.abs(dx) >= SWIPE_THRESHOLD;
      if (past !== g.armed) {
        g.armed = past;
        setArmed(past);
        if (past) navigator.vibrate?.(10);
      }
    },
    onPointerUp: () => finish(true),
    onPointerCancel: () => finish(false),
    onLostPointerCapture: (e: PointerEvent<HTMLDivElement>) => {
      // Touch implicitly captures the original child. Transferring capture
      // to the card emits a bubbling lost-capture event on that child, which
      // is not a cancellation. Only a loss on the actual card ends the swipe.
      if (e.target === e.currentTarget) finish(false);
    },
    onClickCapture: (e: MouseEvent<HTMLDivElement>) => {
      if (swallowClick.current) {
        e.preventDefault();
        e.stopPropagation();
        swallowClick.current = false;
      }
    },
  };
  return { rootRef, cardRef, dir, armed, handlers };
}
