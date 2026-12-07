/**
 * Reading stats (Phase 14.4), from the `reading_sessions` the reader has
 * always recorded. Pure: sessions + books + a clock + a time zone in, numbers
 * out — so the web and the app agree, and the maths is tested without a DOM.
 *
 * Honest by construction:
 *  - A session is the time the reader was open, so one left open overnight is
 *    capped (SESSION_CAP_MIN) and a few-second open/close is ignored.
 *  - Pages need a start and an end. Older sessions only carry `end_page`, so a
 *    session's start falls back to the previous session's end in the same book.
 *  - No pace, no finish date: with under two reading days on a book there is
 *    not enough to project from, and saying so beats a made-up date.
 */

export interface ReadingSessionRow {
  library_item_id: string;
  started_at: string;
  ended_at?: string | null;
  start_page?: number | null;
  end_page?: number | null;
}

export interface StatsBook {
  id: string;
  title: string;
  currentPage?: number;
  totalPages?: number;
  /** Finished books get no projection. */
  completed?: boolean;
}

export interface DayStat {
  /** YYYY-MM-DD in the stats' time zone. */
  date: string;
  minutes: number;
  pages: number;
}

export interface BookPace {
  id: string;
  title: string;
  pagesPerDay: number;
  pagesLeft: number;
  daysLeft: number;
  /** YYYY-MM-DD. */
  finishDate: string;
}

export interface ReadingStats {
  todayMinutes: number;
  /** The last seven days, today included. */
  weekMinutes: number;
  weekPages: number;
  /** Consecutive reading days ending today — or yesterday, while today is still open. */
  streak: number;
  /** True when the streak counts up to yesterday and today has no reading yet. */
  streakAtRisk: boolean;
  longestStreak: number;
  /** Oldest first, ending today; `dailyDays` long. */
  daily: DayStat[];
  /** Books you are reading, soonest finish first. */
  paces: BookPace[];
  /** Days with any reading in the window the sessions cover. */
  readingDays: number;
}

/** A sitting longer than this is the reader left open, not three hours of reading. */
export const SESSION_CAP_MIN = 180;
/** Shorter than this is opening a book to look something up. */
export const SESSION_MIN_SECONDS = 20;
/** The pace looks back this far. */
export const PACE_WINDOW_DAYS = 14;

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` for an instant in a time zone. */
export function dayKey(at: Date, timeZone?: string): string {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** The calendar day `n` days after `key` (negative for before). */
export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** One reading session, as the stats count it. */
export interface Sitting {
  itemId: string;
  /** The day it started, in the stats' time zone. */
  day: string;
  /** Pages read in it (0 when unknown or a skip back). */
  pages: number;
  /** Minutes, capped; 0 for one too short (or too broken) to count. */
  minutes: number;
  endPage: number | null;
}

/**
 * Every session as a sitting, oldest first — the single place the page and
 * minute rules live, shared by the streak/pace stats and the week/month view.
 */
export function readingSittings(sessions: readonly ReadingSessionRow[], timeZone?: string): Sitting[] {
  const lastEnd = new Map<string, number>();
  const ordered = [...sessions]
    .filter((s) => !Number.isNaN(Date.parse(s.started_at)))
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));

  return ordered.map((s) => {
    const start = Date.parse(s.started_at);
    const end = s.ended_at ? Date.parse(s.ended_at) : NaN;
    const day = dayKey(new Date(start), timeZone);

    // Pages first: even a short visit moves the place you are at.
    let pages = 0;
    const endPage = typeof s.end_page === 'number' ? s.end_page : null;
    const startPage =
      typeof s.start_page === 'number' ? s.start_page : (lastEnd.get(s.library_item_id) ?? null);
    if (endPage !== null) {
      if (startPage !== null && endPage > startPage) {
        // A jump of hundreds of pages in one sitting is a skip ahead, not reading.
        const seconds = Number.isNaN(end) ? 0 : (end - start) / 1000;
        const plausible = Math.max(5, Math.ceil(seconds / 20));
        pages = Math.min(endPage - startPage, plausible);
      }
      lastEnd.set(s.library_item_id, endPage);
    }

    let minutes = 0;
    if (!Number.isNaN(end) && end > start) {
      const seconds = (end - start) / 1000;
      if (seconds >= SESSION_MIN_SECONDS) minutes = Math.min(seconds / 60, SESSION_CAP_MIN);
    }
    return { itemId: s.library_item_id, day, pages, minutes, endPage };
  });
}

export function computeReadingStats(
  sessions: readonly ReadingSessionRow[],
  books: readonly StatsBook[],
  options: { now?: Date; timeZone?: string; dailyDays?: number } = {},
): ReadingStats {
  const now = options.now ?? new Date();
  const tz = options.timeZone;
  const today = dayKey(now, tz);
  const dailyDays = options.dailyDays ?? 14;

  const minutesByDay = new Map<string, number>();
  const pagesByDay = new Map<string, number>();
  /** Per book: pages read per day, for the pace. */
  const bookPagesByDay = new Map<string, Map<string, number>>();

  for (const { itemId, day, pages, minutes } of readingSittings(sessions, tz)) {
    if (pages > 0) {
      pagesByDay.set(day, (pagesByDay.get(day) ?? 0) + pages);
      const perBook = bookPagesByDay.get(itemId) ?? new Map<string, number>();
      perBook.set(day, (perBook.get(day) ?? 0) + pages);
      bookPagesByDay.set(itemId, perBook);
    }
    if (minutes > 0) minutesByDay.set(day, (minutesByDay.get(day) ?? 0) + minutes);
  }

  const read = (day: string) => (minutesByDay.get(day) ?? 0) >= 1 || (pagesByDay.get(day) ?? 0) > 0;

  // Streak: today counts if you read; if not, the streak through yesterday
  // is still alive until midnight.
  let streak = 0;
  let cursor = read(today) ? today : addDays(today, -1);
  while (read(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  const streakAtRisk = streak > 0 && !read(today);

  const readDays = [...new Set([...minutesByDay.keys(), ...pagesByDay.keys()])]
    .filter(read)
    .sort();
  let longestStreak = 0;
  let run = 0;
  readDays.forEach((day, i) => {
    run = i > 0 && daysBetween(readDays[i - 1], day) === 1 ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
  });

  const daily: DayStat[] = [];
  for (let i = dailyDays - 1; i >= 0; i--) {
    const date = addDays(today, -i);
    daily.push({
      date,
      minutes: Math.round(minutesByDay.get(date) ?? 0),
      pages: pagesByDay.get(date) ?? 0,
    });
  }

  const weekStart = addDays(today, -6);
  let weekMinutes = 0;
  let weekPages = 0;
  for (const [day, m] of minutesByDay) if (day >= weekStart && day <= today) weekMinutes += m;
  for (const [day, p] of pagesByDay) if (day >= weekStart && day <= today) weekPages += p;

  const paceStart = addDays(today, -(PACE_WINDOW_DAYS - 1));
  const paces: BookPace[] = [];
  for (const book of books) {
    if (book.completed || !book.totalPages || !book.currentPage) continue;
    const pagesLeft = book.totalPages - book.currentPage;
    if (pagesLeft <= 0) continue;
    const perDay = bookPagesByDay.get(book.id);
    if (!perDay) continue;
    const recent = [...perDay].filter(([day]) => day >= paceStart && day <= today);
    if (recent.length < 2) continue;
    const pages = recent.reduce((n, [, p]) => n + p, 0);
    // Spread over the days since you started in this window, not all 14:
    // a book begun three days ago is read at its own pace.
    const firstDay = recent.map(([d]) => d).sort()[0];
    const span = daysBetween(firstDay, today) + 1;
    const pagesPerDay = pages / span;
    if (pagesPerDay <= 0) continue;
    const daysLeft = Math.ceil(pagesLeft / pagesPerDay);
    paces.push({
      id: book.id,
      title: book.title,
      pagesPerDay: Math.round(pagesPerDay * 10) / 10,
      pagesLeft,
      daysLeft,
      finishDate: addDays(today, daysLeft),
    });
  }
  paces.sort((a, b) => a.daysLeft - b.daysLeft);

  return {
    todayMinutes: Math.round(minutesByDay.get(today) ?? 0),
    weekMinutes: Math.round(weekMinutes),
    weekPages,
    streak,
    streakAtRisk,
    longestStreak,
    daily,
    paces,
    readingDays: readDays.length,
  };
}
