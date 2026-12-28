import { Injectable, Logger, Module, Controller, Post, Headers, UnauthorizedException, ServiceUnavailableException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SupabaseService } from '../common/supabase.service';
import { LocalNotificationsModule } from '../notifications/notifications.module';
import { PushService } from '../notifications/push.service';
import { timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import {
  addDays,
  localDate,
  localTime,
  normalizeTime,
  summarizeHabit,
  type HabitCadence,
  type HabitSummary,
} from './habit-engine';

export interface ReminderHabit {
  id: string;
  next_run_at?: string;
  user_id: string;
  title: string;
  frequency_type: HabitCadence['frequency_type'];
  interval_days: number;
  weekly_target?: number | null;
  start_date: string | null;
  reminder_time: string | null;
  last_notified_date: string | null;
  habit_days?: { day_of_week: number }[] | null;
}

export interface Nudge {
  habit: ReminderHabit;
  today: string;
  summary: HabitSummary;
}

/** How far back to read logs — enough for any interval cadence (≤ 365). */
const LOG_LOOKBACK_DAYS = 366;

/**
 * Which habits get a nudge right now. Pure, so the rules are unit-tested:
 *
 *  - the reminder time has arrived in the user's own timezone;
 *  - it has not already fired today (`last_notified_date`);
 *  - the habit is due today and not done — a Mon/Wed/Fri habit is quiet on
 *    Tuesday, and an every-3-days habit only nudges once its window closes.
 */
export function pickNudges(
  habits: ReminderHabit[],
  zoneOf: (userId: string) => string,
  logsOf: (habitId: string) => string[],
  now: Date,
): Nudge[] {
  const out: Nudge[] = [];
  for (const habit of habits) {
    const time = normalizeTime(habit.reminder_time);
    if (!time) continue;
    const zone = zoneOf(habit.user_id);
    const today = localDate(now, zone);
    if (habit.last_notified_date === today) continue;
    if (localTime(now, zone) < time) continue;
    const cadence: HabitCadence = {
      frequency_type: habit.frequency_type,
      interval_days: habit.interval_days,
      custom_days: (habit.habit_days ?? []).map((d) => d.day_of_week),
      start_date: habit.start_date,
      weekly_target: habit.weekly_target,
    };
    const summary = summarizeHabit(cadence, logsOf(habit.id), today);
    if (summary.doneToday || !summary.dueToday) continue;
    out.push({ habit, today, summary });
  }
  return out;
}

export function nudgeText(n: Nudge): { title: string; body: string } {
  const { summary: s } = n;
  const unit = `${s.unit}${s.current === 1 ? '' : 's'}`;
  return { title: n.habit.title, body: s.current > 0 ? `${s.current} ${unit} streak — keep it going.` : 'Due today. Mark it done when you finish.' };
}

/**
 * The habit reminder sweep — rides the agent's clock (`SCHEDULER_ENABLED`),
 * like the schedules drain loop, so exactly one node ever sends.
 *
 * Isolated on purpose: it reads and writes only `habits` / `habit_logs`, and
 * speaks through the notifications table. It never touches calendar_events,
 * event_reminders or assistant_schedules, so a habit never shows up on the
 * Calendar or in Today's schedule.
 */
@Injectable()
export class HabitReminderService {
  private readonly logger = new Logger(HabitReminderService.name);
  private running = false;
  private warnedMissing = false;

  constructor(
    private readonly supabase: SupabaseService,
    private readonly push: PushService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(now: Date = new Date()): Promise<number> {
    if (!env().SCHEDULER_ENABLED || process.env.NOTIFICATION_CRON_SECRET || this.running) return 0;
    this.running = true;
    try {
      return await this.sweep(now);
    } catch (err) {
      this.logger.error(`habit reminder sweep failed: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  async sweep(now: Date): Promise<number> {
    const db = this.supabase.admin;
    const { data, error } = await db
      .from('habits')
      .select(
        '*, habit_days(day_of_week)',
      )
      .eq('reminder_enabled', true)
      .eq('archived', false)
      .not('reminder_time', 'is', null)
      .lte('next_run_at', now.toISOString())
      .order('next_run_at')
      .limit(100);
    if (error) {
      throw new Error(error.message);
    }
    const habits = (data ?? []) as ReminderHabit[];
    if (!habits.length) return 0;

    const userIds = [...new Set(habits.map((h) => h.user_id))];
    const profiles = await db.from('profiles').select('user_id, timezone').in('user_id', userIds);
    const zones = new Map(
      ((profiles.data ?? []) as { user_id: string; timezone: string | null }[]).map((p) => [
        p.user_id,
        p.timezone || 'Asia/Kolkata',
      ]),
    );
    if (profiles.error) throw new Error(profiles.error.message);
    const zoneOf = (id: string) => zones.get(id) ?? 'Asia/Kolkata';

    // Only habits whose time has arrived need their logs read.
    const ripe = habits.filter((h) => {
      const time = normalizeTime(h.reminder_time);
      const zone = zoneOf(h.user_id);
      return time && h.last_notified_date !== localDate(now, zone) && localTime(now, zone) >= time;
    });


    const since = addDays(localDate(now, 'UTC'), -LOG_LOOKBACK_DAYS - 1);
    const logs = await db
      .from('habit_logs')
      .select('habit_id, completed_date')
      .in('habit_id', habits.map((h) => h.id))
      .gte('completed_date', since);
    if (logs.error) {
      throw new Error(logs.error.message);
    }
    const byHabit = new Map<string, string[]>();
    for (const r of (logs.data ?? []) as { habit_id: string; completed_date: string }[]) {
      const list = byHabit.get(r.habit_id) ?? [];
      list.push(r.completed_date);
      byHabit.set(r.habit_id, list);
    }

    let sent = 0;
    const nudges = new Map(pickNudges(ripe, zoneOf, id => byHabit.get(id) ?? [], now).map(n => [n.habit.id, n]));
    for (const habit of habits) {
      const nudge = nudges.get(habit.id);
      // Do not replay yesterday's reminder or flood the phone after a long outage.
      if (nudge && habit.next_run_at && now.getTime()-Date.parse(habit.next_run_at)<3600_000) {
        const text = nudgeText(nudge);
        await this.push.enqueue(habit.user_id, {
          ...text, deeplink: `/habits?habit=${habit.id}`, kind:'habit_nudge',
          data:{habit_id:habit.id,date:nudge.today,reminder_time:normalizeTime(habit.reminder_time) ?? ''}
        },new Date(habit.next_run_at),{key:`habit:${habit.id}:${nudge.today}`,category:'habit_nudge'});
        sent++;
      }
      const next = await db.rpc('habit_next_run',{p_user:habit.user_id,p_time:habit.reminder_time,p_now:now.toISOString()});
      if(next.error)throw new Error(next.error.message);
      const advanced=await db.from('habits').update({next_run_at:next.data}).eq('id',habit.id).eq('next_run_at',habit.next_run_at);
      if(advanced.error)throw new Error(advanced.error.message);
    }
    if (sent) this.logger.log(`sent ${sent} habit nudge${sent === 1 ? '' : 's'}`);
    return sent;
  }
}

@Controller('internal/notification-tick')
export class NotificationTickController {
  constructor(private readonly habits: HabitReminderService, private readonly push: PushService, private readonly supabase: SupabaseService) {}
  @Post()
  async run(@Headers('authorization') authorization?: string) {
    const secret=process.env.NOTIFICATION_CRON_SECRET;
    if(!secret || secret.length<32)throw new ServiceUnavailableException('Notification clock not configured');
    const expected=Buffer.from('Bearer '+secret), actual=Buffer.from(authorization??'');
    if(actual.length!==expected.length || !timingSafeEqual(actual,expected))throw new UnauthorizedException();
    const db=this.supabase.admin, started_at=new Date().toISOString();
    const start=await db.from('notification_scheduler_status').upsert({id:1,started_at,finished_at:null,status:'running',queued:null,reason:null});
    if(start.error)throw new ServiceUnavailableException('Scheduler status unavailable');
    try{
      const queued=await this.habits.sweep(new Date());
      await this.push.drain();
      const saved=await db.from('notification_scheduler_status').update({finished_at:new Date().toISOString(),status:'ok',queued}).eq('id',1).eq('started_at',started_at);
      if(saved.error)throw new Error(saved.error.message);
      return {queued,status:'ok'};
    }catch(e){
      await db.from('notification_scheduler_status').update({finished_at:new Date().toISOString(),status:'failed',reason:String(e).slice(0,300)}).eq('id',1).eq('started_at',started_at);
      throw new ServiceUnavailableException('Notification tick failed');
    }
  }
}

@Module({
  imports: [LocalNotificationsModule],
  providers: [HabitReminderService],
  controllers: [NotificationTickController],
})
export class HabitsModule {}
