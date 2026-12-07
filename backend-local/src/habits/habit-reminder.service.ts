import { Injectable, Logger, Module } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SupabaseService } from '../common/supabase.service';
import { LocalNotificationsModule } from '../notifications/notifications.module';
import { PushService } from '../notifications/push.service';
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
  const tally = s.week ? `${s.week.done}/${s.week.target} this week. ` : '';
  const body = tally + (s.atRisk
    ? `Your ${s.current}-${unit.replace(/s$/, '')} streak ends tonight — swipe it done to keep it.`
    : s.current > 0
      ? `${s.current} ${unit} in a row. Keep it going.`
      : 'Swipe it done on your Habits page to start a streak.');
  return { title: `Habit nudge: Time for ${n.habit.title}`, body };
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
    if (!env().SCHEDULER_ENABLED || this.running) return 0;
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

  private async sweep(now: Date): Promise<number> {
    const db = this.supabase.admin;
    const { data, error } = await db
      .from('habits')
      .select(
        '*, habit_days(day_of_week)',
      )
      .eq('reminder_enabled', true)
      .eq('archived', false)
      .not('reminder_time', 'is', null)
      .limit(1000);
    if (error) {
      // Migration 0027 not applied yet: say so once, not every minute.
      if (!this.warnedMissing) {
        this.logger.warn(`habit reminders idle: ${error.message}`);
        this.warnedMissing = true;
      }
      return 0;
    }
    const habits = (data ?? []) as ReminderHabit[];
    if (!habits.length) return 0;

    const userIds = [...new Set(habits.map((h) => h.user_id))];
    const profiles = await db.from('profiles').select('user_id, timezone').in('user_id', userIds);
    const zones = new Map(
      ((profiles.data ?? []) as { user_id: string; timezone: string | null }[]).map((p) => [
        p.user_id,
        p.timezone || 'UTC',
      ]),
    );
    const zoneOf = (id: string) => zones.get(id) ?? 'UTC';

    // Only habits whose time has arrived need their logs read.
    const ripe = habits.filter((h) => {
      const time = normalizeTime(h.reminder_time);
      const zone = zoneOf(h.user_id);
      return time && h.last_notified_date !== localDate(now, zone) && localTime(now, zone) >= time;
    });
    if (!ripe.length) return 0;

    const since = addDays(localDate(now, 'UTC'), -LOG_LOOKBACK_DAYS - 1);
    const logs = await db
      .from('habit_logs')
      .select('habit_id, completed_date')
      .in('habit_id', ripe.map((h) => h.id))
      .gte('completed_date', since);
    if (logs.error) {
      this.logger.error(`habit logs read failed: ${logs.error.message}`);
      return 0;
    }
    const byHabit = new Map<string, string[]>();
    for (const r of (logs.data ?? []) as { habit_id: string; completed_date: string }[]) {
      const list = byHabit.get(r.habit_id) ?? [];
      list.push(r.completed_date);
      byHabit.set(r.habit_id, list);
    }

    let sent = 0;
    for (const nudge of pickNudges(ripe, zoneOf, (id) => byHabit.get(id) ?? [], now)) {
      // Claim before sending: only the update that moves last_notified_date
      // to today may send, so an overlapping tick can never double-nudge.
      const claim = await db
        .from('habits')
        .update({ last_notified_date: nudge.today })
        .eq('id', nudge.habit.id)
        .or(`last_notified_date.is.null,last_notified_date.neq.${nudge.today}`)
        .select('id');
      if (claim.error || !(claim.data ?? []).length) continue;

      const text = nudgeText(nudge);
      await this.push.send(nudge.habit.user_id, {
        title: text.title,
        body: text.body,
        deeplink: '/habits',
        kind: 'habit_nudge',
        // For the phone's "Done" button: which habit, and the day it is for
        // (the server refuses any day but today, so a stale tap is harmless).
        data: { habit_id: nudge.habit.id, date: nudge.today },
      });
      sent++;
    }
    if (sent) this.logger.log(`sent ${sent} habit nudge${sent === 1 ? '' : 's'}`);
    return sent;
  }
}

@Module({
  imports: [LocalNotificationsModule],
  providers: [HabitReminderService],
})
export class HabitsModule {}
