import { describe, expect, it } from 'vitest';
import {
  computeStreaks,
  consistency,
  frequencyLabel,
  isDueToday,
  isIsoDate,
  localDate,
  localTime,
  nextDueDate,
  recentCycles,
  summarizeHabit,
  type HabitCadence,
} from './habits';

const daily: HabitCadence = { frequency_type: 'daily', interval_days: 1 };
const every = (n: number): HabitCadence => ({ frequency_type: 'every_n_days', interval_days: n });
const weekly: HabitCadence = { frequency_type: 'weekly', interval_days: 7 };
// 2026-11-30 is a Monday.
const monWedFri: HabitCadence = { frequency_type: 'custom', interval_days: 1, custom_days: [1, 3, 5] };

describe('dates', () => {
  it('validates real calendar dates only', () => {
    expect(isIsoDate('2026-11-30')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-1-3')).toBe(false);
  });

  it('resolves today and the clock in the user zone, not the machine', () => {
    const now = new Date('2026-11-30T20:00:00Z');
    expect(localDate(now, 'Asia/Kolkata')).toBe('2026-12-01'); // 01:30 IST
    expect(localDate(now, 'America/Los_Angeles')).toBe('2026-11-30');
    expect(localTime(now, 'Asia/Kolkata')).toBe('01:30');
    expect(localDate(now, 'Not/AZone')).toBe('2026-11-30');
  });
});

describe('interval streaks', () => {
  it('every 3 days: 24th, 27th, 30th is a streak of 3', () => {
    const s = computeStreaks(every(3), ['2026-11-24', '2026-11-27', '2026-11-30'], '2026-11-30');
    expect(s).toEqual({ current: 3, best: 3 });
  });

  it('every 3 days: a 4-day gap starts a new chain', () => {
    const s = computeStreaks(every(3), ['2026-11-20', '2026-11-23', '2026-11-27'], '2026-11-30');
    expect(s).toEqual({ current: 1, best: 2 });
  });

  it('every 3 days: the streak lapses once the window closes', () => {
    expect(computeStreaks(every(3), ['2026-11-24', '2026-11-27'], '2026-11-30').current).toBe(2);
    expect(computeStreaks(every(3), ['2026-11-24', '2026-11-27'], '2026-12-01').current).toBe(0);
  });

  it('daily: yesterday keeps it alive, the day before does not', () => {
    const dates = ['2026-11-27', '2026-11-28', '2026-11-29'];
    expect(computeStreaks(daily, dates, '2026-11-30')).toEqual({ current: 3, best: 3 });
    expect(computeStreaks(daily, dates, '2026-12-01')).toEqual({ current: 0, best: 3 });
  });

  it('every 10 days and weekly respect their windows', () => {
    expect(computeStreaks(every(10), ['2026-11-01', '2026-11-11', '2026-11-20'], '2026-11-30').current).toBe(3);
    expect(computeStreaks(weekly, ['2026-11-09', '2026-11-16', '2026-11-23'], '2026-11-30').current).toBe(3);
    expect(computeStreaks(weekly, ['2026-11-09', '2026-11-16'], '2026-11-30').current).toBe(0);
  });

  it('ignores future and malformed dates', () => {
    expect(computeStreaks(daily, ['2026-12-01', 'nope', '2026-11-30'], '2026-11-30')).toEqual({
      current: 1,
      best: 1,
    });
  });
});

describe('weekday streaks', () => {
  it('counts scheduled days in a row; today pending is not a miss', () => {
    // Fri 27, Wed 25, Mon 23 done; Mon 30 (today) not yet.
    const dates = ['2026-11-23', '2026-11-25', '2026-11-27'];
    expect(computeStreaks(monWedFri, dates, '2026-11-30')).toEqual({ current: 3, best: 3 });
    // Tue 1 Dec: Mon 30 passed undone.
    expect(computeStreaks(monWedFri, dates, '2026-12-01').current).toBe(0);
  });

  it('unscheduled completions neither help nor hurt', () => {
    const dates = ['2026-11-25', '2026-11-26', '2026-11-27'];
    expect(computeStreaks(monWedFri, dates, '2026-11-28').current).toBe(2);
  });
});

describe('due-ness', () => {
  it('interval: due on the day the window closes', () => {
    expect(nextDueDate(every(3), ['2026-11-27'], '2026-11-28')).toBe('2026-11-30');
    expect(isDueToday(every(3), ['2026-11-27'], '2026-11-30')).toBe(true);
    expect(isDueToday(every(3), ['2026-11-30'], '2026-11-30')).toBe(false);
    expect(isDueToday(every(3), [], '2026-11-30')).toBe(true);
  });

  it('weekdays: due only on scheduled days', () => {
    expect(isDueToday(monWedFri, [], '2026-11-30')).toBe(true);
    expect(isDueToday(monWedFri, [], '2026-12-01')).toBe(false);
    expect(nextDueDate(monWedFri, ['2026-11-30'], '2026-11-30')).toBe('2026-12-02');
  });
});

describe('consistency and cycles', () => {
  it('daily: an undone today never counts against you', () => {
    const c = { ...daily, start_date: '2026-11-27' };
    expect(consistency(c, ['2026-11-27', '2026-11-28'], '2026-11-30', '2026-11-01')).toBe(67);
  });

  it('a brand-new habit has no score yet', () => {
    expect(consistency({ ...daily, start_date: '2026-11-30' }, [], '2026-11-30', '2026-11-01')).toBeNull();
  });

  it('rolling seven, oldest first', () => {
    const c = { ...daily, start_date: '2026-11-20' };
    expect(recentCycles(c, ['2026-11-28', '2026-11-29'], '2026-11-30')).toEqual([
      'missed', 'missed', 'missed', 'missed', 'done', 'done', 'pending',
    ]);
  });

  it('summary flags an at-risk streak', () => {
    const s = summarizeHabit(every(3), ['2026-11-24', '2026-11-27'], '2026-11-30');
    expect(s.atRisk).toBe(true);
    expect(s.dueToday).toBe(true);
    expect(s.unit).toBe('cycle');
  });
});

describe('labels', () => {
  it('names every frequency', () => {
    expect(frequencyLabel(daily)).toBe('Daily');
    expect(frequencyLabel(every(2))).toBe('Every 2 days');
    expect(frequencyLabel(weekly)).toBe('Weekly');
    expect(frequencyLabel(monWedFri)).toBe('Mon · Wed · Fri');
    expect(frequencyLabel({ frequency_type: 'custom', interval_days: 4 })).toBe('Every 4 days');
  });
});
