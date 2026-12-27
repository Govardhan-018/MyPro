import { describe,it,expect,vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { HealthService } from '../src/health/health-records.module';
const USER={id:'owner',token:'owner-token'} as never;
const ID='00000000-0000-4000-8000-000000000011';
const U='00000000-0000-4000-8000-000000000012';
function setup() {
  const row={id:ID,name:'Throat infection',severity:'MODERATE',started_on:'2026-11-01',ended_on:null,editable:true,editable_until:null,updates:[{id:U,severity:'MILD'}]};
  const rpc=vi.fn(async (name:string,_params:unknown):Promise<{data:unknown,error:null|{code:string,message:string}}>=>({data:name==='health_episode_list_v2'?[row]:ID,error:null}));
  const service=new HealthService({forUser:()=>({rpc})} as never,{} as never);
  return {rpc,service,row};
}
describe('HealthService episode RPCs',()=>{
  it('reads a normalized episode with nested updates, owner scoped',async()=>{
    const {rpc,service}=setup();
    expect(await service.list(USER)).toMatchObject([{id:ID,severity:'moderate',updates:[{id:U,severity:'mild'}],editable:true}]);
    expect(rpc).toHaveBeenCalledWith('health_episode_list_v2',{p_id:null});
  });
  it('requires a symptom and start date and rejects reversed dates', async()=>{
    const {service,rpc}=setup();
    await expect(service.create(USER,{name:'Fever'})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(USER,{name:'Fever',started_on:'2026-12-01',ended_on:'2026-11-30'})).rejects.toBeInstanceOf(BadRequestException);
    expect(rpc).not.toHaveBeenCalled();
    await service.create(USER,{name:'Fever',started_on:'2026-12-01'});
    expect(rpc).toHaveBeenCalledWith('health_episode_write_v2',{p_action:'create',p_id:null,p_payload:{name:'Fever',started_on:'2026-12-01'}});
  });
  it('continues by episode id, not a new start date or parent',async()=>{
    const {rpc,service}=setup();
    const data={update_on:'2026-12-24',expected_update_id:U,confirm_reopen:true,notes:'changed'};
    await service.continue(USER,ID,data);
    expect(rpc).toHaveBeenCalledWith('health_episode_write_v2',{p_action:'continue',p_id:ID,p_payload:data});
    for(const extra of [{started_on:'2026-12-24'},{parent_record_id:ID},{ended_on:'2026-12-24'}])
      await expect(service.continue(USER,ID,{...data,...extra})).rejects.toBeInstanceOf(BadRequestException);
  });
  it('uses one transaction for recovery, edit and deleting a middle update',async()=>{
    const {service,rpc}=setup();
    await service.recover(USER,ID,{ended_on:'2026-12-24',expected_update_id:U});
    await service.update(USER,ID,{name:'Corrected',update_id:U,expected_update_id:U});
    await service.removeUpdate(USER,ID,U);
    expect(rpc.mock.calls.filter(c=>c[0]==='health_episode_write_v2').map(c=>c[1])).toEqual([
      {p_action:'recover',p_id:ID,p_payload:{ended_on:'2026-12-24',expected_update_id:U}},
      {p_action:'edit',p_id:ID,p_payload:{name:'Corrected',update_id:U,expected_update_id:U}},
      {p_action:'delete_update',p_id:ID,p_payload:{update_id:U}},
    ]);
  });
  it.each(['PGRST202','42883'])('safely blocks writes and shows maintenance until 0044 (%s)',async code=>{
    const {service,rpc}=setup();
    rpc.mockResolvedValueOnce({data:null,error:{code,message:'Function missing'}});
    await expect(service.list(USER)).rejects.toBeInstanceOf(ServiceUnavailableException);
    rpc.mockResolvedValueOnce({data:null,error:{code,message:'Function missing'}});
    await expect(service.create(USER,{name:'Fever',started_on:'2026-12-01'})).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
  it.each([['42501',ForbiddenException],['40001',ConflictException],['P0002',NotFoundException],['22023',BadRequestException]] as const)('maps DB error %s to HTTP response',async(code,ErrorType)=>{
    const {service,rpc}=setup();
    rpc.mockResolvedValueOnce({data:null,error:{code,message:'Database validation'}});
    await expect(service.recover(USER,ID,{ended_on:'2026-12-24',expected_update_id:U})).rejects.toBeInstanceOf(ErrorType);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("Health lifecycle API",()=>{
  it("passes title, date correction, revision and recovery note to SQL",async()=>{
    const {service,rpc}=setup();
    await service.editEpisode(USER,ID,{title:"Retitled",started_on:"2026-12-01",expected_revision:2});
    await service.update(USER,ID,{update_id:U,update_on:"2026-12-02",expected_revision:3});
    await service.recover(USER,ID,{ended_on:"2026-12-03",expected_update_id:U,recovery_note:"Recovered",expected_revision:4});
    await service.reopen(USER,ID,{expected_revision:5});
    await service.restore(USER,ID);await service.restoreUpdate(USER,ID,U);
    expect(rpc.mock.calls.filter(c=>c[0]==="health_episode_write_v2").map(c=>c[1])).toEqual([
      {p_action:"episode",p_id:ID,p_payload:{title:"Retitled",started_on:"2026-12-01",expected_revision:2}},
      {p_action:"edit",p_id:ID,p_payload:{update_id:U,update_on:"2026-12-02",expected_revision:3}},
      {p_action:"recover",p_id:ID,p_payload:{ended_on:"2026-12-03",expected_update_id:U,recovery_note:"Recovered",expected_revision:4}},
      {p_action:"reopen",p_id:ID,p_payload:{expected_revision:5}},
      {p_action:"restore_episode",p_id:ID,p_payload:{}},
      {p_action:"restore_update",p_id:ID,p_payload:{update_id:U}},
    ]);
  });
  it("retains medicine IDs, dose, frequency, dates and status on update",async()=>{
    const {service,rpc}=setup();
    const medications=[{id:U,name:"Synthetic",dosage:"10 units",frequency:"Once daily",started_on:"2026-12-01",ended_on:"2026-12-02",course_status:"completed"}];
    await service.update(USER,ID,{medications});
    expect(rpc).toHaveBeenCalledWith("health_episode_write_v2",{p_action:"edit",p_id:ID,p_payload:{medications}});
  });
});
