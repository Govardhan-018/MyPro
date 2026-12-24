import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeNextRun, type ScheduleShape } from '../src/schedules/recurrence';
const zone = 'Asia/Calcutta';
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2028-02-28T18:28:30Z')); });
afterEach(() => vi.useRealTimers());
for (const action of ['notify','chat_message','email']) describe(action, () => {
  for (const recurrence of ['once','daily','weekly'] as const) {
    it(`${recurrence}: leap day, midnight and calendar rollover`, () => {
      const schedule: ScheduleShape = {recurrence, timezone: zone, time_of_day:'00:00', days:[2], run_at:'2028-02-28T18:30:00Z'};
      expect(computeNextRun(schedule)?.toISOString()).toBe('2028-02-28T18:30:00.000Z');
      vi.setSystemTime(new Date('2028-12-31T18:29:00Z'));
      expect(computeNextRun({...schedule, days:[1],run_at:'2028-12-31T18:30:00Z'})?.toISOString()).toBe('2028-12-31T18:30:00.000Z');
    });
    it(`${recurrence}: reject invalid clock and zone`, () => {
      const s = {recurrence, timezone:'Not/AZone', time_of_day:'25:00', days:[2], run_at:'2028-02-28T18:30:00Z'};
      expect(computeNextRun(s)).toBeNull();
    });
  }
  it('once is relative to injected clock, not wall clock', () => {
    expect(computeNextRun({recurrence:'once',timezone:zone,run_at:'2027-01-01T00:00:00Z'},new Date('2026-12-31T23:59:00Z'))?.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});
