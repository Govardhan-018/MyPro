/** Health episode data layer. Failed mutations leave the local record intact. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HealthRecordInput, HealthRecordRow, HealthUpdateInput, HealthTrashRow } from '@mypro/shared';
import { api, ApiError } from './api';
import { isApiConfigured } from './env';
import {offlineOwner} from './offlineStore';
import {apiForOwner} from './ownerApi';
import {healthVaultExists,openHealthVault,eraseHealthVault,type HealthDraft,type HealthVault,type HealthPrivateData} from './healthVault';

export interface HealthState {
  configured: boolean;
  loading: boolean;
  error: string | null;
  records: HealthRecordRow[];
  reload: () => Promise<void>;
  /** Create (no id) or edit (id). Throws with the server's message. */
  save: (input: HealthRecordInput | (Partial<HealthRecordInput> & { update_id?: string; expected_update_id?: string }), id?: string) => Promise<HealthRecordRow>;
  continueEpisode: (id: string, input: HealthUpdateInput) => Promise<HealthRecordRow>;
  recover: (id: string, date: string, latestId: string, note?: string | null, revision?: number) => Promise<HealthRecordRow>;
  reopen: (id:string, revision?:number) => Promise<HealthRecordRow>;
  editEpisode: (id:string, input:{title:string; started_on:string; expected_revision?:number}) => Promise<HealthRecordRow>;
  trash: () => Promise<HealthTrashRow[]>;
  restore: (id:string) => Promise<HealthRecordRow>;
  restoreUpdate: (id:string, updateId:string) => Promise<HealthRecordRow>;
  removeUpdate: (id: string, updateId: string) => Promise<HealthRecordRow>;
  remove: (id: string) => Promise<void>;
  clearError: () => void;
  privateCache: {exists:boolean;data:HealthPrivateData|null;error:string;working:boolean;cachedAt:string|null;unlock:(password:string)=>Promise<void>;lock:()=>void;erase:()=>Promise<void>;queue:(draft:HealthDraft)=>Promise<void>;sync:()=>Promise<void>;discard:(id:string)=>Promise<void>};
}

const message = (err: unknown) =>
  err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong';

export function useHealth(): HealthState {
  const configured = isApiConfigured;
  const [records, setRecords] = useState<HealthRecordRow[]>([]);
  const [loading, setLoading] = useState(configured);
  const [error, setError] = useState<string | null>(null);
  const handle=useRef<HealthVault|null>(null),active=useRef(true),confirmed=useRef<HealthRecordRow[]|null>(null);
  const [exists,setExists]=useState(false),[privateData,setPrivateData]=useState<HealthPrivateData|null>(null);
  const [privateError,setPrivateError]=useState(''),[working,setWorking]=useState(false),[cachedAt,setCachedAt]=useState<string|null>(null);
  const privateBusy=useRef(false);
  const refreshId=useRef(0);
  const safe=(owner:string|null)=>active.current&&offlineOwner()===owner;
  const refreshPrivate=async(rows:HealthRecordRow[])=>{const owner=offlineOwner(),vault=handle.current;if(vault)try{const value=await vault.update(d=>({...d,records:rows,savedAt:new Date().toISOString()}));if(safe(owner))setPrivateData(value);}catch{if(safe(owner))setPrivateError('Private cache could not be refreshed.');}};


  const reload = useCallback(async () => {
    if (!configured) return;
    const generation=++refreshId.current;
    try {
      if(navigator.onLine===false)throw new Error('Offline — unlock your private device cache to see saved records.');
      const owner=offlineOwner();
      const rows=owner?await apiForOwner(owner).health.records():await api.health.records();
      if(!safe(owner)||generation!==refreshId.current)return;
      confirmed.current=rows;setRecords(rows);setCachedAt(null);setError(null);
      await refreshPrivate(rows);
    } catch (err) {
      if(generation===refreshId.current)setError(message(err));
    } finally {
      if(generation===refreshId.current)setLoading(false);
    }
  }, [configured]);

  useEffect(() => {
    active.current=true;const owner=offlineOwner();
    if(owner)void healthVaultExists(owner).then(value=>{if(safe(owner))setExists(value);}).catch(()=>{});
    void reload();
    const refresh=()=>void reload();window.addEventListener('online',refresh);
    return()=>{active.current=false;handle.current?.close();handle.current=null;confirmed.current=null;window.removeEventListener('online',refresh);};
  }, [reload]);

  const store = useCallback(async (request: () => Promise<HealthRecordRow>) => {
    try {
      if(navigator.onLine===false)throw new Error('This Health action requires a connection. No change was made.');
      const owner=offlineOwner(), row = await request();
      if(!safe(owner))throw new Error('Account changed');
      refreshId.current++;
      const merge=(list:HealthRecordRow[])=>list.some(r=>r.id===row.id)?list.map(r=>r.id===row.id?row:r):[row,...list];
      setRecords(merge);
      if(confirmed.current){const next=merge(confirmed.current);confirmed.current=next;await refreshPrivate(next);}
      else void reload();
      return row;
    } catch (err) {
      if (err instanceof ApiError && [403, 409].includes(err.status)) void reload();
      throw err;
    }
  }, [reload]);

  const save: HealthState['save'] = (input, id) =>
    store(() => id ? api.health.update(id, input) : api.health.create(input));
  const continueEpisode: HealthState['continueEpisode'] = (id,input) =>
    store(() => api.health.continue(id,input));
  const recover: HealthState['recover'] = (id,date,latest,note,revision) =>
    store(() => api.health.recover(id,date,latest,note,revision));
  const removeUpdate: HealthState['removeUpdate'] = (id,updateId) =>
    store(() => api.health.removeUpdate(id,updateId));
  const remove = useCallback(async (id: string) => {
    if(navigator.onLine===false)throw new Error('Deleting Health records requires a connection.');
    const owner=offlineOwner();if(owner)await apiForOwner(owner).health.remove(id);else await api.health.remove(id);
    if(!safe(owner))throw new Error('Account changed');
    refreshId.current++;setRecords(list=>list.filter(r=>r.id!==id));
    if(confirmed.current){const next=confirmed.current.filter(r=>r.id!==id);confirmed.current=next;await refreshPrivate(next);}else void reload();
  }, []);

  const unlock=async(password:string)=>{
    const owner=offlineOwner();if(!owner||privateBusy.current)return;
    privateBusy.current=true;setWorking(true);setPrivateError('');
    try{
      const vault=await openHealthVault(owner,password,!exists);
      if(!safe(owner)){vault.close();return;}
      handle.current=vault;setExists(true);
      let data=await vault.data();
      if(confirmed.current&&navigator.onLine!==false&&!error)data=await vault.update(d=>({...d,records:confirmed.current,savedAt:new Date().toISOString()}));
      else if(data.records){setRecords(data.records);setCachedAt(data.savedAt);setLoading(false);}
      if(safe(owner))setPrivateData(data);
    }catch{handle.current?.close();handle.current=null;setPrivateData(null);setPrivateError('Could not unlock protected Health storage.');}
    finally{privateBusy.current=false;setWorking(false);}
  };
  const lock=()=>{handle.current?.close();handle.current=null;setPrivateData(null);if(cachedAt){setRecords([]);setCachedAt(null);}};
  const erase=async()=>{const owner=offlineOwner();if(!owner||privateBusy.current)return;lock();try{await eraseHealthVault(owner);if(safe(owner))setExists(false);}catch{if(safe(owner))setPrivateError('Could not erase the device cache.');}};
  const queueDraft=async(draft:HealthDraft)=>{
    const vault=handle.current,owner=offlineOwner();if(!vault||!owner)throw new Error('Unlock private offline Health first.');
    const data=await vault.update(d=>{
      if(d.drafts.some(x=>x.id===draft.id))throw new Error('This update is already saved.');
      if(draft.kind==='continue'&&d.drafts.some(x=>x.kind==='continue'&&x.episodeId===draft.episodeId))throw new Error('Sync the earlier update for this episode first.');
      return {...d,drafts:[...d.drafts,draft]};
    });if(safe(owner))setPrivateData(data);
  };
  const discard=async(id:string)=>{if(!handle.current||privateBusy.current)return;try{const data=await handle.current.update(d=>({...d,drafts:d.drafts.filter(x=>x.id!==id)}));setPrivateData(data);}catch{setPrivateError('Could not discard draft.');}};
  const sync=async()=>{
    const owner=offlineOwner(),vault=handle.current;if(!owner||!vault||privateBusy.current||navigator.onLine===false)return;
    privateBusy.current=true;setWorking(true);setPrivateError('');
    try{
      const remote=apiForOwner(owner).health;
      for(const draft of (await vault.data()).drafts){
        if(draft.state==='blocked')break;
        // Existing health RPC receives immutable request UUIDs and episode
        // revisions. A lost response is safe to replay with the same ID.
        await vault.update(d=>{if(!d.drafts.some(x=>x.id===draft.id&&x.state!=='blocked'))throw new Error('Draft no longer pending');return {...d,drafts:d.drafts.map(x=>x.id===draft.id?{...x,state:'attempted'}:x)};});
        try{
          const row=draft.kind==='create'?await remote.create({...draft.input,request_id:draft.id}):await remote.continue(draft.episodeId,{...draft.input,request_id:draft.id});
          if(draft.kind==='continue'&&row.id!==draft.episodeId)throw new Error('Health receipt mismatch');
          const rows=await remote.records();if(!safe(owner)||!rows.some(r=>r.id===row.id))throw new Error('Health receipt not confirmed');
          const data=await vault.update(d=>({...d,records:rows,savedAt:new Date().toISOString(),drafts:d.drafts.filter(x=>x.id!==draft.id)}));
          confirmed.current=rows;setRecords(rows);setCachedAt(null);setPrivateData(data);setError(null);
        }catch(e){
          if(e instanceof ApiError&&e.status>=400&&e.status<500&&![401,408,429].includes(e.status)){
            const data=await vault.update(d=>({...d,drafts:d.drafts.map(x=>x.id===draft.id?{...x,state:'blocked'}:x)}));setPrivateData(data);
          }
          throw e;
        }
      }
    }catch{if(safe(owner))setPrivateError('Sync paused. Private drafts are retained for review.');}
    finally{privateBusy.current=false;setWorking(false);}
  };
  useEffect(()=>{const onHidden=()=>{if(document.visibilityState==='hidden'&&handle.current&&!privateBusy.current)lock();};document.addEventListener('visibilitychange',onHidden);return()=>document.removeEventListener('visibilitychange',onHidden);},[cachedAt]);
  const privateCache={exists,data:privateData,error:privateError,working,cachedAt,unlock,lock,erase,queue:queueDraft,sync,discard};
  return { configured, loading, error, records, reload, save, continueEpisode, recover,privateCache,
    reopen: (id,revision)=>store(()=>api.health.reopen(id,revision)),
    editEpisode: (id,input)=>store(()=>api.health.editEpisode(id,input)),
    trash: api.health.trash,
    restore: id=>store(()=>api.health.restore(id)),
    restoreUpdate: (id,updateId)=>store(()=>api.health.restoreUpdate(id,updateId)),
    removeUpdate, remove, clearError: () => setError(null) };
}
