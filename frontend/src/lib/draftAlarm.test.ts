// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {prepareDraftAlarm,armDraftAlarm,releaseDraftAlarm,finishDraftAlarm,draftAlarmAt,DraftAlarmElapsed} from './draftAlarm';
const owner='fixture-owner',id='fixture-id',key=`mypro.draft-alarm.${owner}.${id}`;
const body=()=>({id,title:'Reminder',recurrence:'once',starts_at:new Date(Date.now()+3600000).toISOString(),reminder_offset_minutes:10});
const marker=()=>JSON.parse(localStorage.getItem(key)??'null');
const calls:any[]=[];
function bridge(ok=true){
 Object.assign(window,{__MYPRO_DRAFT_ALARMS__:true,ReactNativeWebView:{postMessage(raw:string){
   const c=JSON.parse(raw);calls.push(c);
   queueMicrotask(()=>window.dispatchEvent(new CustomEvent('mypro-shell',{detail:{type:'draft-alarm-reply',owner:c.owner,id:c.id,request:c.request,ok}})));
 }}});
}
beforeEach(()=>{localStorage.clear();calls.length=0;bridge();});
afterEach(()=>{localStorage.clear();Reflect.deleteProperty(window,'__MYPRO_DRAFT_ALARMS__');Reflect.deleteProperty(window,'ReactNativeWebView');vi.useRealTimers();});
describe('draft alarm ownership',()=>{
 it('supports only future timed single occurrences',()=>{
   expect(draftAlarmAt(body())).not.toBeNull();
   expect(draftAlarmAt({...body(),all_day:true})).toBeNull();
   expect(draftAlarmAt({...body(),recurrence:'daily'})).toBeNull();
   expect(draftAlarmAt({...body(),reminder_offset_minutes:120})).toBeNull();
 });
 it('persists before posting, cancels exactly once before handoff and cleans up on receipt',async()=>{
   expect(prepareDraftAlarm(owner,body())).toBe(true);
   expect(marker().state).toBe('arming');expect(calls).toHaveLength(0);
   expect((await armDraftAlarm(owner,body()))?.ok).toBe(true);
   expect(marker().state).toBe('armed');
   await releaseDraftAlarm(owner,id);await releaseDraftAlarm(owner,id);
   expect(calls.map(c=>c.action)).toEqual(['arm','cancel']);
   expect(marker().state).toBe('cancelled');
   expect(await armDraftAlarm(owner,body())).toBeNull();
   finishDraftAlarm(owner,id);expect(marker()).toBeNull();
 });
 it('fails closed on missing bridge or unsuccessful cancellation',async()=>{
   prepareDraftAlarm(owner,body());await armDraftAlarm(owner,body());bridge(false);
   await expect(releaseDraftAlarm(owner,id)).rejects.toThrow();
   expect(marker().state).toBe('armed');
   Reflect.deleteProperty(window,'__MYPRO_DRAFT_ALARMS__');
   await expect(releaseDraftAlarm(owner,id)).rejects.toThrow('updated Android');
   expect(marker().state).toBe('armed');
 });
 it('retains an elapsed local occurrence for review; explicit discard verifies cancellation',async()=>{
   localStorage.setItem(key,JSON.stringify({at:new Date(Date.now()-1000).toISOString(),state:'armed'}));
   await expect(releaseDraftAlarm(owner,id)).rejects.toBeInstanceOf(DraftAlarmElapsed);
   expect(calls).toHaveLength(0);
   await releaseDraftAlarm(owner,id,true);
   expect(calls[0].action).toBe('cancel');expect(marker().state).toBe('cancelled');
 });
});
