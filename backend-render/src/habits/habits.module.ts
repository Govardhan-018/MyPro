import {
  BadRequestException, ConflictException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SupabaseService } from '../common/supabase.service';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { many, none, one } from '../common/crud';
import { NodesModule } from '../nodes/nodes.module';
import { AgentClient } from '../nodes/agent-client.service';
import {
  frequencyLabel,
  localDate,
  localTime,
  normalizeTime,
  summarizeHabit,
  type HabitCadence,
  type HabitSummary,
} from './habit-engine';

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

/** The pastel accents the UI offers; anything else is a typo. */
export const HABIT_ACCENTS = ['lavender', 'mint', 'amber', 'lime', 'sky', 'coral'] as const;

const habitInput = z
  .object({
    title: z.string().trim().min(1, 'Give the habit a name').max(80),
    icon: z.string().regex(/^[a-z0-9-]{1,40}$/, 'Unknown icon').default('sparkles'),
    accent_color: z.enum(HABIT_ACCENTS).default('lavender'),
    frequency_type: z.enum(['daily', 'every_n_days', 'weekly', 'custom', 'times_per_week']),
    interval_days: z.number().int().min(1).max(365).optional(),
    custom_days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    weekly_target: z.number().int().min(1).max(7).nullable().optional(),
    show_every_day: z.boolean().default(false),
    reminder_enabled: z.boolean().default(false),
    reminder_time: z.string().nullable().optional(),
    archived: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.frequency_type === 'every_n_days' && !v.interval_days) {
      ctx.addIssue({ code: 'custom', message: 'Pick how many days apart', path: ['interval_days'] });
    }
    if (v.frequency_type === 'custom' && !v.custom_days?.length && !v.interval_days) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick days of the week or an "every N days" interval',
        path: ['custom_days'],
      });
    }
    if (v.frequency_type === 'times_per_week' && !v.weekly_target) {
      ctx.addIssue({ code: 'custom', message: 'Pick how many times a week', path: ['weekly_target'] });
    }
    if (v.reminder_time != null && !normalizeTime(v.reminder_time)) {
      ctx.addIssue({ code: 'custom', message: 'Reminder time must be HH:mm', path: ['reminder_time'] });
    }
    if (v.reminder_enabled && !normalizeTime(v.reminder_time ?? null)) {
      ctx.addIssue({ code: 'custom', message: 'Pick a time for the reminder', path: ['reminder_time'] });
    }
  });
type HabitInput = z.infer<typeof habitInput>;

const offlineMetadata = z.object({
  expected:z.string().datetime({offset:true}),
  patch:z.object({
    title:z.string().trim().min(1).max(80).optional(),
    icon:z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
    accent_color:z.enum(HABIT_ACCENTS).optional(),
  }).strict().refine(p=>Object.keys(p).length>0,'Missing habit changes'),
}).strict();

const toggleInput = z.object({
  /** If sent, must be today — the only date that may ever change. */
  date: z.string().optional(),
  /** Set this state (idempotent). Omitted, the current state flips. */
  done: z.boolean().optional(),
});

/** zod's message as a 400, not the 500 an uncaught ZodError would be. */
function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const res = schema.safeParse(body ?? {});
  if (!res.success) {
    throw new BadRequestException(res.error.issues[0]?.message ?? 'Invalid request');
  }
  return res.data;
}

/**
 * One frequency, stored one way. Daily is interval 1, weekly is 7; custom is
 * either weekdays (interval kept at 1) or an every-N interval (no weekdays).
 */
export function normalizeCadence(v: HabitInput): {
  frequency_type: HabitInput['frequency_type'];
  interval_days: number;
  custom_days: number[];
  weekly_target: number | null;
} {
  const plain = (
    frequency_type: HabitInput['frequency_type'],
    interval_days: number,
    custom_days: number[] = [],
  ) => ({ frequency_type, interval_days, custom_days, weekly_target: null });
  switch (v.frequency_type) {
    case 'times_per_week':
      return {
        frequency_type: 'times_per_week',
        interval_days: 1,
        custom_days: [],
        weekly_target: v.weekly_target ?? 3,
      };
    case 'daily':
      return plain('daily', 1);
    case 'weekly':
      return plain('weekly', 7);
    case 'every_n_days': {
      const n = v.interval_days ?? 2;
      // "Every 1 day" is daily; "every 7" is weekly. Store them as such.
      if (n === 1) return plain('daily', 1);
      if (n === 7) return plain('weekly', 7);
      return plain('every_n_days', n);
    }
    case 'custom': {
      const days = [...new Set(v.custom_days ?? [])].sort((a, b) => a - b);
      if (days.length) return plain('custom', 1, days);
      return plain('custom', v.interval_days ?? 1);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Rows                                                                */
/* ------------------------------------------------------------------ */

interface DbHabit {
  id: string;
  user_id: string;
  title: string;
  icon: string;
  accent_color: string;
  frequency_type: HabitInput['frequency_type'];
  interval_days: number;
  weekly_target?: number | null;
  show_every_day?: boolean | null;
  start_date: string;
  reminder_enabled: boolean;
  reminder_time: string | null;
  last_notified_date: string | null;
  next_run_at?: string | null;
  archived: boolean;
  sort_order: number;
  created_at: string;
  updated_at?: string;
  habit_days?: { day_of_week: number }[] | null;
}

export interface HabitView {
  id: string;
  title: string;
  icon: string;
  accent_color: string;
  frequency_type: HabitInput['frequency_type'];
  interval_days: number;
  custom_days: number[];
  weekly_target: number | null;
  show_every_day: boolean;
  start_date: string;
  reminder_enabled: boolean;
  reminder_time: string | null;
  last_notified_date: string | null;
  next_run_at?: string | null;
  archived: boolean;
  sort_order: number;
  created_at: string;
  updated_at?: string;
  logs: string[];
}

const SELECT = '*, habit_days(day_of_week)';
/** PostgREST caps a response (1000 rows by default); page past it. */
const PAGE = 1000;

function toView(row: DbHabit, logs: string[]): HabitView {
  return {
    id: row.id,
    title: row.title,
    icon: row.icon,
    accent_color: row.accent_color,
    frequency_type: row.frequency_type,
    interval_days: row.interval_days,
    custom_days: (row.habit_days ?? []).map((d) => d.day_of_week).sort((a, b) => a - b),
    weekly_target: row.weekly_target ?? null,
    show_every_day: row.show_every_day ?? false,
    start_date: row.start_date,
    reminder_enabled: row.reminder_enabled,
    reminder_time: normalizeTime(row.reminder_time),
    last_notified_date: row.last_notified_date,
    next_run_at:row.next_run_at,
    archived: row.archived,
    sort_order: row.sort_order,
    created_at: row.created_at,
    updated_at: row.updated_at,
    logs,
  };
}

export function cadenceOf(
  h: Pick<HabitView, 'frequency_type' | 'interval_days' | 'custom_days' | 'start_date' | 'weekly_target'>,
): HabitCadence {
  return {
    frequency_type: h.frequency_type,
    interval_days: h.interval_days,
    custom_days: h.custom_days,
    start_date: h.start_date,
    weekly_target: h.weekly_target,
  };
}

/* ------------------------------------------------------------------ */
/* The coach line                                                      */
/* ------------------------------------------------------------------ */

export const COACH_SYSTEM = [
  'You are a sharp, warm habit coach inside a personal app.',
  'Reply with ONE or TWO short sentences (max 40 words total) about the habit data you are given.',
  'Be specific: cite the streak, the cadence, or a pattern in the dates. Encourage without gushing.',
  'If the streak is at risk today, say so plainly. Never invent numbers or dates you were not given.',
  'No greetings, no emoji, no quotes, no markdown, no lists.',
].join(' ');

export function coachFacts(
  habit: Pick<HabitView, 'title' | 'frequency_type' | 'interval_days' | 'custom_days' | 'start_date' | 'weekly_target'>,
  summary: HabitSummary,
  logs: string[],
  today: string,
): string {
  const recent = logs.filter((d) => d > shiftIso(today, -14) && d <= today);
  return [
    `Habit: ${habit.title}`,
    `Frequency: ${frequencyLabel(cadenceOf(habit))}`,
    `Today: ${today} (${summary.doneToday ? 'done' : summary.dueToday ? 'due, not done yet' : 'not due'})`,
    ...(summary.week ? [`This week (Mon–Sun): ${summary.week.done} of ${summary.week.target} done`] : []),
    `Current streak: ${summary.current} ${summary.unit}${summary.current === 1 ? '' : 's'}`,
    `Best streak: ${summary.best}`,
    `Streak at risk today: ${summary.atRisk ? 'yes' : 'no'}`,
    `30-day consistency: ${summary.consistency30 === null ? 'not enough history' : `${summary.consistency30}%`}`,
    `Completions in the last 14 days: ${recent.length ? recent.join(', ') : 'none'}`,
    `Tracking since: ${habit.start_date}`,
  ].join('\n');
}

function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Trim a model reply to the one or two sentences the card has room for. */
export function tidyCoachLine(raw: string): string {
  let text = raw.replace(/\s+/g, ' ').replace(/^["'“”\s]+|["'“”\s]+$/g, '').trim();
  const sentences = text.match(/[^.!?]+[.!?]+/g);
  if (sentences && sentences.length > 2) text = sentences.slice(0, 2).join('').trim();
  if (text.length > 260) text = `${text.slice(0, 257).replace(/\s+\S*$/, '')}…`;
  return text;
}

/** The rule-based line, for when the agent is asleep. Never cached. */
export function fallbackCoachLine(title: string, s: HabitSummary): string {
  const unit = (n: number) => `${n} ${s.unit}${n === 1 ? '' : 's'}`;
  if (s.doneToday && s.current >= 2 && s.current >= s.best) {
    return `${unit(s.current)} and counting — that's your best run of ${title} yet.`;
  }
  if (s.doneToday) return `${title} is done for today. ${unit(s.current)} in a row — keep the chain going.`;
  if (s.atRisk) return `Your ${unit(s.current)} streak ends tonight unless ${title} gets done today.`;
  if (s.current > 0) return `${unit(s.current)} strong. Next one is due ${s.nextDue ?? 'soon'}.`;
  if (s.best > 0) return `You've hit ${unit(s.best)} in a row before — today is a good day to start again.`;
  return `Every streak starts with one. Mark ${title} done today to light the first flame.`;
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

@Injectable()
export class HabitsService {
  private readonly logger = new Logger(HabitsService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly agent: AgentClient,
  ) {}

  /** The user's zone and today in it — the single authority on "today". */
  async clock(user: AuthUser): Promise<{ timezone: string; today: string; time: string }> {
    const db = this.supabase.forUser(user.token);
    const { data } = await db.from('profiles').select('timezone').eq('user_id', user.id).maybeSingle();
    const timezone = (data as { timezone?: string } | null)?.timezone || 'UTC';
    const now = new Date();
    return { timezone, today: localDate(now, timezone), time: localTime(now, timezone) };
  }

  private async logsFor(user: AuthUser, habitIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(habitIds.map((id) => [id, []]));
    if (!habitIds.length) return out;
    const db = this.supabase.forUser(user.token);
    for (let from = 0; ; from += PAGE) {
      const rows = many<{ habit_id: string; completed_date: string }>(
        await db
          .from('habit_logs')
          .select('habit_id, completed_date')
          .in('habit_id', habitIds)
          .order('completed_date')
          .order('habit_id')
          .range(from, from + PAGE - 1),
      );
      for (const r of rows) out.get(r.habit_id)?.push(r.completed_date);
      if (rows.length < PAGE) break;
    }
    return out;
  }

  async list(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    const [clock, rows] = await Promise.all([
      this.clock(user),
      db
        .from('habits')
        .select(SELECT)
        .eq('archived', false)
        .order('sort_order')
        .order('created_at')
        .then((res) => many<DbHabit>(res)),
    ]);
    const logs = await this.logsFor(user, rows.map((r) => r.id));
    return {
      today: clock.today,
      timezone: clock.timezone,
      habits: rows.map((r) => toView(r, logs.get(r.id) ?? [])),
    };
  }

  private async row(user: AuthUser, id: string): Promise<DbHabit> {
    if (!z.string().uuid().safeParse(id).success) throw new NotFoundException('No such habit');
    const db = this.supabase.forUser(user.token);
    const res = await db.from('habits').select(SELECT).eq('id', id).maybeSingle();
    if (res.error) throw new BadRequestException(res.error.message);
    if (!res.data) throw new NotFoundException('No such habit');
    return res.data as DbHabit;
  }

  async get(user: AuthUser, id: string) {
    const [clock, row] = await Promise.all([this.clock(user), this.row(user, id)]);
    const logs = await this.logsFor(user, [id]);
    return { today: clock.today, timezone: clock.timezone, habit: toView(row, logs.get(id) ?? []) };
  }

  /**
   * A reminder set (or moved) to a time already past today must not fire the
   * instant it is saved — it starts tomorrow. One that is still ahead fires
   * today as normal.
   */
  private reminderMark(
    input: Pick<HabitInput, 'reminder_enabled' | 'reminder_time'>,
    clock: { today: string; time: string },
  ): string | null {
    const time = normalizeTime(input.reminder_time ?? null);
    if (!input.reminder_enabled || !time) return null;
    return time <= clock.time ? clock.today : null;
  }

  async create(user: AuthUser, body: unknown) {
    const input = parse(habitInput, body);
    const cadence = normalizeCadence(input);
    const clock = await this.clock(user);
    const db = this.supabase.forUser(user.token);
    const created = one<{ id: string }>(
      await db
        .from('habits')
        .insert({
          user_id: user.id,
          title: input.title,
          icon: input.icon,
          accent_color: input.accent_color,
          frequency_type: cadence.frequency_type,
          interval_days: cadence.interval_days,
          ...(cadence.weekly_target ? { weekly_target: cadence.weekly_target } : {}),
          // Only when switched on, so a database without 0029 still creates.
          ...(input.show_every_day ? { show_every_day: true } : {}),
          start_date: clock.today,
          reminder_enabled: input.reminder_enabled,
          reminder_time: normalizeTime(input.reminder_time ?? null),
          last_notified_date: this.reminderMark(input, clock),
        })
        .select('id')
        .single(),
    );
    await this.replaceDays(user, created.id, cadence.custom_days);
    return this.get(user, created.id);
  }

  /**
   * PATCH merges onto the stored habit and validates the whole — frequency
   * rules span several fields, so a partial check would let a half-changed
   * cadence through.
   */
  async update(user: AuthUser, id: string, body: unknown) {
    const existing = toView(await this.row(user, id), []);
    const patch = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const merged = parse(habitInput, {
      title: existing.title,
      icon: existing.icon,
      accent_color: existing.accent_color,
      frequency_type: existing.frequency_type,
      interval_days: existing.interval_days,
      custom_days: existing.custom_days,
      weekly_target: existing.weekly_target,
      show_every_day: existing.show_every_day,
      reminder_enabled: existing.reminder_enabled,
      reminder_time: existing.reminder_time,
      archived: existing.archived,
      ...patch,
    });
    const cadence = normalizeCadence(merged);
    const clock = await this.clock(user);

    const reminderTime = normalizeTime(merged.reminder_time ?? null);
    const reminderChanged =
      merged.reminder_enabled !== existing.reminder_enabled || reminderTime !== existing.reminder_time;

    const db = this.supabase.forUser(user.token);
    // last_notified_date also marks a newly saved past time. Only a real
    // durable job can make that marker survive moving the time forward.
    let reminderMark=this.reminderMark(merged,clock);
    if(reminderChanged && existing.last_notified_date===clock.today){
      const job=await this.supabase.admin.from('notification_jobs').select('status').eq('user_id',user.id).eq('occurrence_key',`habit:${id}:${clock.today}`).maybeSingle();
      if(job.error)throw new BadRequestException(job.error.message);
      if(job.data && ['sent','sending','uncertain'].includes(job.data.status))reminderMark=clock.today;
    }
    none(
      await db
        .from('habits')
        .update({
          title: merged.title,
          icon: merged.icon,
          accent_color: merged.accent_color,
          frequency_type: cadence.frequency_type,
          interval_days: cadence.interval_days,
          // Written only when a habit has (or had) one, so a database without
          // migration 0028 keeps working for every other frequency.
          ...(cadence.weekly_target || existing.weekly_target
            ? { weekly_target: cadence.weekly_target }
            : {}),
          ...(merged.show_every_day !== existing.show_every_day
            ? { show_every_day: merged.show_every_day }
            : {}),
          reminder_enabled: merged.reminder_enabled,
          reminder_time: reminderTime,
          archived: merged.archived ?? false,
          ...(reminderChanged ? { last_notified_date: reminderMark } : {}),
        })
        .eq('id', id),
    );
    const daysChanged = cadence.custom_days.join() !== existing.custom_days.join();
    if (daysChanged) await this.replaceDays(user, id, cadence.custom_days);
    return this.get(user, id);
  }

  async remove(user: AuthUser, id: string) {
    await this.row(user, id); // 404 rather than a silent no-op
    const db = this.supabase.forUser(user.token);
    return none(await db.from('habits').delete().eq('id', id));
  }

  /** Compare-and-set only presentation fields; never change cadence, reminder
   * timing, archived state or logs through an offline metadata request.
   * An identical current value is a safe readback after a lost reply. */
  async editOfflineMetadata(user:AuthUser,id:string,body:unknown) {
    const {expected,patch}=parse(offlineMetadata,body);
    const before=await this.row(user,id);
    const matches=(row:DbHabit)=>Object.entries(patch).every(([key,value])=>row[key as keyof DbHabit]===value);
    if(before.archived)throw new ConflictException('Habit no longer active');
    if(!matches(before)){
      if(!before.updated_at||Date.parse(before.updated_at)!==Date.parse(expected))throw new ConflictException('Habit version changed');
      const db=this.supabase.forUser(user.token);
      const res=await db.from('habits').update(patch).eq('id',id).eq('updated_at',expected).eq('archived',false).select('id').maybeSingle();
      if(res.error)throw new BadRequestException(res.error.message);
      if(!res.data)throw new ConflictException('Habit version changed');
    }
    const result=await this.get(user,id);
    if(!Object.entries(patch).every(([key,value])=>result.habit[key as keyof HabitView]===value)||result.habit.archived)
      throw new ConflictException('Habit changed during sync');
    return result;
  }

  /**
   * The only write to a habit's history, and only ever for today.
   *
   * `today` is resolved here, in the user's profile timezone — never taken
   * from the client. A request that names any other date is refused (403),
   * so past days stay permanently locked however the request arrives.
   */
  async toggleToday(user: AuthUser, id: string, body: unknown) {
    const input = parse(toggleInput, body);
    const clock = await this.clock(user);
    if (input.date !== undefined && input.date !== clock.today) {
      throw new ForbiddenException(
        `Only today (${clock.today}) can be marked or revoked — past days are locked.`,
      );
    }
    const habit = await this.row(user, id);
    if (habit.archived) throw new BadRequestException('Unarchive this habit to track it.');

    const db = this.supabase.forUser(user.token);
    const existing = await db
      .from('habit_logs')
      .select('id')
      .eq('habit_id', id)
      .eq('completed_date', clock.today)
      .maybeSingle();
    if (existing.error) throw new BadRequestException(existing.error.message);

    const target = input.done ?? !existing.data;
    if (target && !existing.data) {
      none(
        await db.from('habit_logs').upsert(
          {
            habit_id: id,
            user_id: user.id,
            completed_date: clock.today,
            completed_at: new Date().toISOString(),
          },
          { onConflict: 'habit_id,completed_date', ignoreDuplicates: true },
        ),
      );
    } else if (!target && existing.data) {
      none(
        await db.from('habit_logs').delete().eq('habit_id', id).eq('completed_date', clock.today),
      );
    }
    return this.get(user, id);
  }

  /** The explicit one-hour snooze is a separate, idempotent occurrence. */
  async snooze(user: AuthUser, id: string, body: unknown) {
    const {date}=parse(z.object({date:z.string()}),body);
    const {habit,today,timezone}=await this.get(user,id);
    const due=new Date(Date.now()+600_000);
    const summary=summarizeHabit(habit,habit.logs,today);
    if(date!==today || localDate(due,timezone)!==today || !habit.reminder_enabled || habit.archived || summary.doneToday || !summary.dueToday)
      throw new BadRequestException('This habit no longer needs a reminder today.');
    const key=`habit:${id}:${date}:snooze`;
    const db=this.supabase.admin;
    const r=await db.from('notification_jobs').upsert({user_id:user.id,occurrence_key:key,category:'habit_nudge',automatic:false,due_at:due.toISOString(),next_attempt_at:due.toISOString(),payload:{kind:'habit_nudge',title:habit.title,body:'Still due today.',deeplink:`/habits?habit=${id}`,data:{habit_id:id,date,reminder_time:habit.reminder_time??""},fanOut:true}},{onConflict:'user_id,occurrence_key',ignoreDuplicates:true});
    if(r.error)throw new BadRequestException(r.error.message);
    const saved=one<{due_at:string}>(await db.from('notification_jobs').select('due_at').eq('user_id',user.id).eq('occurrence_key',key).single());
    return {at:saved.due_at};
  }

  /**
   * One or two sentences from the lightest configured model, cached by
   * (habit, today, streak, log count) so a repeat open costs nothing. When the
   * agent is asleep the answer is a rule-based line that is NOT cached, so the
   * real one replaces it once the agent is back.
   */
  async insight(user: AuthUser, id: string) {
    const { today, habit } = await this.get(user, id);
    const summary = summarizeHabit(cadenceOf(habit), habit.logs, today);
    const key = `${today}|${summary.current}|${habit.logs.length}`;
    const db = this.supabase.forUser(user.token);

    const cached = await db
      .from('habit_insights')
      .select('cache_key, text')
      .eq('habit_id', id)
      .maybeSingle();
    const row = cached.data as { cache_key: string; text: string } | null;
    if (row && row.cache_key === key) return { text: row.text, source: 'ai' as const, cached: true };

    try {
      const raw = await this.agent.complete({
        userId: user.id,
        system: COACH_SYSTEM,
        messages: [{ role: 'user', content: coachFacts(habit, summary, habit.logs, today) }],
        tier: 'light',
        temperature: 0.7,
        timeoutMs: 15_000,
      });
      const text = tidyCoachLine(raw);
      if (!text) throw new Error('empty');
      const saved = await db
        .from('habit_insights')
        .upsert({ habit_id: id, user_id: user.id, cache_key: key, text, created_at: new Date().toISOString() });
      if (saved.error) this.logger.warn(`could not cache habit insight: ${saved.error.message}`);
      return { text, source: 'ai' as const, cached: false };
    } catch (err) {
      this.logger.debug(`habit insight fell back: ${err instanceof Error ? err.message : String(err)}`);
      return { text: fallbackCoachLine(habit.title, summary), source: 'fallback' as const, cached: false };
    }
  }

  private async replaceDays(user: AuthUser, habitId: string, days: number[]) {
    const db = this.supabase.forUser(user.token);
    none(await db.from('habit_days').delete().eq('habit_id', habitId));
    if (!days.length) return;
    none(
      await db
        .from('habit_days')
        .insert(days.map((day_of_week) => ({ habit_id: habitId, day_of_week }))),
    );
  }
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

@Controller('habits')
@UseGuards(AuthGuard)
export class HabitsController {
  constructor(private readonly habits: HabitsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.habits.list(user);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.habits.create(user, body);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.habits.get(user, id);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.habits.update(user, id, body);
  }

  @Post(':id/offline-metadata')
  editOfflineMetadata(@CurrentUser() user:AuthUser,@Param('id') id:string,@Body() body:unknown) {
    return this.habits.editOfflineMetadata(user,id,body);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.habits.remove(user, id);
  }

  /** Mark or revoke today. 403 for any other date. */
  @Post(':id/toggle-today')
  toggleToday(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.habits.toggleToday(user, id, body);
  }

  @Post(':id/snooze')
  snooze(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.habits.snooze(user,id,body);
  }

  @Get(':id/insight')
  insight(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.habits.insight(user, id);
  }
}

@Module({
  imports: [NodesModule],
  controllers: [HabitsController],
  providers: [HabitsService],
})
export class HabitsModule {}
