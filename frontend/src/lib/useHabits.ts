import {readSnapshotFirst, onOfflineResume, offlineOwner} from './offlineStore';
/**
 * The habits data layer (migration 0027).
 *
 * The server is the authority on "today" — it resolves it in your profile
 * timezone and returns it with every response — so this hook never guesses.
 * A toggle names the date it saw; if the day rolled over while the page sat
 * open, the server refuses (403) rather than writing a different day, and
 * the list reloads onto the new today.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { localDate, type HabitInput, type HabitRow } from '@mypro/shared';
import { api, ApiError } from './api';
import { inShell, postToShell } from './shell';
import { isApiConfigured } from './env';
import { outbox, type OutboxOp } from './outbox';
import {habitMetadataPatch} from './offlineHabitMetadata';

export interface HabitsState {
  savedAt?: string | null;
  pending: number;
  needsReview: number;
  configured: boolean;
  loading: boolean;
  error: string | null;
  today: string;
  timezone: string;
  habits: HabitRow[];
  /** Habit ids with a toggle in flight. */
  busy: ReadonlySet<string>;
  reload: () => Promise<void>;
  /** The new done-state, or null when it failed (and was rolled back). */
  toggleToday: (id: string) => Promise<boolean | null>;
  /**
   * Log a habit done for `date` — the notification "Done" button. Never
   * un-logs: an already-done day is left alone. Call it once the list has
   * loaded, so `today` is the server's.
   */
  markDone: (id: string, date: string) => Promise<MarkDoneResult>;
  create: (input: HabitInput) => Promise<HabitRow>;
  update: (id: string, patch: Partial<HabitInput>) => Promise<HabitRow>;
  remove: (id: string) => Promise<void>;
  clearError: () => void;
}

/**
 * What `markDone` did: `done` (logged now), `already` (it was), `stale` (the
 * day it was for is not today — past days are locked), `missing` (no such
 * habit, e.g. archived since), or `failed` (the request failed; `error` says
 * why).
 */
export type MarkDoneResult = 'done' | 'already' | 'stale' | 'missing' | 'failed' | 'pending';

const message = (err: unknown) =>
  err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong';

function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function refreshConfirmedHabits(expectedOwner: string | null) {
  if (offlineOwner() !== expectedOwner) return;
  void readSnapshotFirst("habits", () => api.habits.list(), () => {}).then(list => {
    if (offlineOwner() === expectedOwner && inShell) postToShell({type:"arm-habits",list});
  }).catch(() => { if (offlineOwner() === expectedOwner && inShell) postToShell({type:"arm-habits"}); });
}

/** Pending log state is a projection of the durable queue, not a second copy. */
export function projectHabitDays(rows: HabitRow[], ops: OutboxOp[]): HabitRow[] {
  return rows.map(row => {
    const logs = new Set(row.logs);
    for (const op of ops) {
      if (op.kind !== 'habit.day' || op.habitId !== row.id || op.blocked) continue;
      if (op.done) logs.add(op.date); else logs.delete(op.date);
    }
    const metadata=ops.filter((op):op is Extract<OutboxOp,{kind:'habit.metadata'}>=>op.kind==='habit.metadata'&&op.habitId===row.id&&!op.blocked);
    return { ...row, ...Object.assign({},...metadata.map(op=>op.patch)), logs: [...logs].sort() };
  });
}
export function useHabits(): HabitsState {
  const configured = isApiConfigured;
  const [habits, setHabits] = useState<HabitRow[]>([]);
  const [pending, setPending] = useState(() => outbox.pendingHabits());
  const [savedAt,setSavedAt] = useState<string | null>(null);
  const [today, setToday] = useState(() => localDate(new Date(), deviceZone()));
  const [timezone, setTimezone] = useState(deviceZone);
  const [loading, setLoading] = useState(configured);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const todayRef = useRef(today);
  todayRef.current = today;

  const reload = useCallback(async () => {
    if (!configured) return;
    try {
      const res = await readSnapshotFirst("habits", () => api.habits.list(), ({value, savedAt}) => {
        setHabits(value.habits); setTimezone(value.timezone);
        setToday(localDate(new Date(), value.timezone)); setSavedAt(savedAt); setLoading(false);
      });
      setSavedAt(null);
      setHabits(res.habits);
      if(inShell) postToShell({type:"arm-habits", list:res});
      setToday(res.today);
      setTimezone(res.timezone);
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoading(false);
    }
  }, [configured]);

  useEffect(() => {
    const off = outbox.subscribe(() => setPending(outbox.pendingHabits()));
    const applied = outbox.onApplied(op => { if (op.kind === 'habit.day'||op.kind==='habit.metadata') void reload(); });
    return () => { off(); applied(); };
  }, [reload]);

  useEffect(() => {
    void reload();
    return onOfflineResume(() => void reload());
  }, [reload]);

  // Midnight in *your* zone, or coming back to the app: pick up the new day.
  useEffect(() => {
    if (!configured) return;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      if (localDate(new Date(), timezone) !== todayRef.current) void reload();
    };
    const timer = window.setInterval(check, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [configured, timezone, reload]);

  const put = useCallback((row: HabitRow, serverToday?: string) => {
    if (serverToday) setToday(serverToday);
    setHabits((list) => {
      if (row.archived) return list.filter((h) => h.id !== row.id);
      const i = list.findIndex((h) => h.id === row.id);
      if (i === -1) return [...list, row];
      const next = list.slice();
      next[i] = row;
      return next;
    });
  }, []);

  /**
   * Write one day's state for a habit. Optimistic: the ring, streak and bar
   * move the instant the swipe lands, and settle to the server's answer (or
   * roll back) when it replies. `stale` when the server refused the day (it
   * rolled over), `failed` for any other error.
   */
  const setDayDone = useCallback(
    async (before: HabitRow, day: string, done: boolean): Promise<'ok' | 'stale' | 'failed' | 'pending'> => {
      const id = before.id;
      const expectedOwner = offlineOwner();
      if (day !== localDate(new Date(), timezone)) { setError('Only today can be logged.'); return 'stale'; }
      if (navigator.onLine === false || outbox.pendingHabits().some(op => op.kind === 'habit.day' && op.habitId === id)) {
        if (!outbox.push({ kind: 'habit.day', habitId: id, date: day, done, before: before.logs.includes(day) })) {
          setError('Could not store this habit change on your device. Nothing changed.');
          return 'failed';
        }
        setError(null);
        return 'pending';
      }
      const optimistic: HabitRow = {
        ...before,
        logs: done ? [...before.logs, day].sort() : before.logs.filter((d) => d !== day),
      };
      put(optimistic);
      setBusy((s) => new Set(s).add(id));
      try {
        const res = await api.habits.toggleToday(id, { date: day, done });
        put(res.habit, res.today);
        refreshConfirmedHabits(expectedOwner);
        return 'ok';
      } catch (err) {
        put(before);
        if (err instanceof ApiError && err.status === 403) {
          setError('A new day has started — your habits are refreshed for today.');
          void reload();
          return 'stale';
        }
        setError(message(err));
        return 'failed';
      } finally {
        setBusy((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        });
      }
    },
    [put, reload, timezone],
  );

  const projected = projectHabitDays(habits, pending);

  const toggleToday = useCallback(
    async (id: string): Promise<boolean | null> => {
      const day = todayRef.current;
      const before = projected.find((h) => h.id === id);
      if (!before) return null;
      const done = !before.logs.includes(day);
      const result = await setDayDone(before, day, done);
      return result === 'ok' || result === 'pending' ? done : null;
    },
    [projected, setDayDone],
  );

  const markDone = useCallback(
    async (id: string, date: string): Promise<MarkDoneResult> => {
      const before = projected.find((h) => h.id === id);
      if (!before) return 'missing';
      // Only today can be written; the server would refuse anything else.
      if (date !== todayRef.current) return 'stale';
      if (before.logs.includes(date)) return 'already';
      // An explicit `done: true`, so a repeat can never flip it back off.
      const result = await setDayDone(before, date, true);
      return result === 'ok' ? 'done' : result;
    },
    [projected, setDayDone],
  );

  const create = useCallback(
    async (input: HabitInput) => {
      const expectedOwner = offlineOwner();
      const res = await api.habits.create(input);
      put(res.habit, res.today);
      refreshConfirmedHabits(expectedOwner);
      return res.habit;
    },
    [put],
  );

  const update = useCallback(
    async (id: string, patch: Partial<HabitInput>) => {
      const expectedOwner = offlineOwner();
      if(outbox.pendingHabits().some(op=>op.kind==='habit.metadata'&&op.habitId===id))throw new Error('This habit edit is waiting for confirmation.');
      if(navigator.onLine===false){
        const row=habits.find(h=>h.id===id);
        if(!row?.updated_at)throw new Error('Refresh this habit online before editing it offline.');
        const metadata=habitMetadataPatch(row,patch);
        if(Object.keys(metadata).length&&!outbox.push({kind:'habit.metadata',habitId:id,expected:row.updated_at,patch:metadata}))
          throw new Error('Could not save this edit on your device.');
        return {...row,...metadata};
      }
      const res = await api.habits.update(id, patch);
      put(res.habit, res.today);
      refreshConfirmedHabits(expectedOwner);
      return res.habit;
    },
    [put,habits],
  );

  const remove = useCallback(async (id: string) => {
    const expectedOwner = offlineOwner();
    await api.habits.remove(id);
    refreshConfirmedHabits(expectedOwner);
    setHabits((list) => list.filter((h) => h.id !== id));
  }, []);

  return {
    configured,
    loading,
    error,
    today,
    timezone,
    savedAt,
    habits: projected,
    pending: pending.filter(op => !op.blocked).length,
    needsReview: pending.filter(op => op.blocked).length,
    busy,
    reload,
    toggleToday,
    markDone,
    create,
    update,
    remove,
    clearError: () => setError(null),
  };
}
