/**
 * Swipe between months on a phone — a card deck.
 *
 * As you drag, the month on screen sinks back into the deck (scale 1 → 0.94,
 * fading) while the incoming month slides in over it from the edge. Release
 * past a quarter of the width (or flick) and the month changes at once — the
 * header updates in the same frame — and the move finishes from wherever the
 * finger let go, on a spring curve. Under that, it springs back.
 *
 * Only on phones (< 768px); on wider screens the arrows do the job and this
 * renders the one month. Marked `data-no-tab-swipe` so the app's tab swipe
 * never takes a month swipe for itself. Axis-locked like every other swipe in
 * the app: nothing moves until 10px, and only when clearly sideways.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const GAP = 16;
const SLOP = 10;
const AXIS_RATIO = 1.5;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const DURATION = 420;

const mobileQuery = "(max-width: 767px)";

export function useIsPhone(): boolean {
  const [phone, setPhone] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.(mobileQuery).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia?.(mobileQuery);
    if (!mq) return;
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return Boolean(phone);
}

/** The look of the month being left, at drag progress `p` (0–1). */
const sinking = (x: number, p: number) => ({
  transform: `translate3d(${x}px, 0, 0) scale(${1 - 0.06 * p})`,
  opacity: String(1 - 0.5 * p),
});

export function MonthDeck({
  year,
  month,
  render,
  onShift,
}: {
  year: number;
  month: number;
  render: (year: number, month: number) => ReactNode;
  onShift: (dir: 1 | -1) => void;
}) {
  const phone = useIsPhone();
  const deckRef = useRef<HTMLDivElement>(null);
  const prevRef = useRef<HTMLDivElement>(null);
  const curRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ x: number; y: number; t: number; axis: "x" | "y" | null; dx: number; v: number; id: number } | null>(null);
  const pending = useRef<{ dir: 1 | -1; dx: number; w: number } | null>(null);
  const swallowClick = useRef(false);
  const cleanup = useRef<number | undefined>(undefined);

  const style = (el: HTMLElement | null, s: Partial<CSSStyleDeclaration>, transition = "none") => {
    if (!el) return;
    el.style.transition = transition;
    Object.assign(el.style, s);
  };
  const clear = (...els: (HTMLElement | null)[]) =>
    els.forEach((el) => el && Object.assign(el.style, { transition: "", transform: "", opacity: "", zIndex: "" }));

  const paint = (dx: number) => {
    const w = deckRef.current?.offsetWidth ?? 360;
    const p = Math.min(1, Math.abs(dx) / w);
    style(curRef.current, sinking(dx * 0.6, p));
    const incoming = dx < 0 ? nextRef.current : prevRef.current;
    const other = dx < 0 ? prevRef.current : nextRef.current;
    const from = dx < 0 ? w + GAP : -(w + GAP);
    style(incoming, { transform: `translate3d(${from + dx}px, 0, 0)`, opacity: "1", zIndex: "2" });
    clear(other);
  };

  // After a committed swipe the month has already changed (the header with
  // it). The new month now sits in the centre slot and the old one in a side
  // slot: put both where the finger left them, then let them finish.
  useLayoutEffect(() => {
    const move = pending.current;
    pending.current = null;
    window.clearTimeout(cleanup.current);
    const cur = curRef.current;
    const old = move ? (move.dir === 1 ? prevRef.current : nextRef.current) : null;
    clear(prevRef.current, curRef.current, nextRef.current);
    if (!move || !cur || !old) return;
    const { dir, dx, w } = move;
    const p = Math.min(1, Math.abs(dx) / w);
    // All three slots share one box, so these are absolute offsets: the new
    // month starts where the incoming card was, the old where the current was.
    style(cur, { transform: `translate3d(${dir * (w + GAP) + dx}px, 0, 0)`, zIndex: "2" });
    style(old, { ...sinking(dx * 0.6, p), zIndex: "1" });
    void cur.offsetWidth; // commit the start before transitioning
    const t = `transform ${DURATION}ms ${EASE}, opacity ${DURATION}ms ${EASE}`;
    style(cur, { transform: "translate3d(0, 0, 0)" }, t);
    style(old, { transform: `translate3d(${-dir * w * 0.35}px, 0, 0) scale(0.94)`, opacity: "0" }, t);
    cleanup.current = window.setTimeout(() => clear(cur, old), DURATION + 40);
  }, [year, month]);

  useEffect(() => () => window.clearTimeout(cleanup.current), []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!phone) return;
    gesture.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, axis: null, dx: 0, v: 0, id: e.pointerId };
    swallowClick.current = false;
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.axis) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      if (Math.abs(dx) > Math.abs(dy) * AXIS_RATIO) g.axis = "x";
      else {
        gesture.current = null;
        return;
      }
    }
    const dt = Math.max(1, e.timeStamp - g.t);
    g.v = (dx - g.dx) / dt;
    g.t = e.timeStamp;
    g.dx = dx;
    paint(dx);
  };
  const onPointerEnd = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.axis !== "x") return;
    swallowClick.current = true;
    const w = deckRef.current?.offsetWidth ?? 360;
    const commit = Math.abs(g.dx) > w * 0.25 || (Math.abs(g.dx) > 40 && Math.abs(g.v) > 0.45);
    if (commit) {
      const dir: 1 | -1 = g.dx < 0 ? 1 : -1;
      pending.current = { dir, dx: g.dx, w };
      onShift(dir);
      return;
    }
    // Spring back.
    const t = `transform 360ms ${EASE}, opacity 360ms ${EASE}`;
    const incoming = g.dx < 0 ? nextRef.current : prevRef.current;
    const from = g.dx < 0 ? w + GAP : -(w + GAP);
    style(curRef.current, { transform: "translate3d(0, 0, 0) scale(1)", opacity: "1" }, t);
    style(incoming, { transform: `translate3d(${from}px, 0, 0)` }, t);
    window.clearTimeout(cleanup.current);
    cleanup.current = window.setTimeout(() => clear(prevRef.current, curRef.current, nextRef.current), 400);
  };

  if (!phone) return <>{render(year, month)}</>;

  const at = (delta: number): [number, number] => {
    const d = new Date(year, month + delta, 1);
    return [d.getFullYear(), d.getMonth()];
  };

  return (
    <div
      ref={deckRef}
      className="cal-deck"
      data-no-tab-swipe="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={(e) => {
        if (swallowClick.current) {
          e.preventDefault();
          e.stopPropagation();
          swallowClick.current = false;
        }
      }}
    >
      <div ref={prevRef} className="cal-deck-card is-prev" aria-hidden="true" inert>
        {render(...at(-1))}
      </div>
      <div ref={curRef} className="cal-deck-card is-current">
        {render(year, month)}
      </div>
      <div ref={nextRef} className="cal-deck-card is-next" aria-hidden="true" inert>
        {render(...at(1))}
      </div>
    </div>
  );
}
