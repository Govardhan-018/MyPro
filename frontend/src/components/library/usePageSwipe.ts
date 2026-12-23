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
    if (ref.current) {
      ref.current.style.transform = "";
      ref.current.removeAttribute("data-swiping");
      for (const preview of ref.current.querySelectorAll<HTMLElement>("[data-swipe-preview]")) {
        preview.style.top = "";
        preview.style.height = "";
      }
    }
  };

  const cancel = () => {
    const id = gesture.current?.id;
    gesture.current = null;
    if (id !== undefined && ref.current?.hasPointerCapture?.(id)) {
      ref.current.releasePointerCapture(id);
    }
    stopAnimation();
  };

  // Align previews to where their actual sheets will start after a turn,
  // even when the outgoing sheet was scrolled down or is much taller.
  const preparePreviews = (wrapper: HTMLDivElement, travel: number) => {
    wrapper.style.setProperty("--reader-swipe-travel", `${travel}px`);
    const canvas = wrapper.parentElement;
    if (canvas) {
      const bounds = canvas.getBoundingClientRect();
      const wrapperTop = wrapper.getBoundingClientRect().top - bounds.top;
      const style = getComputedStyle(canvas);
      const top = parseFloat(style.paddingTop) || 0;
      const bottom = parseFloat(style.paddingBottom) || 0;
      const wrapperBottom = parseFloat(getComputedStyle(wrapper).paddingBottom) || 0;
      for (const preview of wrapper.querySelectorAll<HTMLElement>("[data-swipe-preview]")) {
        const height = preview.firstElementChild?.getBoundingClientRect().height ?? 0;
        const targetTop = top + Math.max(0, (canvas.clientHeight - top - bottom - wrapperBottom - height) / 2);
        preview.style.top = `${targetTop - wrapperTop}px`;
        preview.style.height = `${Math.max(0, Math.min(height, canvas.clientHeight - targetTop))}px`;
      }
    }
    wrapper.setAttribute("data-swiping", "");
  };

  const paintDrag = () => {
    if (reducedMotion || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (ref.current && gesture.current) {
        ref.current.style.transform = translate(gesture.current.offset);
      }
    });
  };

  const settle = (offset: number, destination: number, direction?: 1 | -1) => {
    cancelFrame();
    const wrapper = ref.current;
    if (reducedMotion || !wrapper?.animate || Math.abs(offset - destination) < 1) {
      stopAnimation();
      if (direction) onTurn(direction);
      return;
    }
    committing.current = Boolean(direction);
    // Preserve the last drag position until the animation starts, and keep
    // the destination painted until React commits the newly visible sheet.
    wrapper.style.transform = translate(offset);
    const motion = wrapper.animate(
      [{ transform: translate(offset) }, { transform: translate(destination) }],
      {
        duration: direction ? Math.min(240, Math.max(120, Math.abs(destination - offset) * 0.65)) : 180,
        easing: "cubic-bezier(.18,.72,.25,1)",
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
    stopAnimation();
    const width = event.currentTarget.clientWidth;
    gesture.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      samples: [{ x: event.clientX, time: event.timeStamp }], locked: false,
      width, travel: width + 24, offset: 0,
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
      g.locked = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      if (!reducedMotion) preparePreviews(event.currentTarget, g.travel);
    }
    if (event.cancelable) event.preventDefault();
    g.samples.push({ x: event.clientX, time: event.timeStamp });
    g.samples = g.samples.filter((sample) => sample.time >= event.timeStamp - 100);
    const blocked = (dx < 0 && page >= totalPages) || (dx > 0 && page <= 1);
    g.offset = Math.max(-g.travel, Math.min(g.travel, blocked ? dx * 0.16 : dx));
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
      settle(g.offset, -direction * g.travel, direction);
    } else {
      settle(g.offset, 0);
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
  return { ref, cancel, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture, onContextMenu } };
}
