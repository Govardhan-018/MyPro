import { LocalAiAnswer } from "../settings/LocalAiAnswer";
import { inShell as localAiShell, shellVersion as localAiShellVersion } from "../../lib/shell";
/**
 * One habit: the streak (Strava-style), a coach line from the lightest model,
 * the month with every completed day circled, and the habit's own reminder.
 *
 * Read-only history by design: nothing on this page can change a past day.
 * The calendar cells are not buttons, and the only write to the history is
 * the today-only swipe on the Habits list.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Flame,
  Pencil,
  MessageCircle as Sparkles,
  Trash,
  Trophy,
} from "lucide-react";
import {
  dayNumber, nextHabitAlarm,
  frequencyLabel,
  type CycleState,
  type HabitInput,
  type HabitInsight,
  type HabitRow,
  type HabitSummary,
} from "@mypro/shared";
import { api } from "../../lib/api";
import { habitIcon, WEEK_ORDER } from "./habitStyle";
import { ReminderControl } from "./ReminderControl";
import { dueLabel } from "./dates";

/** Coach lines already fetched this session, by the same key the server caches on. */
const insightMemo = new Map<string, HabitInsight>();

const plural = (n: number, unit: string) => `${unit}${n === 1 ? "" : "s"}`;

export function HabitDetail({
  habit,
  summary,
  today,
  timezone,
  onBack,
  onEdit,
  onUpdate,
  onRemove,
}: {
  habit: HabitRow;
  summary: HabitSummary;
  today: string;
  timezone: string;
  onBack: () => void;
  onEdit: () => void;
  onUpdate: (patch: Partial<HabitInput>) => Promise<unknown>;
  onRemove: () => Promise<void>;
}) {
  const Icon = habitIcon(habit.icon);
  const [localCoach, setLocalCoach] = useState(false);

  return (
    <div className="hdetail" data-accent={habit.accent_color}>
      <header className="hdetail-head">
        <button type="button" className="hdetail-back" onClick={onBack} aria-label="Back to habits">
          <ChevronLeft size={20} />
          <span>Habits</span>
        </button>
        <HabitMenu onEdit={onEdit} onArchive={() => onUpdate({ archived: true })} onRemove={onRemove} />
      </header>

      <div className="hdetail-title">
        <span className="hdetail-badge">
          <Icon size={26} strokeWidth={1.9} />
        </span>
        <div>
          <h1>{habit.title}</h1>
          <p>
            <span className="hb-pill">{frequencyLabel(habit)}</span>
            <span className="hdetail-since">since {shortDate(habit.start_date)}</span>
          </p>
        </div>
      </div>

      <StreakCard summary={summary} today={today} />
      <CoachLine habitId={habit.id} cacheKey={`${habit.id}|${today}|${summary.current}|${habit.logs.length}`} />
      {localAiShell && Number(localAiShellVersion) >= 1.6 && <button className="settings-inline-action" onClick={() => setLocalCoach(v => !v)}>{localCoach ? 'Close local coach' : 'Coach on device'}</button>}
      {localCoach && <LocalAiAnswer key={habit.id} task="habit" input={JSON.stringify({ cycleUnit: summary.unit, current: summary.current, best: summary.best, doneToday: summary.doneToday, dueToday: summary.dueToday, targetMet: summary.targetMet, consistency30: summary.consistency30, week: summary.week, atRisk: summary.atRisk, nextDue: summary.nextDue })} onClose={() => setLocalCoach(false)} />}
      <MonthCalendar logs={habit.logs} today={today} startDate={habit.start_date} />
      <ReminderCard habit={habit} timezone={timezone} onUpdate={onUpdate} />
    </div>
  );
}

/* ------------------------------------------------------------------ */

function StreakCard({ summary, today }: { summary: HabitSummary; today: string }) {
  const unit = summary.unit;
  const status = summary.week
    ? `${summary.week.done}/${summary.week.target}`
    : summary.doneToday
      ? "Done"
      : summary.dueToday
        ? "Due"
        : (dueLabel(summary.nextDue, today) ?? "—");
  return (
    <section className={`hstreak ${summary.current ? "live" : ""}`} aria-label="Streak">
      <div className="hstreak-main">
        <span className="hstreak-flame" aria-hidden="true">
          <Flame size={30} strokeWidth={2.2} />
        </span>
        <div className="hstreak-now">
          <span className="hkicker">Current streak</span>
          <div className="hstreak-num">
            <b>{summary.current}</b>
            <span>{plural(summary.current, unit)}</span>
          </div>
          {summary.atRisk && (
            <span className="hstreak-risk">
              {summary.week ? "Every day left this week counts" : "Ends tonight — do it today"}
            </span>
          )}
        </div>
      </div>

      <dl className="hstreak-stats">
        <div>
          <dt className="hkicker">
            <Trophy size={11} /> Best
          </dt>
          <dd>
            {summary.best}
            <small>{plural(summary.best, unit)}</small>
          </dd>
        </div>
        <div>
          <dt className="hkicker">30-day</dt>
          <dd>
            {summary.consistency30 === null ? "—" : summary.consistency30}
            {summary.consistency30 !== null && <small>%</small>}
          </dd>
        </div>
        <div>
          <dt className="hkicker">{summary.week ? "This week" : "Today"}</dt>
          <dd className="hstreak-today">{status}</dd>
        </div>
      </dl>

      <div className="hstreak-cycles">
        <span className="hkicker">Last 7 {plural(7, unit)}</span>
        <ol>
          {summary.cycles.map((state, i) => (
            <li key={i} className={`cyc ${state}`} title={cycleTitle(state)}>
              <span className="sr-only">{cycleTitle(state)}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function cycleTitle(state: CycleState) {
  return { done: "Done", missed: "Missed", pending: "Open — today counts", none: "Before tracking" }[state];
}

/* ------------------------------------------------------------------ */

function CoachLine({ habitId, cacheKey }: { habitId: string; cacheKey: string }) {
  const [insight, setInsight] = useState<HabitInsight | null>(() => insightMemo.get(cacheKey) ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const memo = insightMemo.get(cacheKey);
    if (memo) {
      setInsight(memo);
      return;
    }
    let live = true;
    setFailed(false);
    api.habits
      .insight(habitId)
      .then((res) => {
        if (!live) return;
        // A fallback is shown but not remembered, so the real line replaces it.
        if (res.source === "ai") insightMemo.set(cacheKey, res);
        setInsight(res);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [habitId, cacheKey]);

  return (
    <section className="hcoach" aria-live="polite" aria-label="Coach">
      <span className="hcoach-mark" aria-hidden="true">
        <Sparkles size={15} />
      </span>
      <div className="hcoach-body">
        <span className="hkicker">Coach</span>
        {insight ? (
          <p>{insight.text}</p>
        ) : failed ? (
          <p className="muted">Your coach is offline right now — the streak above is still exact.</p>
        ) : (
          <div className="hcoach-skeleton" aria-label="Thinking">
            <i />
            <i />
          </div>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEK_HEAD = ["M", "T", "W", "T", "F", "S", "S"];

function MonthCalendar({ logs, today, startDate }: { logs: string[]; today: string; startDate: string }) {
  const thisMonth = today.slice(0, 7);
  const firstMonth = [startDate, logs[0] ?? startDate].sort()[0].slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  useEffect(() => setMonth(thisMonth), [thisMonth]);

  const done = useMemo(() => new Set(logs), [logs]);
  const [y, m] = month.split("-").map(Number);
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstWeekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const lead = WEEK_ORDER.indexOf(firstWeekday);
  const tNum = dayNumber(today);
  const startNum = dayNumber(startDate);
  let count = 0;

  const cells: { iso: string; d: number }[] = [];
  for (let d = 1; d <= daysIn; d++) {
    const iso = `${month}-${String(d).padStart(2, "0")}`;
    if (done.has(iso)) count++;
    cells.push({ iso, d });
  }

  const shift = (delta: number) => {
    const date = new Date(Date.UTC(y, m - 1 + delta, 1));
    setMonth(date.toISOString().slice(0, 7));
  };

  return (
    <section className="hcal" aria-label="Completion calendar">
      <header className="hcal-head">
        <div>
          <span className="hkicker">Calendar</span>
          <h2>
            {MONTHS[m - 1]} <span>{y}</span>
          </h2>
        </div>
        <span className="hcal-count">{count} done</span>
        <div className="hcal-nav">
          <button type="button" onClick={() => shift(-1)} disabled={month <= firstMonth} aria-label="Previous month">
            <ChevronLeft size={18} />
          </button>
          <button type="button" onClick={() => shift(1)} disabled={month >= thisMonth} aria-label="Next month">
            <ChevronRight size={18} />
          </button>
        </div>
      </header>

      <div className="hcal-grid" role="grid" aria-readonly="true">
        {WEEK_HEAD.map((d, i) => (
          <span key={`h${i}`} className="hcal-wd" aria-hidden="true">
            {d}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <span key={`b${i}`} className="hcal-blank" aria-hidden="true" />
        ))}
        {cells.map(({ iso, d }) => {
          const n = dayNumber(iso);
          const cls = [
            "hcal-day",
            done.has(iso) ? "done" : "",
            n === tNum ? "today" : "",
            n > tNum ? "future" : "",
            n < startNum && !done.has(iso) ? "before" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <span
              key={iso}
              role="gridcell"
              className={cls}
              aria-label={`${d} ${MONTHS[m - 1]}${done.has(iso) ? ", done" : ""}${n === tNum ? ", today" : ""}`}
            >
              <span>{d}</span>
            </span>
          );
        })}
      </div>
      <p className="hcal-foot">Past days are locked — only today can change, from the Habits list.</p>
    </section>
  );
}

/* ------------------------------------------------------------------ */

function ReminderCard({
  habit, timezone,
  onUpdate,
}: {
  habit: HabitRow;
  timezone: string;
  onUpdate: (patch: Partial<HabitInput>) => Promise<unknown>;
}) {
  const [enabled, setEnabled] = useState(habit.reminder_enabled);
  const [time, setTime] = useState(habit.reminder_time ?? "08:00");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const timer = useRef<number>(undefined);

  useEffect(() => {
    setEnabled(habit.reminder_enabled);
    setTime(habit.reminder_time ?? "08:00");
  }, [habit.reminder_enabled, habit.reminder_time]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const commit = async (nextEnabled: boolean, nextTime: string) => {
    setEnabled(nextEnabled);
    setTime(nextTime);
    setState("saving");
    try {
      await onUpdate({ reminder_enabled: nextEnabled, reminder_time: nextTime });
      setState("saved");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setState("idle"), 1600);
    } catch {
      setEnabled(habit.reminder_enabled);
      setTime(habit.reminder_time ?? "08:00");
      setState("error");
    }
  };

  const next = nextHabitAlarm({...habit,reminder_enabled:enabled,reminder_time:time},timezone,new Date());
  return (
    <section className="hremcard" aria-label="Habit reminder">
      <header>
        <span className="hkicker">Habit reminder</span>
        <span className={`hremcard-state ${state}`} aria-live="polite">
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state === "error" ? "Couldn’t save" : ""}
        </span>
      </header>
      <ReminderControl
        enabled={enabled}
        timezone={timezone}
        next={next ? new Date(next.at).toLocaleString(undefined,{timeZone:timezone, dateStyle:"medium",timeStyle:"short"}) + " ("+timezone+")" : null}
        time={time}
        disabled={state === "saving"}
        onEnabled={(v) => void commit(v, time)}
        onTime={(v) => void commit(enabled, v)}
      />
      <p className="hremcard-note">Only on days it’s due. Habit nudges never appear on your Calendar.</p>
    </section>
  );
}

/* ------------------------------------------------------------------ */

function HabitMenu({
  onEdit,
  onArchive,
  onRemove,
}: {
  onEdit: () => void;
  onArchive: () => Promise<unknown>;
  onRemove: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) {
        setOpen(false);
        setConfirm(false);
      }
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      setOpen(false);
      setConfirm(false);
    }
  };

  return (
    <div className="hmenu" ref={ref}>
      <button
        type="button"
        className="hmenu-button"
        aria-label="Habit options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Ellipsis size={20} />
      </button>
      {open && (
        <div className="hmenu-list" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onEdit();
            }}
          >
            <Pencil size={16} /> Edit habit
          </button>
          <button type="button" role="menuitem" disabled={busy} onClick={() => void run(onArchive)}>
            <Archive size={16} /> Archive
          </button>
          <button
            type="button"
            role="menuitem"
            className="danger"
            disabled={busy}
            onClick={() => (confirm ? void run(onRemove) : setConfirm(true))}
          >
            <Trash size={16} /> {confirm ? "Tap again to delete" : "Delete"}
          </button>
        </div>
      )}
    </div>
  );
}

function shortDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
}
