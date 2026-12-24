import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

const easing = "cubic-bezier(.22,1,.36,1)";
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A single compositor animation owns the panel. No layout reads during a drag. */
export function useTimelineSheetMotion(onClose: () => void, busy: boolean) {
  const sheet = useRef<HTMLElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const busyRef = useRef(busy); busyRef.current = busy;
  const phase = useRef<"opening" | "open" | "closing">("opening");
  const animation = useRef<Animation[]>([]);
  const drag = useRef<{ id: number; start: number; time: number; delta: number; offset: number } | null>(null);
  const [ready, setReady] = useState(false);

  const cancel = () => {
    animation.current.forEach(a => a.cancel());
    animation.current = [];
  };
  const animate = (from: string, to: string, fromOpacity: string, toOpacity: string, duration: number, done: () => void) => {
    cancel();
    const panel = sheet.current, scrim = backdrop.current;
    if (!panel || !scrim) return;
    // Keep the final values as ordinary styles after WAAPI releases ownership.
    panel.style.transform = to;
    scrim.style.opacity = toOpacity;
    if (!duration || reduced() || !panel.animate) { done(); return; }
    const options: KeyframeAnimationOptions = { duration, easing, fill: "none" };
    const slide = panel.animate([{ transform: from }, { transform: to }], options);
    const fade = scrim.animate([{ opacity: fromOpacity }, { opacity: toOpacity }], options);
    animation.current = [slide, fade];
    slide.finished.then(() => {
      if (animation.current[0] !== slide) return;
      cancel();
      done();
    }).catch(() => {}); // Interrupted open, drag, unmount or StrictMode cleanup.
  };

  useLayoutEffect(() => {
    phase.current = "opening";
    animate("translate3d(0,100%,0)", "none", "0", "1", 280, () => {
      phase.current = "open";
      setReady(true);
    });
    return cancel;
    // The sheet owns its mount animation; new data and callbacks must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismiss = useCallback(() => {
    if (busyRef.current || phase.current === "closing" || !sheet.current || !backdrop.current) return;
    phase.current = "closing";
    setReady(false);
    const from = getComputedStyle(sheet.current).transform;
    const opacity = getComputedStyle(backdrop.current).opacity;
    drag.current = null;
    animate(from, "translate3d(0,100%,0)", opacity, "0", 200, () => closeRef.current());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (busyRef.current || phase.current !== "open" || event.button !== 0) return;
    const transform = sheet.current ? getComputedStyle(sheet.current).transform : "none";
    const offset = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
    cancel(); // Freeze the last visible snap-back location before starting another drag.
    if (sheet.current) sheet.current.style.transform = `translate3d(0,${offset}px,0)`;
    if (backdrop.current) backdrop.current.style.opacity = String(Math.max(.12,1-offset/420));
    drag.current = { id: event.pointerId, start: event.clientY, time: performance.now(), delta: offset, offset };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId || !sheet.current || !backdrop.current) return;
    d.delta = Math.max(0, d.offset + event.clientY - d.start);
    sheet.current.style.transform = `translate3d(0,${d.delta}px,0)`;
    backdrop.current.style.opacity = String(Math.max(0.12, 1 - d.delta / 420));
  };
  const finishDrag = (event: PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!cancelled && (d.delta >= 120 || (d.delta >= 32 && d.delta / Math.max(1, performance.now() - d.time) > .65))) {
      dismiss();
    } else {
      animate(`translate3d(0,${d.delta}px,0)`, "none", backdrop.current?.style.opacity || "1", "1", 180, () => {});
    }
  };

  return { sheet, backdrop, ready, dismiss, grip: { onPointerDown: pointerDown, onPointerMove: pointerMove,
    onPointerUp: finishDrag, onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => finishDrag(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => finishDrag(event, true) } };
}
