import {afterEach,describe,expect,it,vi} from 'vitest';
import {SchedulesService} from '../src/schedules/schedules.service';
const user={id:'11111111-1111-4111-8111-111111111111',token:'test'} as any;
const id='22222222-2222-4222-8222-222222222222',op='33333333-3333-4333-8333-333333333333';
function setup(receipt=false){
 const rpc=vi.fn(async()=>({data:id,error:null}));
 const service=new SchedulesService({admin:{from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:receipt?{operation_id:op}:null,error:null})})})})}),rpc}} as any,{} as any);
 return {service,rpc};
}
const draft={operation:op,action:'create',queued_at:'2027-01-02T00:00:00Z',input:{name:'Private draft',action_type:'chat_message',channel:'push',recurrence:'once',run_at:'2027-01-02T01:00:00Z',timezone:'UTC',enabled:true,requires_confirmation:false,action_payload:{prompt:'synthetic'}}};
afterEach(()=>vi.useRealTimers());
describe('offline time review',()=>{
 it('rejects missed one-off AI task before any RPC',async()=>{vi.useFakeTimers();vi.setSystemTime(new Date('2027-01-02T02:00:00Z'));const {service,rpc}=setup();await expect(service.offlineChange(user,id,draft)).rejects.toThrow(/time passed/i);expect(rpc).not.toHaveBeenCalled();});
 it('rejects a missed recurrence instead of skipping to the next day',async()=>{vi.useFakeTimers();vi.setSystemTime(new Date('2027-01-02T02:00:00Z'));const {service,rpc}=setup();await expect(service.offlineChange(user,id,{...draft,input:{...draft.input,run_at:undefined,recurrence:'daily',time_of_day:'01:00'}})).rejects.toThrow(/time passed/i);expect(rpc).not.toHaveBeenCalled();});
 it('replays an already committed operation even after its original time passes',async()=>{vi.useFakeTimers();vi.setSystemTime(new Date('2027-01-02T02:00:00Z'));const {service,rpc}=setup(true);await expect(service.offlineChange(user,id,draft)).resolves.toEqual({id});expect(rpc).toHaveBeenCalledTimes(1);});
});
