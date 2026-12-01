/**
 * The habit engine — frequency, streaks, consistency and the today-lock.
 *
 * CANONICAL COPY. backend-render and backend-local do not import
 * `@mypro/shared`, so each carries a byte-identical copy of this file
 * (`src/habits/habit-engine.ts`); a test in each backend fails the moment the
 * copies drift. Edit here, then copy.
 *
 * Pure and dependency-free: dates are `YYYY-MM-DD` strings in the user's own
 * timezone, turned into whole day numbers for arithmetic, so nothing here
 * depends on the machine's clock or zone.
 *
 * Two cadence models:
 *
 *  - **Interval** (daily = 1, every N days, weekly = 7, custom N). A streak is
 *    a chain of completions where each follows the last within N days. It is
 *    alive while today is still inside the window opened by the latest one —
 *    so an every-3-days habit done on the 24th, 27th and 30th has a streak of
 *    3, and a 4-day gap starts a new chain.
 *  - **Weekdays** (custom: e.g. Mon/Wed/Fri). A streak is the run of scheduled
 *    days completed in a row. Today, if scheduled and not yet done, is pending
 *    rather than missed. Completions on unscheduled days neither help nor hurt.
 *  - **Weekly target** (`times_per_week`: e.g. 3× a week, any days). Weeks run
 *    Monday–Sunday in the user's zone. A streak is the run of weeks that hit
 *    the target; this week is pending until it does, and the week tracking
 *    began is never held against you (it may have started on a Saturday).
 *
 * Every habit can be marked on any day (one tick per day, today only); the
 * cadence decides what counts toward the streak and when the target is met.
 */

export type HabitFrequencyType = 'daily' | 'every_n_days' | 'weekly' | 'custom' | 'times_per_week';

/** What the engine needs to know about a habit. */
export interface HabitCadence {
  frequency_type: HabitFrequencyType;
  /** 1 daily, 7 weekly, N for every-N / custom-N. Ignored in weekday mode. */
  interval_days: number;
  /** Weekday indices 0 (Sun) – 6 (Sat). Non-empty + `custom` → weekday mode. */
  custom_days?: number[] | null;
  /** The local date tracking began (`YYYY-MM-DD`). Nothing before it is "missed". */
  start_date?: string | null;
  /** Completions wanted per Monday–Sunday week (1–7), for `times_per_week`. */
  weekly_target?: number | null;
}

export type CycleState = 'done' | 'missed' | 'pending' | 'none';

export interface HabitSummary {
  doneToday: boolean;
  /** Current streak, in cycles (days for a daily habit). */
  current: number;
  best: number;
  /** Today is a day the habit asks for, and it is not done yet. */
  dueToday: boolean;
  /**
   * The current period's target is met: done today (daily, weekdays), the
   * current window already satisfied (every N days), or this week's count
   * reached (times per week). Nothing more is owed right now.
   */
  targetMet: boolean;
  /** This week's tally, for a weekly-target habit; null otherwise. */
  week: { done: number; target: number } | null;
  /** The streak ends tonight unless today is done. */
  atRisk: boolean;
  /** The next date it is due (today when due today), or null for none. */
  nextDue: string | null;
  /** % of scheduled windows completed over the last 30 days; null if none yet. */
  consistency30: number | null;
  /** The same, month to date — the bar on the habit card. */
  monthPct: number | null;
  /** The last seven cycles, oldest first. */
  cycles: CycleState[];
  /** Word for one cycle: day · week · cycle · session. */
  unit: string;
}

const DAY_MS = 86_400_000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** How far back any walk may go — ten years of history is plenty. */
const MAX_WALK_DAYS = 3_660;

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = ISO_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Whole days since the epoch for a `YYYY-MM-DD`. */
export function dayNumber(iso: string): number {
  const m = ISO_RE.exec(iso);
  if (!m) return NaN;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
}

export function isoFromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  return isoFromDay(dayNumber(iso) + days);
}

/** 0 (Sun) – 6 (Sat). */
export function weekdayOf(iso: string): number {
  return new Date(dayNumber(iso) * DAY_MS).getUTCDay();
}

function zoneParts(now: Date, timeZone: string): Record<string, string> {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
  } catch {
    // An unknown zone must not break habits: fall back to UTC.
    return zoneParts(now, 'UTC');
  }
  const out: Record<string, string> = {};
  for (const p of parts) out[p.type] = p.value;
  return out;
}

/** The user's calendar date right now (`YYYY-MM-DD`) in `timeZone`. */
export function localDate(now: Date, timeZone: string): string {
  const p = zoneParts(now, timeZone || 'UTC');
  return `${p.year}-${p.month}-${p.day}`;
}

/** The user's wall-clock time right now (`HH:mm`) in `timeZone`. */
export function localTime(now: Date, timeZone: string): string {
  const p = zoneParts(now, timeZone || 'UTC');
  // Some runtimes report midnight as hour 24.
  const hour = String(Number(p.hour) % 24).padStart(2, '0');
  return `${hour}:${p.minute}`;
}

/** `HH:mm[:ss]` → `HH:mm`, or null when it is not a time. */
export function normalizeTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(value.trim());
  return m ? `${m[1]}:${m[2]}` : null;
}

/* ------------------------------------------------------------------ */
/* Cadence                                                             */
/* ------------------------------------------------------------------ */

type Mode =
  | { kind: 'interval'; n: number }
  | { kind: 'weekdays'; days: Set<number> }
  | { kind: 'weekly'; target: number };

export function cadenceMode(c: HabitCadence): Mode {
  if (c.frequency_type === 'times_per_week') {
    const target = Math.floor(Number(c.weekly_target));
    return { kind: 'weekly', target: Number.isFinite(target) ? Math.min(7, Math.max(1, target)) : 1 };
  }
  const days = (c.custom_days ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  if (c.frequency_type === 'custom' && days.length) {
    // Every day of the week is just daily.
    if (new Set(days).size === 7) return { kind: 'interval', n: 1 };
    return { kind: 'weekdays', days: new Set(days) };
  }
  if (c.frequency_type === 'daily') return { kind: 'interval', n: 1 };
  if (c.frequency_type === 'weekly') return { kind: 'interval', n: 7 };
  const n = Math.floor(Number(c.interval_days));
  return { kind: 'interval', n: Number.isFinite(n) && n >= 1 ? Math.min(n, 365) : 1 };
}

/** "Daily", "Every 3 days", "Weekly", "Mon · Wed · Fri". */
export function frequencyLabel(c: HabitCadence): string {
  const mode = cadenceMode(c);
  if (mode.kind === 'weekly') return mode.target === 7 ? '7× a week' : `${mode.target}× a week`;
  if (mode.kind === 'weekdays') {
    return [...mode.days]
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)) // Monday first
      .map((d) => WEEKDAY_SHORT[d])
      .join(' · ');
  }
  if (mode.n === 1) return 'Daily';
  if (mode.n === 7) return 'Weekly';
  return `Every ${mode.n} days`;
}

export function streakUnit(c: HabitCadence): string {
  const mode = cadenceMode(c);
  if (mode.kind === 'weekly') return 'week';
  if (mode.kind === 'weekdays') return 'session';
  if (mode.n === 1) return 'day';
  if (mode.n === 7) return 'week';
  return 'cycle';
}

/** Sorted, de-duplicated, valid dates no later than `today`. */
function cleanDates(dates: Iterable<string>, today: string): number[] {
  const t = dayNumber(today);
  const set = new Set<number>();
  for (const d of dates) {
    if (!isIsoDate(d)) continue;
    const n = dayNumber(d);
    if (n <= t) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

/** The Monday (day number) of the week holding `day`. */
export function weekStartDay(day: number): number {
  return day - ((new Date(day * DAY_MS).getUTCDay() + 6) % 7);
}

/** Completions per week, keyed by the week's Monday. */
function weekCounts(days: number[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const d of days) {
    const w = weekStartDay(d);
    out.set(w, (out.get(w) ?? 0) + 1);
  }
  return out;
}

function startDay(c: HabitCadence, days: number[], today: number): number {
  const fromStart = c.start_date && isIsoDate(c.start_date) ? dayNumber(c.start_date) : today;
  const first = days.length ? days[0] : today;
  return Math.max(today - MAX_WALK_DAYS, Math.min(fromStart, first, today));
}

/* ------------------------------------------------------------------ */
/* Streaks                                                             */
/* ------------------------------------------------------------------ */

export function computeStreaks(
  c: HabitCadence,
  dates: Iterable<string>,
  today: string,
): { current: number; best: number } {
  const t = dayNumber(today);
  const days = cleanDates(dates, today);
  if (!days.length) return { current: 0, best: 0 };
  const mode = cadenceMode(c);

  if (mode.kind === 'interval') {
    let run = 0;
    let best = 0;
    for (let i = 0; i < days.length; i++) {
      run = i > 0 && days[i] - days[i - 1] <= mode.n ? run + 1 : 1;
      best = Math.max(best, run);
    }
    const alive = t - days[days.length - 1] <= mode.n;
    return { current: alive ? run : 0, best };
  }

  if (mode.kind === 'weekly') {
    const counts = weekCounts(days);
    const firstWeek = weekStartDay(startDay(c, days, t));
    const thisWeek = weekStartDay(t);
    let run = 0;
    let best = 0;
    for (let w = firstWeek; w <= thisWeek; w += 7) {
      if ((counts.get(w) ?? 0) >= mode.target) {
        run++;
        best = Math.max(best, run);
      } else if (w !== thisWeek && w !== firstWeek) {
        run = 0; // a whole week passed short of the target
      }
    }
    return { current: run, best };
  }

  // Weekday mode: walk the scheduled days from the start to today.
  const done = new Set(days);
  const start = startDay(c, days, t);
  let run = 0;
  let best = 0;
  for (let d = start; d <= t; d++) {
    if (!mode.days.has(new Date(d * DAY_MS).getUTCDay())) continue;
    if (done.has(d)) {
      run++;
      best = Math.max(best, run);
    } else if (d !== t) {
      run = 0; // a scheduled day passed undone; today is still pending
    }
  }
  return { current: run, best };
}

/* ------------------------------------------------------------------ */
/* Windows: consistency and the rolling seven                          */
/* ------------------------------------------------------------------ */

/**
 * The scheduled windows ending today, newest first, as inclusive day ranges.
 * Interval mode: back-to-back blocks of N days ending today. Weekday mode:
 * each scheduled day.
 */
function windowsBack(mode: Mode, today: number, count: number): [number, number][] {
  const out: [number, number][] = [];
  if (mode.kind === 'weekly') {
    const thisWeek = weekStartDay(today);
    for (let k = 0; k < count; k++) out.push([thisWeek - 7 * k, thisWeek - 7 * k + 6]);
    return out;
  }
  if (mode.kind === 'interval') {
    for (let k = 0; k < count; k++) {
      const end = today - k * mode.n;
      out.push([end - mode.n + 1, end]);
    }
    return out;
  }
  for (let d = today; out.length < count && today - d <= MAX_WALK_DAYS; d--) {
    if (mode.days.has(new Date(d * DAY_MS).getUTCDay())) out.push([d, d]);
  }
  return out;
}

function windowState(
  win: [number, number],
  done: number[],
  today: number,
  start: number,
  need = 1,
): CycleState {
  if (win[1] < start) return 'none';
  const hits = done.filter((d) => d >= win[0] && d <= win[1]).length;
  if (hits >= need) return 'done';
  // The window holding today is still open.
  if (win[1] >= today) return 'pending';
  // A weekly target is never held against the week tracking began in.
  return need > 1 && win[0] < start ? 'none' : 'missed';
}

const needOf = (mode: Mode) => (mode.kind === 'weekly' ? mode.target : 1);

/**
 * % of scheduled windows completed between `from` and today. An open window
 * counts only once it is done — today never drags the score down.
 */
export function consistency(
  c: HabitCadence,
  dates: Iterable<string>,
  today: string,
  from: string,
): number | null {
  const t = dayNumber(today);
  const days = cleanDates(dates, today);
  const start = Math.max(dayNumber(from), startDay(c, days, t));
  const mode = cadenceMode(c);
  let total = 0;
  let hit = 0;
  for (const win of windowsBack(mode, t, MAX_WALK_DAYS)) {
    if (win[1] < start) break;
    // A week is judged whole (its count can't be clipped); other windows are
    // clipped to the range so a habit started mid-window is treated fairly.
    const clipped: [number, number] =
      mode.kind === 'weekly' ? win : [Math.max(win[0], start), win[1]];
    const state = windowState(clipped, days, t, start, needOf(mode));
    if (state === 'pending' || state === 'none') continue;
    total++;
    if (state === 'done') hit++;
  }
  return total ? Math.round((hit / total) * 100) : null;
}

export function recentCycles(
  c: HabitCadence,
  dates: Iterable<string>,
  today: string,
  count = 7,
): CycleState[] {
  const t = dayNumber(today);
  const days = cleanDates(dates, today);
  const start = startDay(c, days, t);
  const mode = cadenceMode(c);
  return windowsBack(mode, t, count)
    .map((win) => windowState(win, days, t, start, needOf(mode)))
    .reverse();
}

/* ------------------------------------------------------------------ */
/* Due-ness                                                            */
/* ------------------------------------------------------------------ */

export function nextDueDate(
  c: HabitCadence,
  dates: Iterable<string>,
  today: string,
): string | null {
  const t = dayNumber(today);
  const days = cleanDates(dates, today);
  const doneToday = days[days.length - 1] === t;
  const mode = cadenceMode(c);
  if (mode.kind === 'weekly') {
    const thisWeek = weekStartDay(t);
    const count = days.filter((d) => d >= thisWeek).length;
    if (count >= mode.target) return isoFromDay(thisWeek + 7); // met: next week
    return isoFromDay(doneToday ? t + 1 : t);
  }
  if (mode.kind === 'interval') {
    if (!days.length) return today;
    const due = days[days.length - 1] + mode.n;
    return isoFromDay(Math.max(due, doneToday ? t + 1 : t));
  }
  for (let d = doneToday ? t + 1 : t; d <= t + 7; d++) {
    if (mode.days.has(new Date(d * DAY_MS).getUTCDay())) return isoFromDay(d);
  }
  return null;
}

/** Whether today is a day the habit asks for and it is not done yet. */
export function isDueToday(c: HabitCadence, dates: Iterable<string>, today: string): boolean {
  return nextDueDate(c, dates, today) === today;
}

/* ------------------------------------------------------------------ */
/* Everything at once                                                  */
/* ------------------------------------------------------------------ */

export function summarizeHabit(
  c: HabitCadence,
  dates: readonly string[],
  today: string,
): HabitSummary {
  const t = dayNumber(today);
  const days = cleanDates(dates, today);
  const doneToday = days[days.length - 1] === t;
  const { current, best } = computeStreaks(c, dates, today);
  const nextDue = nextDueDate(c, dates, today);
  const dueToday = nextDue === today;
  const mode = cadenceMode(c);

  let week: HabitSummary['week'] = null;
  if (mode.kind === 'weekly') {
    const thisWeek = weekStartDay(t);
    week = { done: days.filter((d) => d >= thisWeek).length, target: mode.target };
  }

  // At risk: a live streak that ends unless today is done.
  let atRisk = false;
  if (!doneToday && current > 0) {
    if (mode.kind === 'interval') atRisk = t - days[days.length - 1] === mode.n;
    else if (mode.kind === 'weekdays') atRisk = mode.days.has(new Date(t * DAY_MS).getUTCDay());
    else if (week) {
      // Every remaining day of the week, today included, is now needed.
      const daysLeft = weekStartDay(t) + 7 - t;
      const short = week.target - week.done;
      atRisk = short > 0 && short >= daysLeft;
    }
  }

  const targetMet = week ? week.done >= week.target : doneToday || !dueToday;

  const monthStart = `${today.slice(0, 8)}01`;
  return {
    doneToday,
    current,
    best,
    dueToday,
    targetMet,
    week,
    atRisk,
    nextDue,
    consistency30: consistency(c, dates, today, addDays(today, -29)),
    monthPct: consistency(c, dates, today, monthStart),
    cycles: recentCycles(c, dates, today, 7),
    unit: streakUnit(c),
  };
}
