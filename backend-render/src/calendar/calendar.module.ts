import {
  BadRequestException, ConflictException,
  Body, Controller, Delete, Get, Injectable, Module, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { DateTime, IANAZone } from 'luxon';
import { patchOf } from '../common/zod-patch';
import { SupabaseService } from '../common/supabase.service';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { many, none, one } from '../common/crud';

const reminder = z.object({
  minutes_before: z.number().int().min(0).max(40_320),
  channel: z.enum(['push', 'telegram', 'email', 'in_app']).default('push'),
});

const createEvent = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(5000).nullable().optional(),
  starts_at: z.string().datetime(),
  ends_at: z.string().datetime().nullable().optional(),
  all_day: z.boolean().default(false),
  location: z.string().max(300).nullable().optional(),
  /** Appointment or nudge — one store for both (migration 0025). */
  kind: z.enum(['event', 'reminder']).optional(),
  category_id: z.string().uuid().optional(),
  reminders: z.array(reminder).max(10).optional(),
  reminder_offset_minutes: z.number().int().min(0).max(2_147_483_647).nullable().optional(),
  reminder_at: z.string().datetime({ offset: true }).nullable().optional(),
  reminder_timezone: z.string().refine(IANAZone.isValidZone, 'Choose a valid timezone').optional(),
  recurrence: z.enum(['once','daily','weekly','monthly']).optional(),
});
const patchEvent = patchOf(createEvent);
const offlineChangeEvent = z.object({
  operation: z.string().uuid(),
  expected: z.string().datetime({offset:true}),
  action: z.enum(['edit','delete','complete','uncomplete']),
  patch: patchOf(createEvent.omit({reminders:true})).strict().optional(),
}).strict();
// Only single-occurrence modern reminder fields are replayable in one
// database write. Legacy replaceReminders is deliberately excluded.
const offlineCreateEvent = createEvent.omit({ reminders: true }).extend({
  id: z.string().uuid(),
  recurrence: z.literal('once').default('once'),
}).strict();

export function matchesOfflineEvent(row: Record<string, unknown>, input: Record<string, unknown>): boolean {
  return Object.entries(input).every(([key, value]) => {
    if (value === undefined) return true;
    if (value === null) return row[key] == null;
    if (['starts_at','ends_at','reminder_at'].includes(key) && typeof value === 'string')
      return typeof row[key] === 'string' && Date.parse(row[key] as string) === Date.parse(value);
    return row[key] === value;
  });
}

const SELECT = '*, event_reminders(*), event_categories(name, tone)';

/** PostgREST's answer when a column is missing, i.e. migration 0025 not applied. */
const missingKind = (error: { message: string } | null) =>
  Boolean(error && /kind/.test(error.message) && /column/i.test(error.message));

/**
 * How long after an event starts it may be marked done. "On the day, after the
 * time, roughly a 12-hour window." An all-day event has no start time, so its
 * window is the whole day it falls on.
 */
const DONE_WINDOW_MS = 12 * 60 * 60_000;
const DONE_WINDOW_ALL_DAY_MS = 24 * 60 * 60_000;

/** Whether `now` is inside the window in which `event` may be marked done. */
export function completionWindow(
  event: { starts_at: string; all_day?: boolean | null },
  now: number = Date.now(),
): { open: boolean; reason?: 'too_early' | 'too_late' } {
  const start = new Date(event.starts_at).getTime();
  if (!Number.isFinite(start)) return { open: false, reason: 'too_early' };
  if (now < start) return { open: false, reason: 'too_early' };
  const windowMs = event.all_day ? DONE_WINDOW_ALL_DAY_MS : DONE_WINDOW_MS;
  if (now > start + windowMs) return { open: false, reason: 'too_late' };
  return { open: true };
}

/**
 * Whether an event may still be *edited*. Only before it starts — once the time
 * has passed the event is history (you mark it done or delete it, you do not
 * rewrite it). An all-day event stays editable through its day, since it has no
 * start time to pass.
 */
export function isEventEditable(
  event: { starts_at: string; all_day?: boolean | null },
  now: number = Date.now(),
): boolean {
  const start = new Date(event.starts_at).getTime();
  if (!Number.isFinite(start)) return true;
  const grace = event.all_day ? DONE_WINDOW_ALL_DAY_MS : 0;
  return now < start + grace;
}

type CalendarSeriesRow = { id: string; starts_at: string; ends_at?: string | null; all_day?: boolean | null; recurrence?: string; reminder_timezone?: string | null; completed_at?: string | null; [key: string]: unknown };

/** Series views are projections; the database stores one series and its alert. */
export function expandCalendarSeries(row: CalendarSeriesRow, from?: string, to?: string): CalendarSeriesRow[] {
  if (!row.recurrence || row.recurrence === 'once' || !from || !to) return [row];
  const zone = row.all_day ? 'UTC' : row.reminder_timezone || 'Asia/Kolkata';
  const base = DateTime.fromISO(row.starts_at, {zone});
  const first = DateTime.fromISO(from, {zone});
  const last = DateTime.fromISO(to, {zone});
  if (!base.isValid || !first.isValid || !last.isValid) return [];
  const duration = row.ends_at ? Date.parse(row.ends_at) - base.toMillis() : null;
  let day = first.startOf('day') < base.startOf('day') ? base.startOf('day') : first.startOf('day');
  const out: CalendarSeriesRow[] = [];
  while (day <= last && out.length < 400) {
    const at = day.set({ hour: base.hour, minute: base.minute, second: base.second, millisecond: base.millisecond });
    if (at >= base && at >= first && at <= last && (row.recurrence === 'daily' ||
        (row.recurrence === 'weekly' && day.weekday === base.weekday) ||
        (row.recurrence === 'monthly' && day.day === base.day))) {
      const start = at.toUTC().toISO()!;
      out.push({...row, id: `${row.id}:${start}`, series_id: row.id, starts_at: start,
        ends_at: duration === null ? null : new Date(at.toMillis()+duration).toISOString(), completed_at: null});
    }
    day = day.plus({days:1});
  }
  return out;
}

@Injectable()
export class CalendarService {
  constructor(private readonly supabase: SupabaseService) {}

  async list(user: AuthUser, from?: string, to?: string) {
    const db = this.supabase.forUser(user.token);
    let q = db.from('calendar_events').select(SELECT).order('starts_at');
    if (from) from = z.string().datetime({offset:true}).parse(from);
    if (to) to = z.string().datetime({offset:true}).parse(to);
    // Repeating series can begin before the requested month.
    if (from) q = q.or(`starts_at.gte.${from},recurrence.neq.once`);
    if (to) q = q.lte('starts_at', to);
    const result = await q;
    // Old deployments can still list legacy events while migration rolls out.
    if (result.error && /recurrence/.test(result.error.message)) {
      let legacy = db.from('calendar_events').select(SELECT).order('starts_at');
      if (from) legacy = legacy.gte('starts_at', from);
      if (to) legacy = legacy.lte('starts_at', to);
      return many(await legacy);
    }
    const rows = many(result) as unknown as CalendarSeriesRow[];
    return rows.flatMap(row => expandCalendarSeries(row, from, to));
  }

  async get(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return one(await db.from('calendar_events').select(SELECT).eq('id', id).maybeSingle());
  }

  async createOffline(user: AuthUser, row: z.infer<typeof offlineCreateEvent>) {
    const db = this.supabase.forUser(user.token);
    // A receipt and its event commit together. A deleted event must never
    // be recreated by an old outbox retry. Migration 0049 is required.
    const result = await db.rpc('create_offline_calendar_event', { p_event: row });
    if (result.error) {
      if (/receipt conflicts|no longer exists/.test(result.error.message)) throw new ConflictException(result.error.message);
      if (/create_offline_calendar_event.*schema cache|function.*does not exist/i.test(result.error.message)) throw new BadRequestException('Offline calendar sync requires database migration 0049.');
      throw new BadRequestException(result.error.message);
    }
    if (result.data !== row.id) throw new ConflictException('Calendar draft receipt not confirmed.');
    const confirmed = await this.get(user, row.id) as Record<string, unknown>;
    if (!matchesOfflineEvent(confirmed, row)) throw new ConflictException('Calendar draft not confirmed.');
    return confirmed;
  }

  async changeOffline(user: AuthUser, id:string, input:z.infer<typeof offlineChangeEvent>) {
    if(input.action==='edit' && (!input.patch || !Object.keys(input.patch).length)) throw new BadRequestException('Missing calendar changes');
    const db=this.supabase.forUser(user.token);
    const result=await db.rpc('mutate_offline_calendar_event',{p_operation:input.operation,p_event:id,
      p_expected:input.expected,p_action:input.action,p_patch:input.patch??{}});
    if(result.error) {
      if(/conflicts|no longer exists|window is closed|can no longer/.test(result.error.message)) throw new ConflictException(result.error.message);
      throw new BadRequestException(result.error.message);
    }
    if(result.data!==id) throw new ConflictException('Calendar mutation not confirmed');
    if(input.action==='delete') return {id,deleted:true};
    return this.get(user,id);
  }

  async create(user: AuthUser, input: z.infer<typeof createEvent>) {
    const db = this.supabase.forUser(user.token);
    const { reminders, ...row } = input;
    const insert = (values: Record<string, unknown>) =>
      db.from('calendar_events').insert({ ...values, user_id: user.id }).select('id').single();
    let res = await insert(row);
    // Without migration 0025 a reminder is stored as a plain event, not lost.
    if (missingKind(res.error)) {
      const { kind: _kind, ...legacy } = row;
      res = await insert(legacy);
    }
    const created = one(res) as { id: string };
    if (reminders) await this.replaceReminders(user, created.id, reminders);
    return this.get(user, created.id);
  }

  async update(user: AuthUser, id: string, input: z.infer<typeof patchEvent>) {
    const db = this.supabase.forUser(user.token);

    // An event may only be edited before it starts. After that it is history:
    // mark it done or delete it. The UI disables the form, and this is the same
    // rule on the server so it holds however the request arrives.
    const existing = (await this.get(user, id)) as {
      starts_at: string;
      all_day: boolean | null;
      recurrence?: string;
    } | null;
    if (existing && existing.recurrence !== "daily" && existing.recurrence !== "weekly" && existing.recurrence !== "monthly" && !isEventEditable(existing)) {
      throw new BadRequestException(
        'This event has already started and can no longer be edited. You can mark it done or delete it.',
      );
    }

    const { reminders, ...row } = input;
    if (Object.keys(row).length) {
      let { error } = await db.from('calendar_events').update(row).eq('id', id);
      if (missingKind(error)) {
        const { kind: _kind, ...legacy } = row;
        error = Object.keys(legacy).length
          ? (await db.from('calendar_events').update(legacy).eq('id', id)).error
          : null;
      }
      none({ error });
    }
    if (reminders) await this.replaceReminders(user, id, reminders);
    return this.get(user, id);
  }

  async remove(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    // Past events delete exactly like any other — the only time rule in the
    // calendar is the completion window below.
    return none(await db.from('calendar_events').delete().eq('id', id));
  }

  /**
   * Mark an event done. The backend is the authority on *when* this is allowed:
   * only once the event has started, and only for ~12 hours after (a day, for
   * all-day events). The UI hides the button outside that window, but the rule
   * lives here so it holds however the request arrives.
   */
  async complete(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    const event = (await this.get(user, id)) as {
      starts_at: string;
      all_day: boolean | null;
    } | null;
    if (!event) throw new BadRequestException('Event not found');

    const window = completionWindow(event);
    if (!window.open) {
      throw new BadRequestException(
        window.reason === 'too_early'
          ? "You can mark this done once it has started."
          : 'The window to mark this done has passed.',
      );
    }

    none(
      await db
        .from('calendar_events')
        .update({ completed_at: new Date().toISOString() })
        .eq('id', id),
    );
    return this.get(user, id);
  }

  /** Clear a completion. Always allowed — undoing a mistake is never late. */
  async uncomplete(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    none(await db.from('calendar_events').update({ completed_at: null }).eq('id', id));
    return this.get(user, id);
  }

  private async replaceReminders(user: AuthUser, eventId: string, list?: z.infer<typeof reminder>[]) {
    const db = this.supabase.forUser(user.token);
    none(await db.from('event_reminders').delete().eq('calendar_event_id', eventId));
    if (!list?.length) return;
    none(
      await db
        .from('event_reminders')
        .insert(list.map((r) => ({ ...r, calendar_event_id: eventId }))),
    );
  }

  async categories(user: AuthUser) {
    const db = this.supabase.forUser(user.token);
    return many(await db.from('event_categories').select('*').order('name'));
  }

  async createCategory(user: AuthUser, name: string, tone?: string) {
    const db = this.supabase.forUser(user.token);
    return one(
      await db
        .from('event_categories')
        .insert({ user_id: user.id, name, tone })
        .select('*')
        .single(),
    );
  }

  async deleteCategory(user: AuthUser, id: string) {
    const db = this.supabase.forUser(user.token);
    return none(await db.from('event_categories').delete().eq('id', id));
  }
}

@Controller('calendar/events')
@UseGuards(AuthGuard)
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.calendar.list(user, from, to);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.calendar.create(user, createEvent.parse(body));
  }

  @Post('offline-create')
  createOffline(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.calendar.createOffline(user, offlineCreateEvent.parse(body));
  }

  @Post(':id/offline-change')
  changeOffline(@CurrentUser() user:AuthUser,@Param('id') id:string,@Body() body:unknown) {
    return this.calendar.changeOffline(user,z.string().uuid().parse(id),offlineChangeEvent.parse(body));
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.calendar.get(user, id);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.calendar.update(user, id, patchEvent.parse(body));
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.calendar.remove(user, id);
  }

  /** Mark done (guarded by the completion window in the service). */
  @Post(':id/complete')
  complete(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.calendar.complete(user, id);
  }

  /** Clear a completion. */
  @Delete(':id/complete')
  uncomplete(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.calendar.uncomplete(user, id);
  }
}

@Controller('calendar/categories')
@UseGuards(AuthGuard)
export class CalendarCategoriesController {
  constructor(private readonly calendar: CalendarService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.calendar.categories(user);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { name, tone } = z
      .object({ name: z.string().min(1).max(80), tone: z.string().max(40).optional() })
      .parse(body);
    return this.calendar.createCategory(user, name, tone);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.calendar.deleteCategory(user, id);
  }
}

@Module({
  controllers: [CalendarController, CalendarCategoriesController],
  providers: [CalendarService],
})
export class CalendarModule {}
