import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { swipeDirection } from "./readerNavigation";

interface Swipe {
  id: number;
  x: number;
  y: number;
  samples: { x: number; time: number }[];
  locked: boolean;
  width: number;
  travel: number;
  offset: number;
  startOffset: number;
}

const selectionActive = () => {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed);
};
const translate = (x: number) => `translate3d(${x}px, 0, 0)`;

/** Drag a strip containing the active sheet and its adjacent previews.
 * No React renders or layout measurements during pointer movement. */
export function usePageSwipe(
  enabled: boolean,
  reducedMotion: boolean,
  page: number,
  totalPages: number,
  onTurn: (direction: 1 | -1) => void,
) {
  const ref = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Swipe | null>(null);
  const animation = useRef<Animation | null>(null);
  const committing = useRef(false);
  const frame = useRef<number | null>(null);

  const cancelFrame = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };

  const stopAnimation = () => {
    cancelFrame();
    if (animation.current) {
      animation.current.onfinish = null;
      animation.current.cancel();
    }
    animation.current = null;
    committing.current = false;
    if (stripRef.current) stripRef.current.style.transform = "";
    stageRef.current?.removeAttribute("data-swiping");
    stageRef.current?.removeAttribute("data-prepared");
    ref.current?.removeAttribute("data-swiping");
  };

  const cancel = () => {
    const id = gesture.current?.id;
    gesture.current = null;
    if (id !== undefined && ref.current?.hasPointerCapture?.(id)) {
      ref.current.releasePointerCapture(id);
    }
    stopAnimation();
  };

  // Warm a viewport-sized strip before axis lock. The real reading column
  // stays in the scroll layout, even for very long sheets.
  const prepare = (wrapper: HTMLDivElement) => {
    const canvas = wrapper.parentElement;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const padding = getComputedStyle(canvas).padding;
    const scroll = canvas.scrollTop;
    stage.style.width = `${canvas.clientWidth || wrapper.clientWidth}px`;
    stage.style.height = `${canvas.clientHeight}px`;
    stage.style.setProperty("--reader-swipe-padding", padding);
    stage.style.setProperty("--reader-swipe-scroll", `${scroll}px`);
    stage.setAttribute("data-prepared", "");
  };

  const showStage = () => {
    stageRef.current?.setAttribute("data-swiping", "");
    ref.current?.setAttribute("data-swiping", "");
  };

  const paintDrag = () => {
    if (reducedMotion || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (stripRef.current && gesture.current) {
        stripRef.current.style.transform = translate(gesture.current.offset);
      }
    });
  };

  const settle = (offset: number, destination: number, direction?: 1 | -1, velocity = 0) => {
    cancelFrame();
    const strip = stripRef.current;
    if (reducedMotion || !strip?.animate || Math.abs(offset - destination) < 1) {
      stopAnimation();
      if (direction) onTurn(direction);
      return;
    }
    committing.current = Boolean(direction);
    // Preserve the last drag position until the animation starts, and keep
    // the destination painted until React commits the newly visible sheet.
    strip.style.transform = translate(offset);
    const motion = strip.animate(
      [{ transform: translate(offset) }, { transform: translate(destination) }],
      {
        duration: direction ? Math.min(230, Math.max(90, Math.abs(destination - offset) / Math.max(1.8, Math.abs(velocity)))) : 190,
        easing: direction ? "cubic-bezier(.15,.72,.28,1)" : "cubic-bezier(.2,.8,.2,1)",
        fill: "forwards",
      },
    );
    animation.current = motion;
    motion.onfinish = () => {
      if (animation.current !== motion) return;
      if (direction) onTurn(direction);
      else stopAnimation();
    };
  };

  useLayoutEffect(() => {
    cancel();
    // A different navigation, mode switch or selection cancels any drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, reducedMotion, page, totalPages]);
  useLayoutEffect(() => () => cancel(), []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (committing.current) return;
    if (gesture.current && event.pointerId !== gesture.current.id) {
      cancel();
      return;
    }
    if (!enabled || event.pointerType !== "touch" || !event.isPrimary || selectionActive()) return;
    if (event.clientX < 28 || event.clientX > window.innerWidth - 28) return;
    if ((event.target as HTMLElement).closest("button, input, textarea, select, a, [contenteditable], mark, [role='slider']")) return;
    // A return animation is interruptible; continue from its painted offset
    // instead of snapping to the centre when another gesture begins.
    const strip = stripRef.current;
    let startOffset = 0;
    if (animation.current && strip) {
      const transform = getComputedStyle(strip).transform;
      if (transform && transform !== "none" && typeof DOMMatrixReadOnly !== "undefined") {
        startOffset = new DOMMatrixReadOnly(transform).m41;
      }
    }
    stopAnimation();
    const width = event.currentTarget.parentElement?.clientWidth || event.currentTarget.clientWidth;
    if (!reducedMotion) {
      prepare(event.currentTarget);
      if (startOffset) {
        showStage();
        if (strip) strip.style.transform = translate(startOffset);
      }
    }
    gesture.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      samples: [{ x: event.clientX, time: event.timeStamp }], locked: false,
      width, travel: width, offset: startOffset, startOffset,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (!g.locked) {
      if (selectionActive()) { cancel(); return; }
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { cancel(); return; }
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      g.locked = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      if (!reducedMotion) showStage();
    }
    if (event.cancelable) event.preventDefault();
    g.samples.push({ x: event.clientX, time: event.timeStamp });
    g.samples = g.samples.filter((sample) => sample.time >= event.timeStamp - 100);
    const blocked = (dx < 0 && page >= totalPages) || (dx > 0 && page <= 1);
    const drag = g.startOffset + dx;
    g.offset = Math.max(-g.travel, Math.min(g.travel, blocked ? drag * 0.16 : drag));
    paintDrag();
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
      // Slide both sheets to their destination first. Only then update the
      // reader position, avoiding a mid-animation content replacement.
      settle(g.offset, -direction * g.travel, direction, velocity);
    } else if (g.locked || g.startOffset) {
      settle(g.offset, 0);
    } else {
      stopAnimation();
    }
  };
  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    const offset = gesture.current.offset;
    gesture.current = null;
    settle(offset, 0);
  };
  // A descendant loses implicit capture when the wrapper takes capture.
  const onLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onPointerCancel(event);
  };
  // Native long-press/context menus cancel the drag without relying on a
  // wall-clock threshold that misclassifies a late pointermove on slow devices.
  const onContextMenu = () => { if (gesture.current) cancel(); };
  return { ref, stageRef, stripRef, cancel, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture, onContextMenu } };
}
