import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { HabitReminderService, pickNudges, nudgeText, type ReminderHabit } from '../src/habits/habit-reminder.service';

/**
 * Habit reminders (migration 0027). Once a day, at the user's local time,
 * only when due and not done — and never through the calendar.
 */

const base: ReminderHabit = {
  id: 'h1',
  user_id: 'u1',
  title: 'Morning Walk',
  frequency_type: 'daily',
  interval_days: 1,
  start_date: '2026-11-01',
  reminder_time: '07:00:00',
  last_notified_date: null,
};
const zone = () => 'Asia/Kolkata';
// 01:45 UTC = 07:15 IST on Mon 30 Nov 2026.
const at0715 = new Date('2026-11-30T01:45:00Z');
const at0645 = new Date('2026-11-30T01:15:00Z');

describe('habit engine copy', () => {
  it('backend-local carries a byte-identical copy of shared/src/habits.ts', () => {
    const canonical = readFileSync(join(__dirname, '../../shared/src/habits.ts'), 'utf8');
    const copy = readFileSync(join(__dirname, '../src/habits/habit-engine.ts'), 'utf8');
    expect(copy).toBe(canonical);
  });
});

describe('pickNudges', () => {
  it('fires once the local reminder time has arrived', () => {
    expect(pickNudges([base], zone, () => [], at0715)).toHaveLength(1);
    expect(pickNudges([base], zone, () => [], at0645)).toHaveLength(0);
  });

  it('fires at most once per local day', () => {
    const fired = { ...base, last_notified_date: '2026-11-30' };
    expect(pickNudges([fired], zone, () => [], at0715)).toHaveLength(0);
    const yesterday = { ...base, last_notified_date: '2026-11-29' };
    expect(pickNudges([yesterday], zone, () => [], at0715)).toHaveLength(1);
  });

  it('stays quiet when today is already done', () => {
    expect(pickNudges([base], zone, () => ['2026-11-30'], at0715)).toHaveLength(0);
  });

  it('stays quiet on a day the habit does not ask for', () => {
    const tueThu = { ...base, frequency_type: 'custom' as const, habit_days: [{ day_of_week: 2 }, { day_of_week: 4 }] };
    expect(pickNudges([tueThu], zone, () => [], at0715)).toHaveLength(0);
    const every3 = { ...base, frequency_type: 'every_n_days' as const, interval_days: 3 };
    expect(pickNudges([every3], zone, () => ['2026-11-29'], at0715)).toHaveLength(0);
    expect(pickNudges([every3], zone, () => ['2026-11-27'], at0715)).toHaveLength(1);
  });

  it('uses the user zone, not UTC', () => {
    // The same instant is 07:15 on the 30th in Kolkata and 17:45 on the 29th
    // in Los Angeles: a 17:30 reminder is due in one and not the other.
    const evening = { ...base, reminder_time: '17:30' };
    expect(pickNudges([evening], zone, () => [], at0715)).toHaveLength(0);
    const [la] = pickNudges([evening], () => 'America/Los_Angeles', () => [], at0715);
    expect(la.today).toBe('2026-11-29');
  });

  it('a weekly target nudges until the week is met, never twice in a day', () => {
    const thrice = { ...base, frequency_type: 'times_per_week' as const, weekly_target: 3 };
    // Mon 30 Nov: nothing yet this week → nudge, with the tally.
    const [n] = pickNudges([thrice], zone, () => [], at0715);
    expect(nudgeText(n).body).toMatch(/Due today/);
    // Already done today → quiet.
    expect(pickNudges([thrice], zone, () => ['2026-11-30'], at0715)).toHaveLength(0);
  });

  it('titles the card with the habit name and one useful line', () => {
    const [n] = pickNudges([base], zone, () => ['2026-11-28', '2026-11-29'], at0715);
    const text = nudgeText(n);
    expect(text.title).toBe('Morning Walk');
    expect(text.body).toMatch(/2 days streak/);
  });
});

describe('the sweep — what a nudge sends (Phase 30.2)', () => {
  /** A database holding one ripe habit, and a push that records what it is given. */
  function harness(timezone = "Asia/Kolkata") {
    const ok = (data: unknown) => ({ data, error: null });
    const chain = (final: unknown) => {
      const c: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'not', 'in', 'gte', 'or', 'update', 'lte', 'order']) c[m] = () => c;
      c.limit = async () => final;
      c.then = (resolve: (v: unknown) => void) => resolve(final);
      return c;
    };
    const admin = {
      rpc: async()=>ok('2026-12-01T01:30:00.000Z'),
      from(table: string) {
        if (table === 'habits') {
          // The read, then the claim (update … select) — both answer "this one".
          return chain(ok([{ ...base, next_run_at:'2026-11-30T01:30:00.000Z', reminder_enabled: true, archived: false }]));
        }
        if (table === 'profiles') return chain(ok([{ user_id: 'u1', timezone }]));
        if (table === 'habit_logs') return chain(ok([]));
        throw new Error(`unexpected table ${table}`);
      },
    };
    const sent: { userId: string; payload: Record<string, unknown> }[] = [];
    const push = { enqueue: async (userId: string, payload: Record<string, unknown>) => (sent.push({ userId, payload }), 'n1') };
    const service = new HabitReminderService({ admin } as never, push as never);
    return { service, sent };
  }

  it("uses the persisted timezone during the actual sweep",async()=>{
    const {service,sent}=harness("UTC");
    expect(await (service as unknown as {sweep(now:Date):Promise<number>}).sweep(at0715)).toBe(0);
    expect(sent).toEqual([]);
  });

  it('carries the habit and the local day for the phone’s "Done" button', async () => {
    const { service, sent } = harness();
    const count = await (service as unknown as { sweep(now: Date): Promise<number> }).sweep(at0715);
    expect(count).toBe(1);
    expect(sent[0].userId).toBe('u1');
    expect(sent[0].payload).toMatchObject({
      kind: 'habit_nudge',
      deeplink: '/habits?habit=h1',
      data: { habit_id: 'h1', date: '2026-11-30' },
    });
  });
});
