/**
 * Habits — `#habits` is the list, `#habits?habit=<id>` a habit's page, and
 * `#habits?done=<id>&date=<day>` a notification's "Done" (Phase 30.2): the
 * list, with that day logged and a short note saying so.
 *
 * Opening a habit *pushes* a history entry (the rest of the app replaces), so
 * the phone's back gesture returns to the list rather than leaving Habits.
 * The App parses the hash into `focusHabit`; this view only reads it.
 *
 * A habit's bar is on the list while it is still owed and on days it was
 * ticked; "Show every day" (a per-habit setting) keeps it there always. The
 * bars sort by what is still owed: needs doing today on top, then weekly
 * targets done today but not yet met, then everything on target.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { CalendarX2, Check, CheckCheck, CircleSlash, CloudOff, Plus, X } from "lucide-react";
import { summarizeHabit, type HabitInput, type HabitRow, type HabitSummary } from "@mypro/shared";
import { api } from "../../lib/api";
import { useHabits, type MarkDoneResult } from "../../lib/useHabits";
import { doneNoticeText } from "./doneNotice";
import { HabitSwipeBar } from "./HabitSwipeBar";
import { HabitSheet } from "./HabitSheet";
import { HabitDetail } from "./HabitDetail";
import { habitIcon } from "./habitStyle";
import { dueLabel } from "./dates";
import { habitTier, onDailyList } from "./habitList";

const ONBOARD_KEY = "mypro.habits.swipeHint";
/** Let a swipe's spring-back finish before its bar moves to its new place. */
const RESORT_DELAY_MS = 550;

function setHabitHash(id: string | null) {
  if (id) {
    window.history.pushState({ habitDetail: true }, "", `#habits?habit=${encodeURIComponent(id)}`);
  } else {
    window.history.replaceState(null, "", "#habits");
  }
  // pushState/replaceState are silent; tell the App the hash moved.
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/** The nearest scrolling ancestor, so list ↔ detail starts at the top. */
function scrollToTop(el: HTMLElement | null) {
  for (let node = el?.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
      node.scrollTop = 0;
      return;
    }
  }
  window.scrollTo(0, 0);
}

/** How long the note after a notification's "Done" stays up. */
const NOTICE_MS = 8000;

export function HabitsView({
  focusHabit,
  markDone,
  focusToken,
}: {
  focusHabit?: string;
  /** A notification's "Done": log this habit for this day. */
  markDone?: { habitId: string; date: string };
  /** Changes with every hash parse, so the same link twice is two requests. */
  focusToken?: number;
}) {
  const habits = useHabits();
  const rootRef = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState<{ open: boolean; habit: HabitRow | null }>({ open: false, habit: null });
  const [hint, setHint] = useState(() => {
    try {
      return localStorage.getItem(ONBOARD_KEY) !== "seen";
    } catch {
      return true;
    }
  });

  const summaries = useMemo(() => {
    const map = new Map<string, HabitSummary>();
    for (const h of habits.habits) map.set(h.id, summarizeHabit(h, h.logs, habits.today));
    return map;
  }, [habits.habits, habits.today]);

  const selected = focusHabit ? habits.habits.find((h) => h.id === focusHabit) : undefined;

  // Off the list today: on target, not ticked today, not "show every day".
  const [revealAll, setRevealAll] = useState(false);
  const resting = habits.habits.filter((h) => !onDailyList(h, summaries.get(h.id)!));

  // The sorted order, stable within a tier (the habits' own order).
  const ranked = useMemo(
    () =>
      habits.habits
        .filter((h) => revealAll || onDailyList(h, summaries.get(h.id)!))
        .map((h, i) => ({ id: h.id, i, tier: habitTier(summaries.get(h.id)!) }))
        .sort((a, b) => a.tier - b.tier || a.i - b.i)
        .map((x) => x.id),
    [habits.habits, summaries, revealAll],
  );
  // What is on screen trails `ranked` by a beat, so a bar you just swiped
  // springs home first and then glides to its new place.
  const [order, setOrder] = useState<string[]>(ranked);
  const rankedKey = ranked.join("|");
  useEffect(() => {
    const timer = window.setTimeout(() => setOrder(ranked), RESORT_DELAY_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rankedKey]);
  const byId = useMemo(() => new Map(habits.habits.map((h) => [h.id, h])), [habits.habits]);
  const shown = [
    ...order.filter((id) => byId.has(id)),
    ...ranked.filter((id) => !order.includes(id)), // new habits appear at once
  ].map((id) => byId.get(id)!);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    scrollToTop(rootRef.current);
  }, [focusHabit]);

  const [snoozeNote,setSnoozeNote]=useState<string|null>(null);
  useEffect(()=>{
    if(habits.loading || !habits.configured) return;
    const query=new URLSearchParams(window.location.hash.split('?')[1]??'');
    const id=query.get('snooze'), date=query.get('date');
    if(!id || !date || !/^[0-9a-f-]{36}$/i.test(id))return;
    setHabitHash(null);
    void api.habits.snooze(id,date).then(r=>setSnoozeNote('Snoozed until '+new Date(r.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}))).catch(e=>setSnoozeNote(e instanceof Error?e.message:'Could not snooze.'));
  },[habits.loading,habits.configured,focusToken]);
  // ---- A notification's "Done" -------------------------------------
  // Once the list has loaded (so "today" is the server's), log the day — at
  // most once per link: the guard is keyed on the parse, and the query is
  // dropped from the address straight away so a reload cannot repeat it.
  const [notice, setNotice] = useState<{ kind: MarkDoneResult; habitId: string; date: string } | null>(
    null,
  );
  const handledDone = useRef<string | null>(null);
  const { loading, configured, error: loadError, markDone: logDone, clearError } = habits;
  const loadFailed = Boolean(loadError) && habits.habits.length === 0;
  useEffect(() => {
    if (!markDone || loading || !configured) return;
    const key = `${markDone.habitId}|${markDone.date}|${focusToken ?? 0}`;
    if (handledDone.current === key) return;
    handledDone.current = key;
    setHabitHash(null);
    const { habitId, date } = markDone;
    if (loadFailed) {
      setNotice({ kind: "failed", habitId, date });
      return;
    }
    void logDone(habitId, date).then((kind) => {
      // The note says it better than the raw error would.
      if (kind === "failed" || kind === "stale") clearError();
      setNotice({ kind, habitId, date });
    });
  }, [markDone, focusToken, loading, configured, loadFailed, logDone, clearError]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const open = useCallback((id: string) => setHabitHash(id), []);
  const back = useCallback(() => {
    if ((window.history.state as { habitDetail?: boolean } | null)?.habitDetail) window.history.back();
    else setHabitHash(null);
  }, []);

  const toggle = useCallback(
    (id: string) => {
      if (hint) {
        setHint(false);
        try {
          localStorage.setItem(ONBOARD_KEY, "seen");
        } catch {
          // A private window: the hint just shows again next time.
        }
      }
      void habits.toggleToday(id);
    },
    [habits, hint],
  );

  const save = async (input: HabitInput) => {
    if (sheet.habit) await habits.update(sheet.habit.id, input);
    else await habits.create(input);
  };

  const sheetEl = (
    <HabitSheet
      open={sheet.open}
      habit={sheet.habit}
      onClose={() => setSheet((s) => ({ ...s, open: false }))}
      onSave={save}
    />
  );

  // ---- A habit's own page ------------------------------------------
  if (focusHabit && selected) {
    return (
      <div className="page-content habits-view" ref={rootRef}>
        {snoozeNote && <p role="status">{snoozeNote}</p>}
        <HabitDetail
          habit={selected}
          summary={summaries.get(selected.id)!}
          today={habits.today}
          timezone={habits.timezone}
          onBack={back}
          onEdit={() => setSheet({ open: true, habit: selected })}
          onUpdate={(patch) => habits.update(selected.id, patch)}
          onRemove={async () => {
            await habits.remove(selected.id);
            back();
          }}
        />
        {sheetEl}
      </div>
    );
  }

  // ---- The list -----------------------------------------------------
  const onTarget = habits.habits.filter((h) => summaries.get(h.id)!.targetMet).length;
  const toGo = habits.habits.length - onTarget;

  return (
    <div className="page-content habits-view" ref={rootRef}>
        {snoozeNote && <p role="status">{snoozeNote}</p>}
      <header className="page-heading habits-heading">
        <div>
          <div className="eyebrow muted-eyebrow">HABITS</div>
          <h1>Build your rhythm.</h1>
          <p className="page-meta">
            {habits.loading
              ? "Loading…"
              : habits.habits.length
                ? toGo
                  ? `${toGo} to go · ${onTarget} on target`
                  : "Everything’s on target — nice"
                : "Small, repeatable, yours."}
          </p>
        </div>
        <button
          type="button"
          className="habits-add"
          onClick={() => setSheet({ open: true, habit: null })}
          disabled={!habits.configured}
          aria-label="New habit"
        >
          <Plus size={22} strokeWidth={2.4} />
        </button>
      </header>

      {!habits.configured && (
        <div className="data-banner" role="status">
          Habits need the backend configured — set VITE_API_URL.
        </div>
      )}
      {habits.pending > 0 && <div className="data-banner" role="status">{habits.pending} habit change(s) saved on this device, awaiting confirmation.</div>}
      {habits.needsReview > 0 && <div className="data-banner data-banner-error" role="alert">A habit change was refused and is retained for review. Past dates stay locked.</div>}
      {habits.savedAt && <div className="data-banner" role="status">Showing saved habits. Today’s completion can be saved locally; habit edits require a connection.</div>}
      {habits.error && (
        <div className="data-banner data-banner-error habits-banner" role="alert">
          <span>{habits.error}</span>
          <button type="button" onClick={habits.clearError} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {notice && (
        <DoneNote
          notice={notice}
          habit={byId.get(notice.habitId)}
          summary={summaries.get(notice.habitId)}
          today={habits.today}
          onDismiss={() => setNotice(null)}
        />
      )}
      {focusHabit && !selected && !habits.loading && (
        <div className="data-banner" role="status">
          That habit isn’t here any more — it may have been archived or deleted.
        </div>
      )}

      {habits.loading ? (
        <HabitsSkeleton />
      ) : habits.habits.length === 0 ? (
        <section className="habits-empty">
          <span className="habits-empty-mark" aria-hidden="true">
            <Plus size={26} />
          </span>
          <h2>Start your first habit</h2>
          <p>Pick something small. Swipe it done each day; the streak takes care of itself.</p>
          <button
            type="button"
            className="hsheet-save"
            onClick={() => setSheet({ open: true, habit: null })}
            disabled={!habits.configured}
          >
            New habit
          </button>
        </section>
      ) : (
        <>
          <nav className="habit-strip" aria-label="Your habits" data-no-tab-swipe="true">
            {habits.habits.map((h) => {
              const s = summaries.get(h.id)!;
              const Icon = habitIcon(h.icon);
              return (
                <button
                  key={h.id}
                  type="button"
                  className={`habit-orb ${s.doneToday ? "done" : ""} ${s.atRisk ? "risk" : ""}`}
                  data-accent={h.accent_color}
                  onClick={() => open(h.id)}
                  aria-label={`${h.title}${s.doneToday ? ", done today" : ""}. Open`}
                >
                  <span className="habit-orb-ring">
                    <Icon size={24} strokeWidth={1.9} />
                  </span>
                  <span className="habit-orb-label">{h.title}</span>
                </button>
              );
            })}
          </nav>

          <div className="habits-section-head">
            <span className="hkicker">Today</span>
            {hint && <span className="habits-hint">Swipe a habit either way to mark it done</span>}
          </div>

          <div className="habit-bars">
            {shown.length === 0 && (
              <p className="habits-clear">Everything’s on target for now — nothing owed today.</p>
            )}
            {shown.map((h, i) => {
              const s = summaries.get(h.id)!;
              const tier = habitTier(s);
              const prevTier = i ? habitTier(summaries.get(shown[i - 1].id)!) : null;
              // Sorted by the displayed order, so the divider moves with it.
              const firstOnTarget = tier === 2 && prevTier !== 2 && i > 0;
              return (
                <Fragment key={h.id}>
                  {firstOnTarget && (
                    <motion.div
                      layout={reduceMotion ? false : "position"}
                      className="habits-divider"
                      role="separator"
                    >
                      <span className="hkicker">On target</span>
                    </motion.div>
                  )}
                  <motion.div
                    layout={reduceMotion ? false : "position"}
                    transition={{ type: "spring", stiffness: 380, damping: 34 }}
                  >
                    <HabitSwipeBar
                      habit={h}
                      summary={s}
                      busy={habits.busy.has(h.id)}
                      onToggle={() => toggle(h.id)}
                      onOpen={() => open(h.id)}
                      nextDueLabel={dueLabel(s.nextDue, habits.today)}
                    />
                  </motion.div>
                </Fragment>
              );
            })}
          </div>

          {resting.length > 0 && (
            <button type="button" className="habits-resting" onClick={() => setRevealAll((v) => !v)}>
              {revealAll
                ? "Hide habits that are on target"
                : `${resting.length} on target ${resting.length === 1 ? "is" : "are"} resting · Show all`}
            </button>
          )}
        </>
      )}

      {sheetEl}
    </div>
  );
}

const NOTE_ICON: Record<MarkDoneResult, typeof Check> = {
  done: Check,
  pending: CloudOff,
  already: CheckCheck,
  stale: CalendarX2,
  missing: CircleSlash,
  failed: CloudOff,
};

/** The note after a notification's "Done": in the habit's colour when it counted. */
function DoneNote({
  notice,
  habit,
  summary,
  today,
  onDismiss,
}: {
  notice: { kind: MarkDoneResult; date: string };
  habit: HabitRow | undefined;
  summary: HabitSummary | undefined;
  today: string;
  onDismiss: () => void;
}) {
  const text = doneNoticeText(notice.kind, habit?.title, summary, notice.date, today);
  const Icon = NOTE_ICON[notice.kind];
  return (
    <div
      className={`habit-done-note${text.positive ? " positive" : ""}`}
      data-accent={habit?.accent_color ?? "none"}
      role="status"
      aria-live="polite"
    >
      <span className="habit-done-note-mark" aria-hidden="true">
        <Icon size={18} strokeWidth={text.positive ? 2.6 : 2} />
      </span>
      <span className="habit-done-note-text">
        <strong>{text.title}</strong>
        <span>{text.detail}</span>
      </span>
      <button type="button" className="habit-done-note-close" onClick={onDismiss} aria-label="Dismiss">
        <X size={16} strokeWidth={2.2} />
      </button>
    </div>
  );
}

function HabitsSkeleton() {
  return (
    <div className="habits-skeleton" aria-label="Loading habits">
      <div className="row">
        {Array.from({ length: 5 }, (_, i) => (
          <i key={i} className="orb" />
        ))}
      </div>
      {Array.from({ length: 3 }, (_, i) => (
        <i key={i} className="bar" />
      ))}
    </div>
  );
}
