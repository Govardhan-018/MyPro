import {readSnapshotFirst, onOfflineResume} from './offlineStore';
/**
 * The schedules data layer (Roadmap Phase 5).
 *
 * `assistant_schedules` is written from two directions — you, here, and the
 * assistant when it acts on "report me every weekday at 08:30" — so this hook
 * always reads the server's own view rather than keeping a local model.
 */
import { useCallback, useEffect, useState } from 'react';
import type { ScheduleRow } from '@mypro/shared';
import { api, ApiError } from './api';
import { isApiConfigured } from './env';
import { requestShellRearm } from './shell';
import {outbox,uuid,type OutboxOp} from './outbox';

export type ScheduleRunRow = {
  id: string;
  ran_at: string;
  status: 'success' | 'failed' | 'skipped' | 'pending_confirmation' | 'retrying' | string;
  detail: string | null;
  /** The AI reply / email subject (migration 0022). */
  result?: string | null;
  attempt?: number;
};

/** The shape `POST /schedules` and `PATCH /schedules/:id` both validate. */
export interface ScheduleInput extends Record<string, unknown> {
  request_id?: string;
  name: string;
  description?: string;
  action_type: ScheduleRow['action_type'];
  action_payload: Record<string, unknown>;
  channel: string;
  recurrence: ScheduleRow['recurrence'];
  run_at?: string;
  time_of_day?: string;
  days?: number[];
  day_of_month?: number;
  cron_expr?: string;
  timezone: string;
  enabled: boolean;
  requires_confirmation: boolean;
}

/**
 * The API validates a *whole* schedule on PATCH, so an edit as small as
 * flipping `enabled` has to send the row back in full. This rebuilds the
 * input from a row so callers can patch one field without losing the rest.
 */
export function rowToInput(row: ScheduleRow): ScheduleInput {
  const input: ScheduleInput = {
    name: row.name,
    action_type: row.action_type,
    action_payload: row.action_payload ?? {},
    channel: row.channel || 'in_app',
    recurrence: row.recurrence,
    timezone: row.timezone || 'UTC',
    enabled: row.enabled,
    requires_confirmation: row.requires_confirmation,
  };
  if (row.description) input.description = row.description;
  if (row.run_at) input.run_at = row.run_at;
  // The API wants HH:MM[:SS]; Postgres hands back HH:MM:SS.
  if (row.time_of_day) input.time_of_day = row.time_of_day.slice(0, 8);
  if (row.day_of_month) input.day_of_month = row.day_of_month;
  if (row.cron_expr) input.cron_expr = row.cron_expr;
  const days = row.assistant_schedule_days?.map((d) => d.day_of_week);
  if (days?.length) input.days = days;
  return input;
}

/* ------------------------------------------------------------------ */
/* The three scheduling modes — the form model and its mapping          */
/* ------------------------------------------------------------------ */

/** The three things a schedule can do, as the form offers them. */
export type ScheduleMode = 'notify' | 'chat_message' | 'email';
export type RepeatMode = 'once' | 'daily' | 'weekly';

export interface ScheduleForm {
  mode: ScheduleMode;
  /** Remind me: what to be reminded about. AI / Email: the instructions. */
  text: string;
  /** Email only: the destination address. */
  to: string;
  /** 'YYYY-MM-DD', local. Used when repeat = once. */
  date: string;
  /** 'HH:MM', local. */
  time: string;
  repeat: RepeatMode;
  /** 0 = Sunday … 6 = Saturday, for repeat = weekly. */
  days: number[];
  /** Email only: draft it, then wait for approval instead of sending. */
  askFirst: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A fresh form: one hour from now, rounded up to the next quarter hour. */
export function emptyScheduleForm(now = new Date()): ScheduleForm {
  const at = new Date(now.getTime() + 60 * 60_000);
  at.setMinutes(Math.ceil(at.getMinutes() / 15) * 15, 0, 0);
  return {
    mode: 'notify',
    text: '',
    to: '',
    date: localDate(at),
    time: localTime(at),
    repeat: 'once',
    days: [1, 2, 3, 4, 5],
    askFirst: true,
  };
}

/** Whether a row can be edited with the three-mode form. */
export function isFormEditable(row: ScheduleRow): boolean {
  return (
    (row.action_type === 'notify' || row.action_type === 'chat_message' || row.action_type === 'email') &&
    (row.recurrence === 'once' || row.recurrence === 'daily' || row.recurrence === 'weekly')
  );
}

/** Rebuild the form from a row, for editing. */
export function formFromRow(row: ScheduleRow, now = new Date()): ScheduleForm {
  const base = emptyScheduleForm(now);
  const p = row.action_payload ?? {};
  const pick = (...keys: string[]) => {
    for (const k of keys) if (typeof p[k] === 'string' && (p[k] as string).trim()) return p[k] as string;
    return '';
  };
  const at = row.run_at ? new Date(row.run_at) : null;
  let date = base.date, time = row.time_of_day?.slice(0,5) ?? base.time;
  if (at && Number.isFinite(at.getTime())) {
    try {
      const f = new Intl.DateTimeFormat('en-GB', {timeZone: row.timezone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit',hourCycle:'h23'});
      const v = Object.fromEntries(f.formatToParts(at).map(p=>[p.type,p.value]));
      date = `${v.year}-${v.month}-${v.day}`; time = `${v.hour}:${v.minute}`;
    } catch { date = localDate(at); time = localTime(at); }
  }
  return {
    mode: (['notify', 'chat_message', 'email'] as const).includes(row.action_type as ScheduleMode)
      ? (row.action_type as ScheduleMode)
      : 'notify',
    text:
      row.action_type === 'notify'
        ? pick('body', 'message', 'text', 'prompt') || row.name
        : pick('prompt', 'text', 'instructions'),
    to: pick('to'),
    date,
    time,
    repeat: (row.recurrence === 'daily' || row.recurrence === 'weekly' ? row.recurrence : 'once') as RepeatMode,
    days: row.assistant_schedule_days?.map((d) => d.day_of_week).sort((a, b) => a - b) ?? base.days,
    askFirst: row.action_type === 'email' ? row.requires_confirmation : false,
  };
}

/** Convert wall-clock text in an IANA zone, independent of browser timezone.
 * A nonexistent DST time or impossible calendar date is rejected, not normalized.
 */
export function zonedInstant(date: string, time: string, timezone: string): Date | null {
  const requested = `${date}T${time}`;
  const initial = Date.parse(requested + ':00Z');
  if (!Number.isFinite(initial) || new Date(initial).toISOString().slice(0,16) !== requested) return null;
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const wall = (ms: number) => {
      const parts = Object.fromEntries(formatter.formatToParts(ms).map(p => [p.type, p.value]));
      return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    };
    let instant = initial;
    for (let i = 0; i < 4; i++) {
      const shown = wall(instant);
      if (shown === requested) return new Date(instant);
      instant += initial - Date.parse(shown + ':00Z');
    }
    return null;
  } catch { return null; }
}

/**
 * Turn the form into what the API validates — or say what is missing. Pure,
 * so every rule is unit-tested; the server re-checks the same rules.
 */
export function buildScheduleInput(
  form: ScheduleForm,
  timezone: string,
  now = new Date(),
): { input: ScheduleInput } | { error: string; field: 'text' | 'to' | 'when' | 'days' } {
  const text = form.text.trim();
  if (!text) {
    return {
      field: 'text',
      error:
        form.mode === 'notify'
          ? 'Say what you want to be reminded about.'
          : form.mode === 'chat_message'
            ? 'Describe what the AI should do.'
            : 'Describe what the email should say.',
    };
  }
  if (text.length > 5000) return {field: 'text', error: 'Keep the text to 5,000 characters or fewer.'};
  const to = form.to.trim();
  if (form.mode === 'email' && !EMAIL_RE.test(to)) {
    return { field: 'to', error: 'Enter a valid email address to send to.' };
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.time)) return { field: 'when', error: 'Choose a time.' };
  if (form.repeat === 'weekly' && !form.days.length) {
    return { field: 'days', error: 'Pick at least one day.' };
  }

  let runAt: string | undefined;
  if (form.repeat === 'once') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return { field: 'when', error: 'Choose a date.' };
    // Parsed as *local* time — the zone the user is looking at.
    const at = zonedInstant(form.date, form.time, timezone);
    if (!at || !Number.isFinite(at.getTime())) return { field: 'when', error: 'That date or time is not valid.' };
    if (at.getTime() <= now.getTime()) {
      return { field: 'when', error: 'That time has already passed — pick a time in the future.' };
    }
    runAt = at.toISOString();
  }

  const short = (v: string, n: number) => (v.length > n ? `${v.slice(0, n - 1)}…` : v);
  const name =
    form.mode === 'email' ? short(`Email to ${to}`, 120) : short(text.replace(/\s+/g, ' '), 120);
  const action_payload: Record<string, unknown> =
    form.mode === 'notify'
      ? { title: 'Reminder', body: text }
      : form.mode === 'chat_message'
        ? { prompt: text }
        : { to, prompt: text };

  const input: ScheduleInput = {
    name,
    action_type: form.mode,
    action_payload,
    channel: form.mode === 'email' ? 'email' : 'push',
    recurrence: form.repeat,
    timezone,
    enabled: true,
    // Only an email can be held for approval; a reminder or an AI reply in
    // your own chat has nothing outward to approve.
    requires_confirmation: form.mode === 'email',
  };
  if (runAt) input.run_at = runAt;
  else input.time_of_day = form.time;
  if (form.repeat === 'weekly') input.days = [...new Set(form.days)].sort((a, b) => a - b);
  return { input };
}

function message(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : fallback;
}

export interface SchedulesState {
  savedAt?: string | null;
  items: ScheduleRow[];
  pending?: Extract<OutboxOp,{kind:'schedule.change'}>[];
  loading: boolean;
  error: string | null;
  configured: boolean;
  reload: () => Promise<void>;
  create: (input: ScheduleInput) => Promise<void>;
  update: (id: string, input: ScheduleInput) => Promise<void>;
  setEnabled: (row: ScheduleRow, enabled: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  runs: (id: string) => Promise<ScheduleRunRow[]>;
}

export function useSchedules(enabled: boolean): SchedulesState {
  const configured = isApiConfigured;
  const active = configured && enabled;
  const [items, setItems] = useState<ScheduleRow[]>([]);
  const [pending,setPending]=useState(()=>outbox.pendingSchedules());
  const [savedAt,setSavedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(active);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!active) return;
    setError(null);
    try {
      setItems(await readSnapshotFirst("schedules", () => api.schedules.list(), ({value,savedAt}) => { setItems(value);setSavedAt(savedAt);setLoading(false); }));
      setSavedAt(null);
    } catch (caught) {
      setError(message(caught, 'Could not load your schedules.'));
    } finally {
      setLoading(false);
    }
  }, [active]);

  useEffect(() => {
    if (!active) {
      setLoading(false);
      return;
    }
    void load();
    // A run just happened (its notification arrived), or the app came back to
    // the foreground: statuses may have moved on.
    const refresh = () => void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const stopResume = onOfflineResume(refresh);
    window.addEventListener('mypro:schedules-updated', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopResume();
      window.removeEventListener('mypro:schedules-updated', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, load]);

  useEffect(()=>{const off=outbox.subscribe(()=>setPending(outbox.pendingSchedules()));const applied=outbox.onApplied(op=>{if(op.kind==='schedule.change')void load();});return()=>{off();applied();};},[load]);

  const run = async (work: () => Promise<unknown>, fallback: string) => {
    setError(null);
    try {
      await work();
      // A reminder created/edited/removed must reach the phone's clock now,
      // not on its next launch — or a reminder set for ten minutes from now,
      // with the app then closed, never fires.
      requestShellRearm();
      await load();
    } catch (caught) {
      setError(message(caught, fallback));
      throw caught;
    }
  };

  const queue=(action:'create'|'edit'|'delete',input?:ScheduleInput,id?:string)=>{
    const before=id?items.find(s=>s.id===id):undefined;
    const valid=(r:Pick<ScheduleRow,'action_type'|'channel'>)=>['notify','chat_message'].includes(r.action_type)&&['push','in_app'].includes(r.channel);
    if(input&&!valid(input)||before&&!valid(before))throw new Error('This schedule requires a connection.');
    if(action!=='create'&&!before?.revision)throw new Error('Refresh this schedule online first.');
    const scheduleId=id??input?.request_id??uuid();
    if(outbox.pendingSchedules().some(op=>op.scheduleId===scheduleId))throw new Error('This schedule already has a change waiting for sync.');
    if(!outbox.push({kind:'schedule.change',scheduleId,action,expected:before?.revision,input,name:input?.name??before?.name??'Schedule'}))
      throw new Error('Could not store this change on your device.');
  };
  const ensureNoPending=(id:string)=>{if(outbox.pendingSchedules().some(op=>op.scheduleId===id))throw new Error('This schedule already has a change waiting for sync.');};
  return {
    savedAt,
    items,
    pending,
    loading,
    error,
    configured,
    reload: load,
    create: async(input) => {if(navigator.onLine===false){queue('create',input);return;}return run(() => api.schedules.create(input), 'Could not create that schedule.');},
    update: async(id,input) => {ensureNoPending(id);if(navigator.onLine===false){queue('edit',input,id);return;}return run(() => api.schedules.update(id,input), 'Could not update that schedule.');},
    setEnabled: async(row,next) => {ensureNoPending(row.id);const input={...rowToInput(row),enabled:next};if(navigator.onLine===false){queue('edit',input,row.id);return;}return run(()=>api.schedules.update(row.id,input),'Could not change that schedule.');},
    remove: async(id) => {ensureNoPending(id);if(navigator.onLine===false){queue('delete',undefined,id);return;}return run(() => api.schedules.remove(id), 'Could not delete that schedule.');},
    runs: async (id) => (await api.schedules.runs(id)) as ScheduleRunRow[],
  };
}
