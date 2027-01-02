/** Health uses the same encrypted snapshot and durable outbox as Ledger and
 * schedules. Pending projections are marked, not confused with server truth. */
import { useRef } from 'react';
import type { HealthRecordInput,HealthRecordRow,HealthUpdateInput,HealthTrashRow } from '@mypro/shared';
import {api} from './api';
import {isApiConfigured} from './env';
import {offlineOwner} from './offlineStore';
import {apiForOwner} from './ownerApi';
import {useDomainRows} from './domainOffline';
import {projectHealth} from './healthProjection';
import {uuid} from './outbox';
export function useHealth(){
 const configured=isApiConfigured;
 const remote=()=>{const owner=offlineOwner();return owner?apiForOwner(owner).health.records():api.health.records();};
 const state=useDomainRows<HealthRecordRow>('health',remote,configured);
 const deleted=useRef(new Map<string,HealthRecordRow>());
 const mutate=async(action:string,id:string,input:Record<string,unknown>,fallback:()=>Promise<HealthRecordRow|unknown>):Promise<HealthRecordRow>=>{
  // Preview / isolated component tests use the established service path.
  if(!offlineOwner()){const value=await fallback();await state.reload();return value as HealthRecordRow;}
  const priorDelete=state.pending.filter(p=>p.entityId===id&&p.change.action.startsWith('delete_')).at(-1)?.change.before as HealthRecordRow|undefined;
  const before=state.rows.find(r=>r.id===id)??priorDelete??deleted.current.get(id);
  if(before&&['delete_episode','delete_update'].includes(action))deleted.current.set(id,before);
  if(action!=='create'&&before?.revision==null)throw new Error('Connect once to refresh this episode.');
  const update=['create','continue'].includes(action)?uuid():undefined;
  let projection=projectHealth(action,id,input,before,update);
  if(action==='restore_update'&&projection){const prior=priorDelete??deleted.current.get(id);const entry=prior?.updates?.find(u=>u.id===input.update_id);if(entry&&!projection.updates?.some(u=>u.id===entry.id))projection={...projection,updates:[...(projection.updates??[]),entry]};}
  await state.change(id,{action,payload:input,expected:action==='create'?undefined:String(before!.revision),update,projection,before});
  return projection??before!;
 };
 return {configured,loading:state.loading,error:state.error,records:state.rows,pending:state.pending,loaded:state.loaded,
  reload:state.reload,clearError:()=>{},save:(input:HealthRecordInput|Record<string,unknown>,id?:string)=>mutate(id?'edit':'create',id??uuid(),input as Record<string,unknown>,()=>id?api.health.update(id,input):api.health.create(input)),
  continueEpisode:(id:string,input:HealthUpdateInput)=>mutate('continue',id,input as Record<string,unknown>,()=>api.health.continue(id,input)),
  recover:(id:string,date:string,latest:string,note?:string|null,revision?:number)=>mutate('recover',id,{ended_on:date,expected_update_id:latest,recovery_note:note,expected_revision:revision},()=>api.health.recover(id,date,latest,note,revision)),
  reopen:(id:string,revision?:number)=>mutate('reopen',id,{expected_revision:revision},()=>api.health.reopen(id,revision)),
  editEpisode:(id:string,input:{title:string;started_on:string;expected_revision?:number})=>mutate('episode',id,input,()=>api.health.editEpisode(id,input)),
  trash:async():Promise<HealthTrashRow[]>=>{
   const local=state.pending.filter(p=>!p.blocked&&p.change.action.startsWith('delete_')).filter(p=>!state.pending.some(q=>q.entityId===p.entityId&&q.change.action===p.change.action.replace('delete_','restore_')&&(q.change.payload.update_id===p.change.payload.update_id))).map(p=>({id:String(p.change.payload.update_id??p.entityId),episode_id:p.entityId,name:(p.change.before as HealthRecordRow|undefined)?.name??'Deleted episode',deleted_at:new Date().toISOString(),kind:p.change.action==='delete_update'?'update' as const:'episode' as const}));
   try{const remote=await api.health.trash();return [...local,...remote.filter(r=>!local.some(l=>l.id===r.id))];}catch{return local;}
  },
  restore:async(id:string)=>{if(!state.pending.some(p=>p.entityId===id)){const row=await api.health.restore(id);await state.reload();return row;}return mutate('restore_episode',id,{},()=>api.health.restore(id));},
  restoreUpdate:async(id:string,updateId:string)=>{if(!state.pending.some(p=>p.entityId===id)){const row=await api.health.restoreUpdate(id,updateId);await state.reload();return row;}return mutate('restore_update',id,{update_id:updateId},()=>api.health.restoreUpdate(id,updateId));},
  removeUpdate:(id:string,updateId:string)=>mutate('delete_update',id,{update_id:updateId},()=>api.health.removeUpdate(id,updateId)),
  remove:async(id:string)=>{await mutate('delete_episode',id,{},()=>api.health.remove(id));}
 };
}
export type HealthState=ReturnType<typeof useHealth>;
