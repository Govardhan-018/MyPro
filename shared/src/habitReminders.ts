import { addDays, localDate, normalizeTime, summarizeHabit } from './habits';
import type { HabitRow } from './types';

export interface HabitAlarm { id: string; habitId: string; date: string; at: string; title: string; body: string }
/** Resolve a wall-clock minute with Intl, not the phone's implicit timezone.
 * A skipped DST minute has no occurrence; repeated minutes use the first. */
export function habitInstant(day: string, time: string, zone: string): Date | null {
  const guess = Date.parse(day + 'T' + time + ':00Z');
  if (!Number.isFinite(guess)) return null;
  let fmt:Intl.DateTimeFormat;
  const options:Intl.DateTimeFormatOptions={year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'};
  try{fmt=new Intl.DateTimeFormat('en-CA',{...options,timeZone:zone});}
  catch{fmt=new Intl.DateTimeFormat('en-CA',{...options,timeZone:'UTC'});}
  // Offset search covers modern IANA offsets (including non-hour offsets).
  for (let offset = -14 * 60; offset <= 14 * 60; offset += 15) {
    const instant = new Date(guess + offset * 60_000);
    const parts=Object.fromEntries(fmt.formatToParts(instant).map(p=>[p.type,p.value]));
    if (`${parts.year}-${parts.month}-${parts.day}`===day && `${parts.hour}:${parts.minute}`===time) return instant;
  }
  return null;
}
export function planHabitAlarms(habit: HabitRow, zone: string, now: Date, days = 7): HabitAlarm[] {
  const time = normalizeTime(habit.reminder_time);
  if (!habit.reminder_enabled || habit.archived || !time) return [];
  const today = localDate(now, zone), out: HabitAlarm[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    if (habit.last_notified_date === date) continue;
    const summary = summarizeHabit(habit, habit.logs, date);
    if (summary.doneToday || !summary.dueToday) continue;
    const at = habitInstant(date, time, zone);
    if (!at || at <= now) continue;
    out.push({ id: `habit:${habit.id}:${date}`, habitId: habit.id, date, at: at.toISOString(), title: habit.title,
      body: i>0 ? 'Due today. Mark it done when you finish.' : summary.current ? `${summary.current} ${summary.unit}${summary.current===1?'':'s'} streak — keep it going.` : 'Due today. Mark it done when you finish.' });
  }
  return out;
}
export function nextHabitAlarm(habit: HabitRow, zone: string, now: Date, days = 366): HabitAlarm | null {
  if(!habit.reminder_enabled || habit.archived) return null;
  // Stop at the first eligible day rather than converting the entire year.
  for(let i=0;i<days;i++){
    const date=addDays(localDate(now,zone),i);
    const time=normalizeTime(habit.reminder_time);
    if(!time)return null;
    const summary=summarizeHabit(habit,habit.logs,date);
    if(habit.last_notified_date===date || summary.doneToday || !summary.dueToday)continue;
    const at=habitInstant(date,time,zone);
    if(at && at>now)return {id:`habit:${habit.id}:${date}`,habitId:habit.id,date,at:at.toISOString(),title:habit.title,body:'Due today. Mark it done when you finish.'};
  }
  return null;
}
