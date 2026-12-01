import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import {
  HabitsService,
  normalizeCadence,
  tidyCoachLine,
  fallbackCoachLine,
} from '../src/habits/habits.module';
import { localDate, summarizeHabit } from '../src/habits/habit-engine';

/* ------------------------------------------------------------------ */
/* A tiny in-memory stand-in for the PostgREST builder                 */
/* ------------------------------------------------------------------ */

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  let seq = 0;
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
    let payload: Row | Row[] | null = null;
    let single = false;
    let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
    const rows = () => (tables[table] ??= []);
    const withChildren = (r: Row) =>
      table === 'habits'
        ? { ...r, habit_days: (tables.habit_days ?? []).filter((d) => d.habit_id === r.id) }
        : { ...r };

    const exec = () => {
      const match = (r: Row) => filters.every((f) => f(r));
      if (op === 'insert' || op === 'upsert') {
        const list = Array.isArray(payload) ? payload : [payload as Row];
        const out: Row[] = [];
        for (const p of list) {
          if (op === 'upsert' && upsertOpts.onConflict) {
            const keys = upsertOpts.onConflict.split(',');
            const hit = rows().find((r) => keys.every((k) => r[k] === p[k]));
            if (hit) {
              if (!upsertOpts.ignoreDuplicates) Object.assign(hit, p);
              continue;
            }
          }
          if (op === 'upsert' && table === 'habit_insights') {
            const hit = rows().find((r) => r.habit_id === p.habit_id);
            if (hit) {
              Object.assign(hit, p);
              continue;
            }
          }
          const row = { id: p.id ?? `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, archived: false, sort_order: 0, created_at: 'x', ...p };
          rows().push(row);
          out.push(row);
        }
        return { data: single ? out[0] ?? null : out, error: null };
      }
      if (op === 'update') {
        rows().filter(match).forEach((r) => Object.assign(r, payload));
        return { data: null, error: null };
      }
      if (op === 'delete') {
        tables[table] = rows().filter((r) => !match(r));
        return { data: null, error: null };
      }
      const found = rows().filter(match).map(withChildren);
      return { data: single ? found[0] ?? null : found, error: null };
    };

    const b: Record<string, unknown> = {
      select: () => b,
      insert: (p: Row | Row[]) => ((op = 'insert'), (payload = p), b),
      upsert: (p: Row, o: typeof upsertOpts = {}) => ((op = 'upsert'), (payload = p), (upsertOpts = o), b),
      update: (p: Row) => ((op = 'update'), (payload = p), b),
      delete: () => ((op = 'delete'), b),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b),
      order: () => b,
      range: () => b,
      single: () => ((single = true), b),
      maybeSingle: () => ((single = true), b),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(exec()).then(res, rej),
    };
    return b;
  };
  return { from };
}

const USER = { id: 'u1', token: 't' } as never;
const TZ = 'Asia/Kolkata';
const HID = '11111111-1111-4111-8111-111111111111';

function setup(agentText?: string | Error) {
  const tables: Record<string, Row[]> = {
    profiles: [{ user_id: 'u1', timezone: TZ }],
    habits: [],
    habit_days: [],
    habit_logs: [],
    habit_insights: [],
  };
  const db = fakeDb(tables);
  const supabase = { forUser: () => db, admin: db } as never;
  const complete = vi.fn(async () => {
    if (agentText instanceof Error) throw agentText;
    return agentText ?? 'Nice run.';
  });
  const agent = { complete } as never;
  return { tables, service: new HabitsService(supabase, agent), complete };
}

const today = () => localDate(new Date(), TZ);

/* ------------------------------------------------------------------ */

describe('habit engine copies', () => {
  it('render carries a byte-identical copy of shared/src/habits.ts', () => {
    const canonical = readFileSync(join(__dirname, '../../shared/src/habits.ts'), 'utf8');
    const copy = readFileSync(join(__dirname, '../src/habits/habit-engine.ts'), 'utf8');
    expect(copy).toBe(canonical);
  });
});

describe('normalizeCadence', () => {
  const base = { title: 'x', icon: 'run', accent_color: 'mint' as const, reminder_enabled: false };
  it('stores every frequency one way', () => {
    expect(normalizeCadence({ ...base, frequency_type: 'daily' })).toEqual({
      frequency_type: 'daily', interval_days: 1, custom_days: [], weekly_target: null,
    });
    for (const n of [2, 3, 10]) {
      expect(normalizeCadence({ ...base, frequency_type: 'every_n_days', interval_days: n }).interval_days).toBe(n);
    }
    expect(normalizeCadence({ ...base, frequency_type: 'weekly' }).interval_days).toBe(7);
    expect(normalizeCadence({ ...base, frequency_type: 'custom', custom_days: [5, 1, 3, 1] })).toEqual({
      frequency_type: 'custom', interval_days: 1, custom_days: [1, 3, 5], weekly_target: null,
    });
    expect(normalizeCadence({ ...base, frequency_type: 'custom', interval_days: 4 })).toEqual({
      frequency_type: 'custom', interval_days: 4, custom_days: [], weekly_target: null,
    });
    // Every 7 days is weekly; every 1 day is daily.
    expect(normalizeCadence({ ...base, frequency_type: 'every_n_days', interval_days: 7 }).frequency_type).toBe('weekly');
    expect(normalizeCadence({ ...base, frequency_type: 'times_per_week', weekly_target: 4 })).toEqual({
      frequency_type: 'times_per_week', interval_days: 1, custom_days: [], weekly_target: 4,
    });
  });
});

describe('HabitsService', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('creates habits for every frequency', async () => {
    const inputs = [
      { frequency_type: 'daily' },
      { frequency_type: 'every_n_days', interval_days: 2 },
      { frequency_type: 'every_n_days', interval_days: 3 },
      { frequency_type: 'every_n_days', interval_days: 10 },
      { frequency_type: 'weekly' },
      { frequency_type: 'custom', custom_days: [1, 3, 5] },
      { frequency_type: 'custom', interval_days: 5 },
      { frequency_type: 'times_per_week', weekly_target: 3 },
    ];
    for (const f of inputs) {
      const { habit } = await ctx.service.create(USER, { title: 'Walk', ...f });
      expect(habit.start_date).toBe(today());
      expect(habit.logs).toEqual([]);
    }
    const custom = ctx.tables.habits.find((h) => h.frequency_type === 'custom' && h.interval_days === 1)!;
    expect(ctx.tables.habit_days.filter((d) => d.habit_id === custom.id).map((d) => d.day_of_week)).toEqual([1, 3, 5]);
    const list = (await ctx.service.list(USER)).habits;
    expect(list).toHaveLength(8);
    expect(list.find((h) => h.frequency_type === 'times_per_week')?.weekly_target).toBe(3);
  });

  it('rejects a bad cadence or a reminder without a time with 400', async () => {
    await expect(ctx.service.create(USER, { title: 'x', frequency_type: 'times_per_week' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(ctx.service.create(USER, { title: 'x', frequency_type: 'every_n_days' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      ctx.service.create(USER, { title: 'x', frequency_type: 'daily', reminder_enabled: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('saves "show every day", off by default, and keeps it across edits', async () => {
    const { habit } = await ctx.service.create(USER, { title: 'Walk', frequency_type: 'daily' });
    expect(habit.show_every_day).toBe(false);
    const on = await ctx.service.update(USER, habit.id, { show_every_day: true });
    expect(on.habit.show_every_day).toBe(true);
    const renamed = await ctx.service.update(USER, habit.id, { title: 'Evening walk' });
    expect(renamed.habit.show_every_day).toBe(true);
  });

  it('toggle-today marks, revokes, and is idempotent with `done`', async () => {
    ctx.tables.habits.push({ id: HID, user_id: 'u1', title: 'Walk', frequency_type: 'daily', interval_days: 1, start_date: today(), archived: false });
    let res = await ctx.service.toggleToday(USER, HID, {});
    expect(res.habit.logs).toEqual([today()]);
    res = await ctx.service.toggleToday(USER, HID, { done: true });
    res = await ctx.service.toggleToday(USER, HID, { done: true, date: today() });
    expect(ctx.tables.habit_logs).toHaveLength(1);
    res = await ctx.service.toggleToday(USER, HID, {});
    expect(res.habit.logs).toEqual([]);
    res = await ctx.service.toggleToday(USER, HID, { done: false });
    expect(ctx.tables.habit_logs).toHaveLength(0);
  });

  it('refuses any date that is not today (403) and leaves history untouched', async () => {
    ctx.tables.habits.push({ id: HID, user_id: 'u1', title: 'Walk', frequency_type: 'daily', interval_days: 1, start_date: '2026-01-01', archived: false });
    ctx.tables.habit_logs.push({ id: 'l1', habit_id: HID, user_id: 'u1', completed_date: '2026-01-02' });
    await expect(ctx.service.toggleToday(USER, HID, { date: '2026-01-02', done: false })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(ctx.service.toggleToday(USER, HID, { date: '2999-01-01' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(ctx.tables.habit_logs).toHaveLength(1);
  });

  it('caches the coach line by (today, streak, log count)', async () => {
    ctx = setup('  "Three windows in a row. Keep it rolling. Extra sentence here."  ');
    ctx.tables.habits.push({ id: HID, user_id: 'u1', title: 'Walk', frequency_type: 'daily', interval_days: 1, start_date: today(), archived: false });
    const first = await ctx.service.insight(USER, HID);
    expect(first).toEqual({ text: 'Three windows in a row. Keep it rolling.', source: 'ai', cached: false });
    const again = await ctx.service.insight(USER, HID);
    expect(again.cached).toBe(true);
    expect(ctx.complete).toHaveBeenCalledTimes(1);
    expect(ctx.complete.mock.calls[0][0]).toMatchObject({ tier: 'light' });
    // A new completion changes the key, so it regenerates.
    await ctx.service.toggleToday(USER, HID, {});
    await ctx.service.insight(USER, HID);
    expect(ctx.complete).toHaveBeenCalledTimes(2);
  });

  it('falls back to a rule-based line when the agent is asleep, uncached', async () => {
    ctx = setup(new Error('offline'));
    ctx.tables.habits.push({ id: HID, user_id: 'u1', title: 'Walk', frequency_type: 'daily', interval_days: 1, start_date: today(), archived: false });
    const res = await ctx.service.insight(USER, HID);
    expect(res.source).toBe('fallback');
    expect(ctx.tables.habit_insights).toHaveLength(0);
  });
});

describe('coach text', () => {
  it('trims to two sentences', () => {
    expect(tidyCoachLine('One. Two! Three?')).toBe('One. Two!');
  });
  it('fallback speaks to an at-risk streak', () => {
    const s = summarizeHabit({ frequency_type: 'every_n_days', interval_days: 3 }, ['2026-11-24', '2026-11-27'], '2026-11-30');
    expect(fallbackCoachLine('Pushups', s)).toMatch(/ends tonight/);
  });
});
