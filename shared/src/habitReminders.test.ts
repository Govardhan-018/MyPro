import { describe, expect, it } from 'vitest';
import { habitInstant, nextHabitAlarm, planHabitAlarms } from './habitReminders';
import type { HabitRow } from './types';
const base:HabitRow={id:'habit-1',title:'Read',icon:'book',accent_color:'lavender',frequency_type:'daily',interval_days:1,custom_days:[],weekly_target:null,show_every_day:false,start_date:'2026-12-01',reminder_enabled:true,reminder_time:'20:32',last_notified_date:null,archived:false,sort_order:0,created_at:'2026-12-01',logs:[]};
const now=new Date('2026-12-27T15:00:00Z');
describe('OS habit alarm planning',()=>{
  it('arms two minutes ahead in India, with day-specific key',()=>{
    const alarm=nextHabitAlarm(base,'Asia/Kolkata',now)!;
    expect(alarm.at).toBe('2026-12-27T15:02:00.000Z');
    expect(alarm.id).toBe('habit:habit-1:2026-12-27');
  });
  it('arms only once per day and cancels completed or already-notified today',()=>{
    for(const h of [{...base,logs:['2026-12-27']},{...base,last_notified_date:'2026-12-27'}]){
      expect(planHabitAlarms(h,'Asia/Kolkata',now,7)).toHaveLength(6);
      expect(nextHabitAlarm(h,'Asia/Kolkata',now)?.date).toBe('2026-12-28');
    }
  });
  it('does not plan archived or disabled habits',()=>{
    expect(planHabitAlarms({...base,archived:true},'Asia/Kolkata',now)).toEqual([]);
    expect(planHabitAlarms({...base,reminder_enabled:false},'Asia/Kolkata',now)).toEqual([]);
  });
  it('honors cadence and different timezones',()=>{
    const custom={...base,frequency_type:'custom' as const,custom_days:[1]};
    expect(planHabitAlarms(custom,'Asia/Kolkata',now,7).map(x=>x.date)).toEqual(['2026-12-28']);
    expect(habitInstant('2026-12-27','20:32','America/Los_Angeles')?.toISOString()).toBe('2026-12-28T04:32:00.000Z');
  });
  it('handles clock change without duplicate repeated minutes or scheduling nonexistent ones',()=>{
    expect(habitInstant('2026-03-08','02:30','America/New_York')).toBeNull();
    expect(habitInstant('2026-11-01','01:30','America/New_York')?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });
});
