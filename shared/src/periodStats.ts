/**
 * This week / this month on the Library's progress card — the same four
 * numbers as "overall" (opened, finished, pages, listened), counted inside a
 * calendar period and set against the one before it.
 *
 * Pure: sessions + items + a clock + a time zone in, totals out. Reading uses
 * the exact page and minute rules of `readingSittings`, so the week view and
 * the streak can never disagree about what a page is.
 *
 *  - Weeks run Monday to Sunday; months are calendar months.
 *  - "Finished" in a period means a session in it reached the last page (or
 *    the end of an episode). The library stores no finish date, so this is
 *    the honest way to place one; something marked done by hand without
 *    reading to the end counts under "overall" only.
 *  - Listening is time actually playing (one session = play → pause),
 *    capped like reading so a player left running overnight is not 9 hours.
 */
import {
  SESSION_CAP_MIN,
  SESSION_MIN_SECONDS,
  addDays,
  dayKey,
  readingSittings,
  type ReadingSessionRow,
} from './readingStats';

export type StatsPeriod = 'week' | 'month';

export interface ListeningSessionRow {
  playback_source?: "youtube" | "rss" | null;
  playback_source_id?: string | null;
  library_item_id: string;
  started_at: string;
  ended_at?: string | null;
  start_seconds?: number | null;
  end_seconds?: number | null;
}

export interface PeriodItem {
  id: string;
  kind: 'book' | 'podcast' | 'other';
  totalPages?: number;
  durationSeconds?: number;
}

export interface PeriodTotals {
  /** Distinct books and episodes you spent time in. */
  opened: number;
  /** Distinct books and episodes you reached the end of. */
  finished: number;
  pages: number;
  listenedSeconds: number;
  readMinutes: number;
  /** Days with any reading or listening. */
  activeDays: number;
}

export interface PeriodStats {
  period: StatsPeriod;
  /** YYYY-MM-DD, inclusive. `end` is the period's last day, not today. */
  start: string;
  end: string;
  /** Days of this period so far, today included. */
  elapsedDays: number;
  /** Days in the whole period (7, or 28–31). */
  lengthDays: number;
  current: PeriodTotals;
  previous: PeriodTotals;
  previousStart: string;
  previousEnd: string;
}

/** An episode this close to its end is finished (outros, end cards). */
export const FINISH_SLACK_SECONDS = 30;

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** The calendar period containing `today`, and the one before it. */
export function periodRange(period: StatsPeriod, today: string) {
  if (period === 'week') {
    const [y, m, d] = today.split('-').map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
    const start = addDays(today, -((weekday + 6) % 7));
    return {
      start,
      end: addDays(start, 6),
      previousStart: addDays(start, -7),
      previousEnd: addDays(start, -1),
    };
  }
  const start = `${today.slice(0, 7)}-01`;
  const [y, m] = today.split('-').map(Number);
  const nextMonth = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const end = addDays(nextMonth, -1);
  const previousEnd = addDays(start, -1);
  return { start, end, previousStart: `${previousEnd.slice(0, 7)}-01`, previousEnd };
}

function emptyTotals(): PeriodTotals {
  return { opened: 0, finished: 0, pages: 0, listenedSeconds: 0, readMinutes: 0, activeDays: 0 };
}

export function computePeriodStats(
  reading: readonly ReadingSessionRow[],
  listening: readonly ListeningSessionRow[],
  items: readonly PeriodItem[],
  options: { period: StatsPeriod; now?: Date; timeZone?: string },
): PeriodStats {
  const now = options.now ?? new Date();
  const tz = options.timeZone;
  const today = dayKey(now, tz);
  const range = periodRange(options.period, today);
  const byId = new Map(items.map((item) => [item.id, item]));

  const buckets = {
    current: { from: range.start, to: today },
    previous: { from: range.previousStart, to: range.previousEnd },
  };
  type Acc = { totals: PeriodTotals; opened: Set<string>; finished: Set<string>; days: Set<string> };
  const acc: Record<keyof typeof buckets, Acc> = {
    current: { totals: emptyTotals(), opened: new Set(), finished: new Set(), days: new Set() },
    previous: { totals: emptyTotals(), opened: new Set(), finished: new Set(), days: new Set() },
  };
  const bucketOf = (day: string): Acc | null => {
    for (const key of ['current', 'previous'] as const) {
      const { from, to } = buckets[key];
      if (day >= from && day <= to) return acc[key];
    }
    return null;
  };

  for (const sitting of readingSittings(reading, tz)) {
    const into = bucketOf(sitting.day);
    if (!into) continue;
    into.totals.pages += sitting.pages;
    into.totals.readMinutes += sitting.minutes;
    const counted = sitting.minutes >= 1 || sitting.pages > 0;
    if (counted) {
      into.opened.add(sitting.itemId);
      into.days.add(sitting.day);
    }
    const total = byId.get(sitting.itemId)?.totalPages ?? 0;
    if (total > 0 && sitting.endPage !== null && sitting.endPage >= total) into.finished.add(sitting.itemId);
  }

  for (const s of listening) {
    const start = Date.parse(s.started_at);
    const end = s.ended_at ? Date.parse(s.ended_at) : NaN;
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) continue;
    const seconds = (end - start) / 1000;
    if (seconds < SESSION_MIN_SECONDS) continue;
    const day = dayKey(new Date(start), tz);
    const into = bucketOf(day);
    if (!into) continue;
    into.totals.listenedSeconds += Math.min(seconds, SESSION_CAP_MIN * 60);
    into.opened.add(s.library_item_id);
    if (seconds >= 60) into.days.add(day);
    const duration = byId.get(s.library_item_id)?.durationSeconds ?? 0;
    if (
      duration > 0 &&
      typeof s.end_seconds === 'number' &&
      s.end_seconds >= duration - FINISH_SLACK_SECONDS
    ) {
      into.finished.add(s.library_item_id);
    }
  }

  const finish = (a: Acc): PeriodTotals => ({
    ...a.totals,
    readMinutes: Math.round(a.totals.readMinutes),
    listenedSeconds: Math.round(a.totals.listenedSeconds),
    opened: a.opened.size,
    finished: a.finished.size,
    activeDays: a.days.size,
  });

  return {
    period: options.period,
    start: range.start,
    end: range.end,
    elapsedDays: daysBetween(range.start, today) + 1,
    lengthDays: daysBetween(range.start, range.end) + 1,
    current: finish(acc.current),
    previous: finish(acc.previous),
    previousStart: range.previousStart,
    previousEnd: range.previousEnd,
  };
}

/** How far this period has come against the last one, 0–1, for a ring. */
export function ringAgainst(current: number, previous: number): number {
  if (current <= 0) return 0;
  if (previous <= 0) return 1;
  return Math.min(1, current / previous);
}
