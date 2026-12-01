/**
 * A habit as a full-width bar you swipe either way to toggle *today*.
 *
 * Not done → the under-layer says Mark Done (mint); done → Revoke Done
 * (amber). Past ±85px a release commits, with a haptic tick as you cross.
 *
 * Plain pointer events rather than a drag library, for two reasons that both
 * matter on a phone:
 *  - **Axis lock.** Nothing moves until the finger has travelled 8px, and the
 *    gesture is claimed only if it is clearly sideways (|dx| > |dy|·1.5).
 *    Otherwise it is let go and the page scrolls — `touch-action: pan-y`
 *    hands vertical panning to the browser, which cancels our pointer when
 *    it takes over.
 *  - **No re-render per frame.** The card's transform and the under-layer's
 *    progress are written straight to the DOM; React only hears about the
 *    two moments that change markup (direction, threshold crossed).
 */
import { useRef, useState, type CSSProperties } from "react";
import { Check, ChevronsLeftRight, Flame, Undo2 } from "lucide-react";
import { frequencyLabel, type HabitRow, type HabitSummary } from "@mypro/shared";
import { habitIcon } from "./habitStyle";

/** Release past this to commit. */
export const SWIPE_THRESHOLD = 85;
/** Travel before a gesture is decided. */
const SLOP = 8;
/** Sideways must beat vertical by this much to claim the gesture. */
const AXIS_RATIO = 1.5;

export function HabitSwipeBar({
  habit,
  summary,
  busy,
  onToggle,
  onOpen,
  nextDueLabel,
}: {
  habit: HabitRow;
  summary: HabitSummary;
  busy: boolean;
  onToggle: () => void;
  onOpen: () => void;
  nextDueLabel: string | null;
}) {
  const Icon = habitIcon(habit.icon);
  const done = summary.doneToday;
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    axis: "x" | "y" | null;
    dx: number;
    armed: boolean;
  } | null>(null);
  /** A swipe ends with a click on whatever it started on; swallow it. */
  const swallowClick = useRef(false);
  const [dir, setDir] = useState<"left" | "right" | null>(null);
  const [armed, setArmed] = useState(false);
  const [pulse, setPulse] = useState(0);

  const paint = (dx: number) => {
    const card = cardRef.current;
    if (!card) return;
    const abs = Math.abs(dx);
    // Rubber-band past the threshold: it keeps following, reluctantly.
    const eased = abs <= SWIPE_THRESHOLD ? abs : SWIPE_THRESHOLD + (abs - SWIPE_THRESHOLD) * 0.35;
    card.style.transform = `translate3d(${Math.sign(dx) * eased}px, 0, 0)`;
    rootRef.current?.style.setProperty("--swipe-p", Math.min(1, abs / SWIPE_THRESHOLD).toFixed(3));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null, dx: 0, armed: false };
    swallowClick.current = false;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;

    if (!g.axis) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      if (Math.abs(dx) > Math.abs(dy) * AXIS_RATIO) {
        g.axis = "x";
        cardRef.current?.classList.add("dragging");
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          // Capture is a nicety; the gesture works without it.
        }
      } else {
        gesture.current = null; // a scroll: let the page have it
        return;
      }
    }

    g.dx = dx;
    const nextDir = dx > 0 ? "right" : "left";
    if (nextDir !== dir) setDir(nextDir);
    paint(dx);

    const past = Math.abs(dx) >= SWIPE_THRESHOLD;
    if (past !== g.armed) {
      g.armed = past;
      setArmed(past);
      if (past) navigator.vibrate?.(10);
    }
  };

  const finish = (commit: boolean) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.axis !== "x") return;
    swallowClick.current = true;
    const card = cardRef.current;
    card?.classList.remove("dragging");
    if (card) card.style.transform = "";
    rootRef.current?.style.setProperty("--swipe-p", "0");
    setArmed(false);
    window.setTimeout(() => setDir(null), 320);
    if (commit && Math.abs(g.dx) >= SWIPE_THRESHOLD) fire();
  };

  const fire = () => {
    if (busy) return;
    onToggle();
    setPulse((n) => n + 1);
  };

  const swallow = (e: React.MouseEvent) => {
    if (swallowClick.current) {
      e.preventDefault();
      e.stopPropagation();
      swallowClick.current = false;
    }
  };

  const pct = summary.monthPct;
  const action = done ? "Revoke Done" : "Mark Done";
  const ActionIcon = done ? Undo2 : Check;

  return (
    <div
      ref={rootRef}
      className={`hb ${done ? "is-done" : ""} ${armed ? "armed" : ""} ${dir ? `dir-${dir}` : ""}`}
      data-accent={habit.accent_color}
      // Its own two-way swipe owns sideways gestures here, not the tab swipe.
      data-no-tab-swipe="true"
    >
      {/* The under-layer: what releasing will do. */}
      <div className={`hb-under ${done ? "revoke" : "mark"}`} aria-hidden="true">
        <span className="hb-under-label left">
          <ActionIcon size={18} strokeWidth={2.4} />
          {action}
        </span>
        <span className="hb-under-label right">
          <ActionIcon size={18} strokeWidth={2.4} />
          {action}
        </span>
      </div>

      <div
        ref={cardRef}
        className={`hb-card ${pulse ? `pulse-${pulse % 2}` : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onClickCapture={swallow}
      >
        <div className="hb-row">
          <button type="button" className="hb-open" onClick={onOpen} aria-label={`Open ${habit.title}`}>
            <span className="hb-badge">
              <Icon size={20} strokeWidth={2} />
            </span>
            <span className="hb-text">
              <span className="hb-title">{habit.title}</span>
              <span className="hb-meta">
                <span className="hb-pill">{frequencyLabel(habit)}</span>
                <span className={`hb-streak ${summary.current ? "live" : ""}`}>
                  <Flame size={12} strokeWidth={2.4} />
                  {summary.current}
                </span>
                {summary.week && (
                  <span
                    className={`hb-week ${summary.targetMet ? "met" : ""}`}
                    aria-label={`${summary.week.done} of ${summary.week.target} this week`}
                  >
                    {summary.week.done}/{summary.week.target}
                    <small>wk</small>
                  </span>
                )}
                {summary.atRisk ? (
                  <span className="hb-note risk">{summary.week ? "Every day left counts" : "Ends tonight"}</span>
                ) : !summary.week && !done && !summary.dueToday && nextDueLabel ? (
                  <span className="hb-note">{nextDueLabel}</span>
                ) : null}
              </span>
            </span>
          </button>

          <button
            type="button"
            className={`hb-status ${done ? "done" : ""}`}
            onClick={fire}
            disabled={busy}
            aria-pressed={done}
            aria-label={done ? `${habit.title}: done today. Revoke` : `Mark ${habit.title} done today`}
          >
            {done ? (
              <>
                <Check size={14} strokeWidth={2.8} />
                <span>Done</span>
              </>
            ) : (
              <ChevronsLeftRight size={18} />
            )}
          </button>
        </div>

        <div className="hb-progress" aria-label={pct === null ? "No consistency score yet" : `${pct}% this month`}>
          <div className="hb-track">
            <div className="hb-fill" style={{ "--fill": `${pct ?? 0}%` } as CSSProperties} />
          </div>
          <span className="hb-pct">{pct === null ? "—" : `${pct}%`}</span>
        </div>
      </div>
    </div>
  );
}
