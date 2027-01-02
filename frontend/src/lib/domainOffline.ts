import {useCallback,useEffect,useRef,useState} from 'react';
import {offlineOwner,onOfflineResume,getSnapshot} from './offlineStore';
import {getProtected,putProtected,startProtectedRefresh,seal,unseal,type ProtectedDomain} from './protectedOffline';
import {outbox,uuid} from './outbox';
import {connectionStatus,isNetworkError} from './networkStatus';
export type DomainRow={id:string};
export type DomainChange={action:string;payload:Record<string,unknown>;expected?:string;previous?:string;update?:string;projection:DomainRow|null;before?:DomainRow};
export type PendingDomain={id:string;entityId:string;blocked?:boolean;change:DomainChange};
export async function pendingDomain(owner:string,domain:ProtectedDomain):Promise<PendingDomain[]>{
 return Promise.all(outbox.pendingDomain(domain).map(async op=>({id:op.id,entityId:op.entityId,blocked:op.blocked,change:await unseal<DomainChange>(owner,'operation:'+op.id,op.cipher)})));
}
export function projectDomain<T extends DomainRow>(rows:T[],ops:PendingDomain[]):T[]{
 let projected=rows.slice();
 for(const op of ops){
   // Retain a conflicted desired change for review but don't claim it is
   // canonical or apply its dependent operations on stale server data.
   if(op.blocked||ops.some(p=>p.blocked&&p.entityId===op.entityId))continue;
   if(op.change.projection===null)projected=projected.filter(r=>r.id!==op.entityId);
   else projected=projected.some(r=>r.id===op.entityId)?projected.map(r=>r.id===op.entityId?op.change.projection as T:r):[op.change.projection as T,...projected];
 }
 return projected;
}
/** Do not silently rebase an edit made from a stale tab onto another tab's
 * pending full-row projection. Only an edit based on that projection may
 * inherit its receipt. Deleted Health episodes can explicitly be restored. */
export function chainDomainChange(change:DomainChange,prior:PendingDomain|undefined):DomainChange {
 if(!prior)return change;
 if(prior.blocked)throw new Error('Review the earlier saved change first.');
 const normalized=(value:unknown):unknown=>Array.isArray(value)?value.map(normalized):
  value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,normalized(v)])):value;
 const base=prior.change.projection??(change.action==='restore_episode'?prior.change.before:undefined);
 if(!base||!change.before||JSON.stringify(normalized(base))!==JSON.stringify(normalized(change.before)))
  throw new Error('This record has a newer saved change. Reopen it before editing.');
 return {...change,previous:prior.id};
}
export async function enqueueDomain(owner:string,domain:ProtectedDomain,id:string,change:DomainChange):Promise<string>{
 if(offlineOwner()!==owner)throw new Error('Account changed');
 const opId=uuid();
 // Serialize writers across browser tabs while encrypting the independent
 // journal record; the transport still owns the shared IndexedDB outbox.
 const work=async()=>{
  await outbox.hydrate();
  const queue=await pendingDomain(owner,domain),prior=queue.filter(q=>q.entityId===id).at(-1);
  change=chainDomainChange(change,prior);
  const cipher=await seal(owner,'operation:'+opId,change);
  if(offlineOwner()!==owner||!await outbox.pushDomain({kind:'domain.change',domain,entityId:id,cipher},opId))throw new Error('Could not save the change on this device.');
  return opId;
 };
 return navigator.locks?navigator.locks.request('mypro-domain-write:'+owner,work):work();
}
export function useDomainRows<T extends DomainRow>(domain:ProtectedDomain,fetchRows:()=>Promise<T[]>,enabled=true){
 const [rows,setRows]=useState<T[]>([]),[pending,setPending]=useState<PendingDomain[]>([]),[loading,setLoading]=useState(enabled),[loaded,setLoaded]=useState(false),[error,setError]=useState<string|null>(null);
 const active=useRef(false),projectionGeneration=useRef(0),generation=useRef(0),confirmed=useRef<T[]|null>(null),fetchRef=useRef(fetchRows);fetchRef.current=fetchRows;
 const refreshProjection=useCallback(async()=>{
  const owner=offlineOwner();if(!owner)return;const revision=++projectionGeneration.current;
  try{let stored=await getProtected<T[]>(owner,domain);if(stored===null&&domain==='schedules'){const legacy=await getSnapshot<T[]>('schedules');if(legacy){stored=legacy.value;await putProtected(owner,domain,stored);}}const ops=await pendingDomain(owner,domain);
   if(!active.current||offlineOwner()!==owner||revision!==projectionGeneration.current)return;
   if(stored!==null){confirmed.current=stored;setLoaded(true);}
   setPending(ops);setRows(projectDomain(confirmed.current??[],ops));
   if(stored!==null||ops.length)setLoading(false);
  }catch{if(active.current)setError('Saved data could not be opened.');}
 },[domain]);
 const reload=useCallback(async()=>{
  if(!enabled)return;const owner=offlineOwner(),token=++generation.current;
  if(owner)await refreshProjection();
  try{
   const refresh=owner?startProtectedRefresh(owner,domain):undefined;
   const remote=await fetchRef.current();connectionStatus.succeeded();
   if(!active.current||token!==generation.current||offlineOwner()!==owner)return;
   if(owner){try{if(!(await putProtected(owner,domain,remote,refresh))){await refreshProjection();return;}}catch{if(offlineOwner()!==owner)return;}}
   confirmed.current=remote;setLoaded(true);setError(null);
   const ops=owner?await pendingDomain(owner,domain):[];
   if(active.current&&token===generation.current&&offlineOwner()===owner){setPending(ops);setRows(projectDomain(remote,ops));}
  }catch(e){if(isNetworkError(e))connectionStatus.failed();if(active.current&&token===generation.current)setError(isNetworkError(e)?null:'Could not refresh saved data.');}
  finally{if(active.current&&token===generation.current)setLoading(false);}
 },[domain,enabled,refreshProjection]);
 useEffect(()=>{if(!enabled){setLoading(false);return;}active.current=true;void reload();
  const off=outbox.subscribe(()=>void refreshProjection());
  const resume=onOfflineResume(()=>void reload());
  return()=>{active.current=false;generation.current++;off();resume();};
 },[enabled,reload,refreshProjection]);
 const change=async(id:string,operation:DomainChange)=>{
  const owner=offlineOwner();if(!owner)throw new Error('Sign in first.');
  await enqueueDomain(owner,domain,id,operation);await refreshProjection();
 };
 return {rows,pending,loading,loaded,error,reload,change,refreshProjection};
}
