import { describe, expect, it } from 'vitest';
import { computePeriodStats, periodRange, ringAgainst } from './periodStats';

const TZ = 'Asia/Kolkata';
// Monday 7 December 2026, 8:42 pm in India.
const NOW = new Date('2026-12-07T20:42:00+05:30');

/** A sitting on a local date/time in India, `minutes` long. */
const read = (id: string, local: string, minutes: number, start_page?: number, end_page?: number) => {
  const started = new Date(`${local}+05:30`);
  return {
    library_item_id: id,
    started_at: started.toISOString(),
    ended_at: new Date(+started + minutes * 60_000).toISOString(),
    start_page,
    end_page,
  };
};
const listen = (id: string, local: string, minutes: number, start_seconds = 0, end_seconds = 0) => {
  const started = new Date(`${local}+05:30`);
  return {
    library_item_id: id,
    started_at: started.toISOString(),
    ended_at: new Date(+started + minutes * 60_000).toISOString(),
    start_seconds,
    end_seconds,
  };
};

const items = [
  { id: 'book', kind: 'book' as const, totalPages: 200 },
  { id: 'novel', kind: 'book' as const, totalPages: 50 },
  { id: 'pod', kind: 'podcast' as const, durationSeconds: 3600 },
];

describe('periodRange', () => {
  it('weeks run Monday to Sunday', () => {
    expect(periodRange('week', '2026-12-07')).toEqual({
      start: '2026-12-07',
      end: '2026-12-13',
      previousStart: '2026-11-30',
      previousEnd: '2026-12-06',
    });
    // A Sunday belongs to the week that began the Monday before.
    expect(periodRange('week', '2026-12-13').start).toBe('2026-12-07');
  });

  it('months are calendar months, across a year boundary too', () => {
    expect(periodRange('month', '2026-12-07')).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
      previousStart: '2026-11-01',
      previousEnd: '2026-11-30',
    });
    expect(periodRange('month', '2027-01-15')).toMatchObject({
      previousStart: '2026-12-01',
      previousEnd: '2026-12-31',
    });
    expect(periodRange('month', '2028-02-10').end).toBe('2028-02-29');
  });
});

describe('computePeriodStats', () => {
  it('splits this week from last week in your time zone', () => {
    const stats = computePeriodStats(
      [
        // 1:30 am Monday in India is still Sunday in UTC — it is this week here.
        read('book', '2026-12-07T01:30:00', 30, 10, 20),
        read('book', '2026-12-05T21:00:00', 40, 2, 10),
        read('book', '2026-11-29T21:00:00', 40, 0, 2), // the week before last: ignored
      ],
      [],
      items,
      { period: 'week', now: NOW, timeZone: TZ },
    );
    expect(stats.start).toBe('2026-12-07');
    expect(stats.elapsedDays).toBe(1);
    expect(stats.lengthDays).toBe(7);
    expect(stats.current).toMatchObject({ pages: 10, readMinutes: 30, opened: 1, activeDays: 1 });
    expect(stats.previous).toMatchObject({ pages: 8, readMinutes: 40, opened: 1, activeDays: 1 });
  });

  it('counts a book as finished in the period a sitting reached its last page', () => {
    const stats = computePeriodStats(
      [read('novel', '2026-12-07T09:00:00', 60, 30, 50), read('book', '2026-12-07T10:00:00', 30, 100, 120)],
      [],
      items,
      { period: 'week', now: NOW, timeZone: TZ },
    );
    expect(stats.current.finished).toBe(1);
    expect(stats.current.opened).toBe(2);
  });

  it('counts listening time, capped, and an episode played to its end', () => {
    const stats = computePeriodStats(
      [],
      [
        listen('pod', '2026-12-07T08:00:00', 30, 0, 1800),
        listen('pod', '2026-12-07T19:00:00', 30, 1800, 3590), // within the end slack
        listen('pod', '2026-12-02T23:00:00', 600, 0, 600), // left running: capped at 3h
        listen('pod', '2026-12-03T10:00:00', 0.2, 0, 10), // 12 seconds: ignored
      ],
      items,
      { period: 'week', now: NOW, timeZone: TZ },
    );
    expect(stats.current).toMatchObject({ listenedSeconds: 3600, finished: 1, opened: 1, activeDays: 1 });
    expect(stats.previous).toMatchObject({ listenedSeconds: 180 * 60, finished: 0, opened: 1 });
  });

  it('compares this month with all of last month', () => {
    const stats = computePeriodStats(
      [read('book', '2026-12-02T09:00:00', 20, 0, 10), read('book', '2026-11-05T09:00:00', 20, 0, 5)],
      [listen('pod', '2026-11-20T09:00:00', 45)],
      items,
      { period: 'month', now: NOW, timeZone: TZ },
    );
    expect(stats.start).toBe('2026-12-01');
    expect(stats.elapsedDays).toBe(7);
    expect(stats.lengthDays).toBe(31);
    expect(stats.current).toMatchObject({ pages: 10, opened: 1, activeDays: 1, listenedSeconds: 0 });
    expect(stats.previous).toMatchObject({ pages: 5, opened: 2, activeDays: 2, listenedSeconds: 2700 });
  });

  it('is all zeros with nothing logged', () => {
    const stats = computePeriodStats([], [], [], { period: 'month', now: NOW, timeZone: TZ });
    expect(stats.current).toEqual({ opened: 0, finished: 0, pages: 0, listenedSeconds: 0, readMinutes: 0, activeDays: 0 });
    expect(stats.previous).toEqual(stats.current);
  });

  it('ignores broken rows', () => {
    const stats = computePeriodStats(
      [{ library_item_id: 'book', started_at: 'not a date' }],
      [{ library_item_id: 'pod', started_at: '2026-12-07T05:00:00Z', ended_at: null }],
      items,
      { period: 'week', now: NOW, timeZone: TZ },
    );
    expect(stats.current.opened).toBe(0);
  });
});

describe('ringAgainst', () => {
  it('fills toward last period, full once you match it', () => {
    expect(ringAgainst(0, 10)).toBe(0);
    expect(ringAgainst(5, 10)).toBe(0.5);
    expect(ringAgainst(12, 10)).toBe(1);
    expect(ringAgainst(3, 0)).toBe(1);
    expect(ringAgainst(0, 0)).toBe(0);
  });
});
