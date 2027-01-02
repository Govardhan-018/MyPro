import {PendingDot} from "../ui/OfflineIndicator";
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
import { useState, type CSSProperties } from "react";
import { Check, ChevronsLeftRight, Flame, Undo2 } from "lucide-react";
import { frequencyLabel, type HabitRow, type HabitSummary } from "@mypro/shared";
import { habitIcon } from "./habitStyle";

import { useHabitSwipe } from "./useHabitSwipe";
export { SWIPE_THRESHOLD } from "./useHabitSwipe";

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
  const [pulse, setPulse] = useState(0);
  const fire = () => {
    if (busy) return;
    onToggle();
    setPulse((n) => n + 1);
  };
  const { rootRef, cardRef, dir, armed, handlers } = useHabitSwipe(fire, busy);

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

      <div ref={cardRef} className={`hb-card ${pulse ? `pulse-${pulse % 2}` : ""}`} {...handlers}>
        <div className="hb-row">
          <button
            type="button"
            className="hb-open"
            onClick={onOpen}
            aria-label={`Open ${habit.title}`}
          >
            <span className="hb-badge">
              <Icon size={20} strokeWidth={2} />
            </span>
            <span className="hb-text">
              <span className="hb-title">{habit.title}<PendingDot domain="habits" id={habit.id}/></span>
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
                  <span className="hb-note risk">
                    {summary.week ? "Every day left counts" : "Ends tonight"}
                  </span>
                ) : !summary.week && !done && !summary.dueToday && nextDueLabel ? (
                  <span className="hb-note">{nextDueLabel}</span>
                ) : null}
              </span>
            </span>
          </button>

          <button
            type="button"
            className={`hb-status ${done ? "done" : ""}`}
            onClick={() => fire()}
            disabled={busy}
            aria-pressed={done}
            aria-label={
              done ? `${habit.title}: done today. Revoke` : `Mark ${habit.title} done today`
            }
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

        <div
          className="hb-progress"
          aria-label={pct === null ? "No consistency score yet" : `${pct}% this month`}
        >
          <div className="hb-track">
            <div className="hb-fill" style={{ "--fill": `${pct ?? 0}%` } as CSSProperties} />
          </div>
          <span className="hb-pct">{pct === null ? "—" : `${pct}%`}</span>
        </div>
      </div>
    </div>
  );
}
