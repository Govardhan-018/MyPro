import { describe, it, expect } from 'vitest';
import { addDays, computeReadingStats, dayKey, type ReadingSessionRow } from './readingStats';

const TZ = 'Asia/Kolkata'; // +05:30, no DST
const now = new Date('2026-12-07T15:00:00+05:30'); // the afternoon of 7 Dec, local

/** A session on a local day at a local time, lasting `min` minutes. */
const s = (
  day: string,
  min: number,
  extra: Partial<ReadingSessionRow> = {},
  time = '09:00',
): ReadingSessionRow => {
  const start = new Date(`${day}T${time}:00+05:30`);
  return {
    library_item_id: 'b1',
    started_at: start.toISOString(),
    ended_at: new Date(start.getTime() + min * 60_000).toISOString(),
    ...extra,
  };
};

describe('dayKey / addDays', () => {
  it('uses the given time zone for the calendar day', () => {
    // 20:00 UTC on the 6th is already the 7th in India.
    expect(dayKey(new Date('2026-12-06T20:00:00Z'), TZ)).toBe('2026-12-07');
    expect(dayKey(new Date('2026-12-06T20:00:00Z'), 'UTC')).toBe('2026-12-06');
  });
  it('steps across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('computeReadingStats', () => {
  it('sums minutes for today and the last seven days', () => {
    const stats = computeReadingStats(
      [s('2026-12-07', 25), s('2026-12-07', 10, {}, '13:00'), s('2026-12-03', 30), s('2026-11-30', 60)],
      [],
      { now, timeZone: TZ },
    );
    expect(stats.todayMinutes).toBe(35);
    expect(stats.weekMinutes).toBe(65); // 30 Nov is eight days back
  });

  it('caps a session left open and ignores a glance', () => {
    const stats = computeReadingStats(
      [s('2026-12-07', 600), { ...s('2026-12-06', 0), ended_at: new Date(Date.parse(s('2026-12-06', 0).started_at) + 10_000).toISOString() }],
      [],
      { now, timeZone: TZ },
    );
    expect(stats.todayMinutes).toBe(180);
    expect(stats.daily[stats.daily.length - 2]).toEqual({ date: '2026-12-06', minutes: 0, pages: 0 });
  });

  it('counts a streak through today, or through yesterday while today is open', () => {
    const days = ['2026-12-04', '2026-12-05', '2026-12-06'];
    const open = computeReadingStats(days.map((d) => s(d, 15)), [], { now, timeZone: TZ });
    expect(open.streak).toBe(3);
    expect(open.streakAtRisk).toBe(true);
    const kept = computeReadingStats([...days, '2026-12-07'].map((d) => s(d, 15)), [], { now, timeZone: TZ });
    expect(kept.streak).toBe(4);
    expect(kept.streakAtRisk).toBe(false);
    const broken = computeReadingStats([s('2026-12-04', 15)], [], { now, timeZone: TZ });
    expect(broken.streak).toBe(0);
  });

  it('finds the longest streak anywhere in the window', () => {
    const stats = computeReadingStats(
      ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-10', '2026-12-07'].map((d) => s(d, 5)),
      [],
      { now, timeZone: TZ },
    );
    expect(stats.longestStreak).toBe(4);
    expect(stats.readingDays).toBe(6);
  });

  it('works out pages from start/end, falling back to the last end page', () => {
    const stats = computeReadingStats(
      [
        s('2026-12-06', 30, { end_page: 40 }), // no start, no earlier session: place only
        s('2026-12-07', 30, { end_page: 52 }), // starts where the last one ended
        s('2026-12-07', 30, { start_page: 52, end_page: 60 }, '18:00'),
      ],
      [],
      { now, timeZone: TZ },
    );
    expect(stats.daily[stats.daily.length - 1]?.pages).toBe(20);
    expect(stats.weekPages).toBe(20);
  });

  it('does not count a jump ahead as pages read', () => {
    const stats = computeReadingStats(
      [s('2026-12-07', 2, { start_page: 10, end_page: 300 })],
      [],
      { now, timeZone: TZ },
    );
    expect(stats.weekPages).toBeLessThanOrEqual(10);
  });

  it('projects a finish date from the recent pace, soonest first', () => {
    const sessions = [
      s('2026-12-05', 30, { start_page: 100, end_page: 120 }),
      s('2026-12-06', 30, { start_page: 120, end_page: 140 }),
      s('2026-12-07', 30, { start_page: 140, end_page: 160 }),
      s('2026-12-06', 30, { library_item_id: 'b2', start_page: 1, end_page: 31 }),
      s('2026-12-07', 30, { library_item_id: 'b2', start_page: 31, end_page: 61 }),
    ];
    const stats = computeReadingStats(
      sessions,
      [
        { id: 'b1', title: 'Long', currentPage: 160, totalPages: 400 },
        { id: 'b2', title: 'Short', currentPage: 61, totalPages: 121 },
        { id: 'b3', title: 'Untouched', currentPage: 5, totalPages: 100 },
        { id: 'b4', title: 'Done', currentPage: 50, totalPages: 50 },
      ],
      { now, timeZone: TZ },
    );
    expect(stats.paces.map((p) => p.title)).toEqual(['Short', 'Long']);
    expect(stats.paces[0]).toMatchObject({ pagesPerDay: 30, pagesLeft: 60, daysLeft: 2, finishDate: '2026-12-09' });
    expect(stats.paces[1]).toMatchObject({ pagesPerDay: 20, pagesLeft: 240, daysLeft: 12, finishDate: '2026-12-19' });
  });

  it('gives no projection from a single day of reading', () => {
    const stats = computeReadingStats(
      [s('2026-12-07', 30, { start_page: 1, end_page: 30 })],
      [{ id: 'b1', title: 'New', currentPage: 30, totalPages: 300 }],
      { now, timeZone: TZ },
    );
    expect(stats.paces).toEqual([]);
  });

  it('returns 14 empty days with no sessions, ending today', () => {
    const stats = computeReadingStats([], [], { now, timeZone: TZ });
    expect(stats.daily).toHaveLength(14);
    expect(stats.daily[0].date).toBe('2026-11-24');
    expect(stats.daily[stats.daily.length - 1]?.date).toBe('2026-12-07');
    expect(stats).toMatchObject({ todayMinutes: 0, weekMinutes: 0, streak: 0, longestStreak: 0, paces: [] });
  });

  it('skips rows with a bad timestamp or no end', () => {
    const stats = computeReadingStats(
      [{ library_item_id: 'b1', started_at: 'nope' }, { library_item_id: 'b1', started_at: now.toISOString(), ended_at: null }],
      [],
      { now, timeZone: TZ },
    );
    expect(stats.todayMinutes).toBe(0);
  });
});
