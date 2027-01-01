// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {outbox, type OutboxOp} from './outbox';
import {setOfflineOwner} from './offlineStore';
import {projectHabitDays} from './useHabits';
import {projectCalendarDrafts} from './useCalendar';
import {projectKnowledge} from './useKnowledge';
import type {HabitRow} from '@mypro/shared';
vi.mock('./env',()=>({isApiConfigured:true}));
const auth=(id:string)=>{localStorage.setItem('mypro.session',JSON.stringify({user:{id}}));setOfflineOwner(id);};
beforeEach(()=>{vi.useFakeTimers();localStorage.clear();auth('alice');});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();setOfflineOwner(null);vi.restoreAllMocks();});
describe('persistent independent outbox records',()=>{
  it('keeps legacy operations and newly appended operations without copying the legacy queue',()=>{
    const legacy={id:'old',kind:'library.patch',itemId:'b',body:{progress:1},at:'2027-01-02T00:00:00Z'};
    localStorage.setItem('mypro.outbox.alice',JSON.stringify([legacy]));
    expect(outbox.push({kind:'habit.day',habitId:'h',date:'2027-01-02',done:true,before:false})).toBe(true);
    expect(outbox.push({kind:'habit.day',habitId:'h',date:'2027-01-02',done:false,before:true})).toBe(true);
    expect(outbox.pendingHabits()).toHaveLength(2);
    expect(outbox.status().pending).toBe(3);
    expect(JSON.parse(localStorage.getItem('mypro.outbox.alice')!)).toEqual([legacy]);
    expect(Object.keys(localStorage).filter(k=>k.startsWith('mypro.outbox.alice.op.'))).toHaveLength(2);
    auth('bob');expect(outbox.status().pending).toBe(0);
    auth('alice');expect(outbox.status().pending).toBe(3);
    setOfflineOwner(null);expect(outbox.status().pending).toBe(0);
  });
  it('rejects a quota error without modifying prior queued records',()=>{
    expect(outbox.push({kind:'habit.day',habitId:'h',date:'2027-01-02',done:true,before:false})).toBe(true);
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
    expect(outbox.push({kind:'habit.day',habitId:'h',date:'2027-01-02',done:false,before:true})).toBe(false);
    expect(outbox.pendingHabits()).toHaveLength(1);
  });
  it('does not overwrite an unreadable legacy record',()=>{
    localStorage.setItem('mypro.outbox.alice','bad-json');
    expect(outbox.push({kind:'habit.day',habitId:'h',date:'2027-01-02',done:true,before:false})).toBe(false);
    expect(localStorage.getItem('mypro.outbox.alice')).toBe('bad-json');
  });
});
describe('offline projections',()=>{
  const day='2027-01-02',at='2027-01-02T01:00:00Z';
  it('uses explicit habit state on the original day, with no duplicated logs',()=>{
    const h={id:'h',logs:['2027-01-01']} as HabitRow;
    const op:OutboxOp={id:'1',kind:'habit.day',habitId:'h',date:day,done:true,before:false,at};
    expect(projectHabitDays([h],[op,op])[0].logs).toEqual(['2027-01-01',day]);
    expect(projectHabitDays([h],[op,{...op,id:'2',done:false,before:true}])[0].logs).toEqual(['2027-01-01']);
    expect(projectHabitDays([h],[{...op,blocked:true}])[0].logs).toEqual(['2027-01-01']);
  });
  it('projects only matching calendar windows and does not duplicate confirmed ids',()=>{
    const op:OutboxOp={id:'1',kind:'calendar.create',at,body:{id:'draft',title:'Example',starts_at:at,all_day:false}};
    const rows=projectCalendarDrafts([], [op], '2027-01-01','2027-01-03');
    expect(rows).toHaveLength(1);
    expect(projectCalendarDrafts(rows,[op],'2027-01-01','2027-01-03')).toHaveLength(1);
    expect(projectCalendarDrafts([],[op],'2027-02-01','2027-02-03')).toEqual([]);
    expect(projectCalendarDrafts([],[{...op,blocked:true}],'2027-01-01','2027-01-03')).toEqual([]);
  });
  it('projects calendar changes without modifying the original confirmed row',()=>{
    const base={id:'event',title:'Before',startsAt:at,tone:'mint',allDay:false,updatedAt:at};
    const edit:OutboxOp={id:'1',kind:'calendar.change',at,eventId:'event',expected:at,action:'edit',base,body:{title:'After'}};
    expect(projectCalendarDrafts([base],[edit],'2027-01-01','2027-01-03')[0].title).toBe('After');
    expect(projectCalendarDrafts([base],[{...edit,action:'delete'}],'2027-01-01','2027-01-03')).toEqual([]);
    expect(projectCalendarDrafts([base],[{...edit,blocked:true}],'2027-01-01','2027-01-03')[0].title).toBe('Before');
    expect(base.title).toBe('Before');
  });
  it('preserves the confirmed note when a queued edit conflicts',()=>{
    const note={id:'an-n',text:'original',kind:'Note' as const,bookTitle:'B',page:1,date:at,tone:'mint',tags:[]};
    const edit:OutboxOp={id:'1',kind:'knowledge.edit',at,itemId:'b',annotationId:'n',expected:at,body:'edited'};
    expect(projectKnowledge([note],[edit])[0].text).toBe('edited');
    expect(projectKnowledge([note],[{...edit,blocked:true}])[0].text).toBe('original');
    expect(note.text).toBe('original');
  });
});
