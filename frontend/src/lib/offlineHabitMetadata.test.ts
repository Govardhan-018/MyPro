import {describe,expect,it} from 'vitest';
import type {HabitRow} from '@mypro/shared';
import {habitMetadataPatch} from './offlineHabitMetadata';
const row={id:'h',title:'Old',icon:'sparkles',accent_color:'mint',frequency_type:'daily',interval_days:1,custom_days:[],show_every_day:false,reminder_enabled:false,reminder_time:null,weekly_target:null,start_date:'2027-01-02',last_notified_date:null,archived:false,sort_order:0,created_at:'2027-01-02T00:00:00Z',logs:[]} satisfies HabitRow;
describe('offline habit metadata',()=>{
 it('queues only changed presentation fields, not disabled placeholder times',()=>{
   expect(habitMetadataPatch(row,{title:' New ',icon:'book',frequency_type:'daily',interval_days:1,custom_days:[],reminder_enabled:false,reminder_time:'08:00'})).toEqual({title:'New',icon:'book'});
 });
 it('refuses cadence, reminder, archive and invalid metadata edits',()=>{
   for(const input of [{frequency_type:'weekly' as const},{reminder_enabled:true},{archived:true},{accent_color:'#fff'},{title:' '}])
     expect(()=>habitMetadataPatch(row,input)).toThrow();
 });
});
