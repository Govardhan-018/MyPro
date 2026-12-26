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

interface SwipeMotion {
  step?: number;
  duration?: number;
  folio?: boolean;
}
const fold = (offset: number, width: number) => {
  const angle = Math.sign(offset) * 13 * (1 - Math.min(1, Math.abs(offset) / Math.max(1, width)));
  return `perspective(1000px) rotateY(${angle}deg)`;
};

/** Drag a strip containing the active sheet and its adjacent previews.
 * No React renders or layout measurements during pointer movement. */
export function usePageSwipe(
  enabled: boolean,
  reducedMotion: boolean,
  page: number,
  totalPages: number,
  onTurn: (direction: 1 | -1) => void,
  { step = 1, duration = 220, folio = false }: SwipeMotion = {},
) {
  const ref = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Swipe | null>(null);
  const animation = useRef<Animation | null>(null);
  const committing = useRef(false);
  const suppressClick = useRef(false);
  const foldAnimation = useRef<Animation | null>(null);
  const incomingSheets = useRef<{ next: HTMLElement | null; previous: HTMLElement | null }>({ next: null, previous: null });
  const canTurn = (direction: number) => direction < 0 ? page > 1 : page + step <= totalPages;
  const consumeClick = () => {
    const suppress = suppressClick.current;
    suppressClick.current = false;
    return suppress;
  };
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
    foldAnimation.current?.cancel();
    foldAnimation.current = null;
    for (const sheet of Object.values(incomingSheets.current)) {
      if (sheet) sheet.style.transform = "";
    }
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
    incomingSheets.current = {
      next: stage.querySelector('[data-swipe-preview="next"] .reader-page-wrapper'),
      previous: stage.querySelector('[data-swipe-preview="previous"] .reader-page-wrapper'),
    };
  };

  const showStage = () => {
    stageRef.current?.setAttribute("data-swiping", "");
    ref.current?.setAttribute("data-swiping", "");
  };

  const paintOffset = (offset: number, width: number) => {
    if (stripRef.current) stripRef.current.style.transform = translate(offset);
    if (!folio) return;
    const { next, previous } = incomingSheets.current;
    if (next) next.style.transform = offset < 0 ? fold(offset, width) : "";
    if (previous) previous.style.transform = offset > 0 ? fold(offset, width) : "";
  };

  const paintDrag = () => {
    if (reducedMotion || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (stripRef.current && gesture.current) {
        paintOffset(gesture.current.offset, gesture.current.travel);
      }
    });
  };

  const settle = (offset: number, destination: number, direction?: 1 | -1, velocity = 0) => {
    cancelFrame();
    const strip = stripRef.current;
    if (reducedMotion || !strip?.animate) {
      stopAnimation();
      if (direction) onTurn(direction);
      return;
    }
    if (Math.abs(offset - destination) < 1) {
      // Already at the destination: keep the preview visible until React has
      // committed the real page, just as for an animated release.
      if (direction) {
        committing.current = true;
        onTurn(direction);
      } else stopAnimation();
      return;
    }
    committing.current = Boolean(direction);
    const width = stageRef.current?.clientWidth || ref.current?.parentElement?.clientWidth || ref.current?.clientWidth || 1;
    // Use the studio's own rhythm, shortening the remaining turn when the
    // reader has already dragged most of the way. No second entrance animation.
    const remaining = Math.min(1, Math.abs(destination - offset) / width);
    const speed = Math.min(1.25, 1 + Math.abs(velocity) * .06);
    const time = direction
      ? Math.round(Math.max(duration * .38, duration * Math.sqrt(remaining) / speed))
      : 190;
    const easing = folio ? "cubic-bezier(.2,.8,.2,1)" : "cubic-bezier(.2,.7,.25,1)";
    paintOffset(offset, width);
    const motion = strip.animate(
      [{ transform: translate(offset) }, { transform: translate(destination) }],
      { duration: time, easing, fill: "forwards" },
    );
    if (folio) {
      const incoming = offset < 0 ? incomingSheets.current.next : incomingSheets.current.previous;
      if (incoming?.animate) {
        const end = direction ? "perspective(1000px) rotateY(0deg)" : fold(Math.sign(offset) * .01, width);
        foldAnimation.current = incoming.animate(
          [{ transform: fold(offset, width) }, { transform: end }],
          { duration: time, easing, fill: "forwards" },
        );
      }
    }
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
  }, [enabled, reducedMotion, page, totalPages, step, duration, folio]);
  useLayoutEffect(() => () => cancel(), []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (committing.current) return;
    suppressClick.current = false;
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
        paintOffset(startOffset, width);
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
      suppressClick.current = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      if (!reducedMotion) showStage();
    }
    if (event.cancelable) event.preventDefault();
    g.samples.push({ x: event.clientX, time: event.timeStamp });
    g.samples = g.samples.filter((sample) => sample.time >= event.timeStamp - 100);
    const drag = g.startOffset + dx;
    const blocked = (drag < 0 && !canTurn(1)) || (drag > 0 && !canTurn(-1));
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
    // A fast flick may end between delivered pointermove frames.
    if (g.locked) {
      const drag = g.startOffset + dx;
      const blocked = (drag < 0 && !canTurn(1)) || (drag > 0 && !canTurn(-1));
      g.offset = Math.max(-g.travel, Math.min(g.travel, blocked ? drag * .16 : drag));
    }
    gesture.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (direction && canTurn(direction)) {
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
  return { ref, stageRef, stripRef, cancel, consumeClick, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture, onContextMenu } };
}
