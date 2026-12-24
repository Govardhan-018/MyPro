import { afterEach,describe,expect,it,vi } from 'vitest';
import { PushService, type NotificationJob } from '../src/notifications/push.service';
type Row=Record<string,any>;
/** In-memory PostgREST double. The SQL locking/RLS itself still needs Postgres integration tests. */
function setup(over:Partial<NotificationJob>={}, devices:Row[]=[{id:'d1',channel_type:'fcm',token:'ExponentPushToken[one]'}]){
  const job:Row={id:'j1',user_id:'u1',occurrence_key:'s1:2026-12-24T13:30:00.000Z',payload:{title:'Study',body:'Read now',kind:'reminder'},category:'reminder',automatic:false,status:'scheduled',due_at:new Date().toISOString(),attempts:0,...over};
  const tables:Record<string,Row[]>={notification_jobs:[job],notifications:[],notification_deliveries:[],device_tokens:devices.map(d=>({...d,user_id:'u1'})),notification_channels:[]};
  const from=(table:string)=>{
    let op='select',values:Row={},filters:((r:Row)=>boolean)[]=[],opts:Row={};
    const rows=tables[table]??=([]);
    const exec=()=>{
      if(op==='upsert'){
        const keys=String(opts.onConflict??(table==='notification_deliveries'?'job_id,device_id':'id')).split(',');
        const existing=rows.find(r=>keys.every(k=>r[k]===values[k]));
        if(existing){if(!opts.ignoreDuplicates)Object.assign(existing,values);return {data:[existing],error:null};}
        rows.push({...values});return {data:[values],error:null};
      }
      const hits=rows.filter(r=>filters.every(f=>f(r)));
      if(op==='update')hits.forEach(r=>Object.assign(r,values));
      return {data:hits,error:null};
    };
    const b:any={select:()=>b,eq:(k:string,v:any)=>(filters.push(r=>r[k]===v),b),upsert:(v:Row,o:Row={})=>(op='upsert',values=v,opts=o,b),update:(v:Row)=>(op='update',values=v,b),delete:()=>(op='delete',b),
      single:async()=>({data:exec().data[0]??null,error:null}),maybeSingle:async()=>({data:exec().data[0]??null,error:null}),then:(ok:any)=>ok(exec())};
    return b;
  };
  const rpc=vi.fn(async(name:string)=>{
    if(name!=='claim_notification_job')throw Error(name);
    if(job.status!=='scheduled')return {data:[],error:null};
    job.status='sending';job.attempts++;return {data:[{...job}],error:null};
  });
  const gateway=vi.fn(async()=>({ok:true,json:async()=>({data:{status:'ok'}})}));
  vi.stubGlobal('fetch',gateway);
  return {service:new PushService({admin:{from,rpc}} as never),job,tables,gateway,rpc};
}
afterEach(()=>vi.unstubAllGlobals());
describe('durable notification delivery',()=>{
  it('the exact content reaches the gateway and has a durable delivery row',async()=>{
    const x=setup();expect(await x.service.dispatch('j1')).toMatchObject({status:'sent',notification_id:'j1'});
    expect(JSON.parse((x.gateway.mock.calls as any)[0][1].body)).toMatchObject({title:'Study',body:'Read now'});
    expect(x.tables.notification_deliveries[0]).toMatchObject({job_id:'j1',device_id:'d1',status:'sent'});
  });
  it('an already sent occurrence is never re-sent',async()=>{const x=setup();await x.service.dispatch('j1');await x.service.dispatch('j1');expect(x.gateway).toHaveBeenCalledTimes(1);});
  it('no registered device is retryable but never reported sent',async()=>{const x=setup({},[]);expect(await x.service.dispatch('j1')).toMatchObject({status:'scheduled',reason:expect.stringMatching(/No enabled registered device/)});expect(x.gateway).not.toHaveBeenCalled();});
  it('a cancelled job cannot be dispatched',async()=>{const x=setup({status:'cancelled'});expect(await x.service.dispatch('j1')).toMatchObject({status:'cancelled'});expect(x.gateway).not.toHaveBeenCalled();});
  it('policy suppressed by claim: nothing sent and no in-app card',async()=>{const x=setup({status:'suppressed'});expect(await x.service.dispatch('j1')).toMatchObject({status:'suppressed'});expect(x.tables.notifications).toHaveLength(0);expect(x.gateway).not.toHaveBeenCalled();});
  it('a gateway timeout is uncertain and never automatically replayed',async()=>{const x=setup();x.gateway.mockRejectedValueOnce(new Error('timeout'));expect(await x.service.dispatch('j1')).toMatchObject({status:'uncertain'});await x.service.dispatch('j1');expect(x.gateway).toHaveBeenCalledTimes(1);});
  it('exact local occurrence acknowledgement skips duplicate push',async()=>{const x=setup({},[{id:'d1',channel_type:'fcm',token:'ExponentPushToken[one]',armed_occurrences:['s1:2026-12-24T13:30:00.000Z']}]);expect(await x.service.dispatch('j1')).toMatchObject({status:'sent'});expect(x.gateway).not.toHaveBeenCalled();expect(x.tables.notification_deliveries[0].status).toBe('local');});
  it('arming timestamp without exact occurrence acknowledgement does not suppress push',async()=>{const x=setup({},[{id:'d1',channel_type:'fcm',token:'ExponentPushToken[one]',armed_at:new Date().toISOString()}]);await x.service.dispatch('j1');expect(x.gateway).toHaveBeenCalledTimes(1);});
  it('partial failure retries rejected device only, not previously accepted device',async()=>{
    const x=setup({},[{id:'d1',channel_type:'fcm',token:'ExponentPushToken[one]'},{id:'d2',channel_type:'fcm',token:'ExponentPushToken[two]'}]);
    x.gateway.mockResolvedValueOnce({ok:true,json:async()=>({data:{status:'ok'}})}).mockResolvedValueOnce({ok:true,json:async()=>({data:{status:'error'}})});
    expect(await x.service.dispatch('j1')).toMatchObject({status:'scheduled'});
    expect(await x.service.dispatch('j1')).toMatchObject({status:'sent'});
    expect(x.gateway).toHaveBeenCalledTimes(3);expect(JSON.parse((x.gateway.mock.calls as any)[2][1].body).to).toBe('ExponentPushToken[two]');
  });
});

describe('queue recovery failures',()=>{
  it('fails closed before querying or dispatching jobs if the durable table is unavailable',async()=>{
    const failure={data:null,error:{message:"Could not find the table 'public.notification_jobs' in the schema cache"}};
    const lt=vi.fn(async()=>failure);
    const select=vi.fn();
    const from=vi.fn(()=>({update:()=>({eq:()=>({lt})}),select}));
    const service=new PushService({admin:{from}} as never);
    const dispatch=vi.spyOn(service,'dispatch');
    await expect(service.drain()).rejects.toThrow('Notification queue recovery failed');
    expect(lt).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
