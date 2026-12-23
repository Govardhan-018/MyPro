import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { swipeDirection } from "./readerNavigation";

interface Swipe {
  id: number;
  x: number;
  y: number;
  time: number;
  samples: { x: number; time: number }[];
  locked: boolean;
  width: number;
  offset: number;
}

const selectionActive = () => {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed);
};
const translate = (x: number) => `translate3d(${x}px, 0, 0)`;

/** Horizontal touch only. Native vertical scrolling, pinch and long-press
 * selection remain available; React never renders on a pointer move. */
export function usePageSwipe(
  enabled: boolean,
  reducedMotion: boolean,
  page: number,
  totalPages: number,
  onTurn: (direction: 1 | -1) => void,
) {
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<Swipe | null>(null);
  const animation = useRef<Animation | null>(null);
  const incoming = useRef<{ page: number; offset: number } | null>(null);

  const stopAnimation = () => {
    animation.current?.cancel();
    animation.current = null;
    if (ref.current) ref.current.style.transform = "";
  };
  const cancel = () => {
    const id = gesture.current?.id;
    gesture.current = null;
    incoming.current = null;
    if (id !== undefined && ref.current?.hasPointerCapture?.(id)) {
      ref.current.releasePointerCapture(id);
    }
    stopAnimation();
  };
  const settle = (offset: number, spring = false) => {
    stopAnimation();
    if (!offset || reducedMotion || !ref.current?.animate) return;
    animation.current = ref.current.animate(
      [{ transform: translate(offset) }, { transform: translate(0) }],
      { duration: spring ? 210 : 180, easing: spring ? "cubic-bezier(.2,.85,.3,1)" : "cubic-bezier(.2,.75,.3,1)" },
    );
  };

  useLayoutEffect(() => {
    const next = incoming.current;
    cancel();
    if (enabled && next?.page === page) settle(next.offset);
    // A different navigation, mode switch or selection cancels any drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, reducedMotion, page]);
  useLayoutEffect(() => () => cancel(), []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current && event.pointerId !== gesture.current.id) {
      cancel();
      return;
    }
    if (!enabled || event.pointerType !== "touch" || !event.isPrimary || selectionActive()) return;
    if (event.clientX < 28 || event.clientX > window.innerWidth - 28) return;
    if ((event.target as HTMLElement).closest("button, input, textarea, select, a, [contenteditable], mark, [role='slider']")) return;
    stopAnimation();
    gesture.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp,
      samples: [{ x: event.clientX, time: event.timeStamp }], locked: false,
      width: event.currentTarget.clientWidth, offset: 0,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (selectionActive()) { cancel(); return; }
    if (!g.locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { cancel(); return; }
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      // Holding the finger still is the native text-selection gesture.
      if (event.timeStamp - g.time > 320) { cancel(); return; }
      g.locked = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    if (event.cancelable) event.preventDefault();
    g.samples.push({ x: event.clientX, time: event.timeStamp });
    g.samples = g.samples.filter((sample) => sample.time >= event.timeStamp - 100);
    const blocked = (dx > 0 && page >= totalPages) || (dx < 0 && page <= 1);
    g.offset = Math.max(-g.width, Math.min(g.width, blocked ? dx * 0.16 : dx));
    if (!reducedMotion) event.currentTarget.style.transform = translate(g.offset);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const dx = event.clientX - g.x;
    const recent = g.samples.find((sample) => event.timeStamp - sample.time <= 100);
    const velocity = recent ? (event.clientX - recent.x) / Math.max(1, event.timeStamp - recent.time) : 0;
    const direction = g.locked && !selectionActive() ? swipeDirection(dx, velocity, g.width) : 0;
    const target = page + direction;
    gesture.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (direction && target >= 1 && target <= totalPages) {
      if (event.cancelable) event.preventDefault();
      // Commit the page once, immediately. The adjacent sheet snaps into
      // place from the side revealed by the drag, without waiting on a save.
      incoming.current = { page: target, offset: g.offset - direction * g.width };
      onTurn(direction);
    } else {
      settle(g.offset, true);
    }
  };
  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    const offset = gesture.current.offset;
    cancel();
    settle(offset, true);
  };
  // Touch starts with implicit capture on the text node's element. Moving
  // capture to the wrapper emits a bubbling lostpointercapture on that
  // descendant; only losing the wrapper's own capture ends our drag.
  const onLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onPointerCancel(event);
  };
  return { ref, cancel, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture } };
}
