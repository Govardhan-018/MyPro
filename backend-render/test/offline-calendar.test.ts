import {describe,it,expect,vi} from 'vitest';
import {CalendarService,matchesOfflineEvent} from '../src/calendar/calendar.module';
describe('offline create receipt',()=>{
  const input={id:'draft',title:'Example',starts_at:'2027-01-02T02:00:00Z',all_day:false,recurrence:'once' as const};
  it('normalizes authoritative timestamp representation without ignoring changed fields',()=>{
    expect(matchesOfflineEvent({...input,starts_at:'2027-01-02T07:30:00+05:30'},input)).toBe(true);
    expect(matchesOfflineEvent({...input,title:'Other'},input)).toBe(false);
  });
  it('uses the transactional RPC and reads the created row back',async()=>{
    const rpc=vi.fn().mockResolvedValue({data:input.id,error:null});
    const get=vi.fn().mockResolvedValue(input);
    const service=new CalendarService({forUser:()=>({rpc})} as never);
    service.get=get;
    expect(await service.createOffline({id:'u',token:'t'} as never,input)).toEqual(input);
    expect(rpc).toHaveBeenCalledWith('create_offline_calendar_event',{p_event:input});
    expect(get).toHaveBeenCalled();
  });
  it('does not recreate a previously deleted event after an unknown outcome',async()=>{
    const rpc=vi.fn().mockResolvedValue({data:null,error:{message:'Previously synced event no longer exists; not recreated'}});
    const service=new CalendarService({forUser:()=>({rpc})} as never);
    await expect(service.createOffline({id:'u',token:'t'} as never,input)).rejects.toThrow('no longer exists');
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});


it('sends the exact operation id and version to the mutation RPC',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:'event',error:null});
  const service=new CalendarService({forUser:()=>({rpc})} as never);
  expect(await service.changeOffline({id:'u',token:'t'} as never,'event',{operation:'op',expected:'2027-01-02T00:00:00Z',action:'delete'})).toEqual({id:'event',deleted:true});
  expect(rpc).toHaveBeenCalledWith('mutate_offline_calendar_event',{p_operation:'op',p_event:'event',p_expected:'2027-01-02T00:00:00Z',p_action:'delete',p_patch:{}});
});
