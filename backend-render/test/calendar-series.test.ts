import { describe,expect,it } from 'vitest';
import { expandCalendarSeries } from '../src/calendar/calendar.module';
describe('calendar repeating series projection',()=>{
  const row={id:'e',starts_at:'2026-12-29T12:45:00Z',ends_at:'2026-12-29T13:45:00Z',reminder_timezone:'Asia/Kolkata',recurrence:'daily'};
  it('projects later occurrences in IST and preserves the event duration',()=>{
    const out=expandCalendarSeries(row,'2027-01-01T00:00:00Z','2027-01-03T23:59:59Z');
    expect(out.map(x=>x.starts_at)).toEqual(['2027-01-01T12:45:00.000Z','2027-01-02T12:45:00.000Z','2027-01-03T12:45:00.000Z']);
    expect(out[0]).toMatchObject({series_id:'e',ends_at:'2027-01-01T13:45:00.000Z'});
    expect(new Set(out.map(x=>x.id)).size).toBe(3);
  });
  it('weekly occurrences keep the weekday',()=>{
    expect(expandCalendarSeries({...row,recurrence:'weekly'},'2027-01-01T00:00:00Z','2027-01-12T23:59:59Z').map(x=>x.starts_at)).toEqual(['2027-01-05T12:45:00.000Z','2027-01-12T12:45:00.000Z']);
  });
  it('monthly occurrences skip months without the requested date',()=>{
    expect(expandCalendarSeries({...row,starts_at:'2026-12-31T12:45:00Z',ends_at:null,recurrence:'monthly'},'2027-02-01T00:00:00Z','2027-03-31T23:59:59Z').map(x=>x.starts_at)).toEqual(['2027-03-31T12:45:00.000Z']);
  });
});
