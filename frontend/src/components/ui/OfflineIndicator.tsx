import {useEffect,useState,useRef} from 'react';
import {CloudOff} from 'lucide-react';
import {outbox,type OutboxStatus} from '../../lib/outbox';
import {useConnectionStatus} from '../../lib/networkStatus';
import type {ProtectedDomain} from '../../lib/protectedOffline';
export function PendingDot({domain,id}:{domain:ProtectedDomain|'habits'|'calendar'|'knowledge';id:string}){
 const check=()=>domain==='habits'?outbox.pendingHabits().some(op=>'habitId' in op&&op.habitId===id):domain==='calendar'?outbox.pendingCalendar().some(op=>op.kind==='calendar.create'?op.body.id===id:op.kind==='calendar.change'&&op.eventId===id):domain==='knowledge'?outbox.pendingKnowledge().some(op=>'annotationId' in op&&op.annotationId===id):(outbox.pendingDomain(domain).some(op=>op.entityId===id)||(domain==='schedules'&&outbox.pendingSchedules().some(op=>op.scheduleId===id)));
 const [pending,setPending]=useState(check);useEffect(()=>{setPending(check());return outbox.subscribe(()=>setPending(check()));},[domain,id]);
 return pending?<span className="offline-item-dot" title="Waiting to sync" aria-label="Waiting to sync"/>:null;
}
export function OfflineIndicator(){
 const connection=useConnectionStatus();const [status,setStatus]=useState<OutboxStatus>(()=>outbox.status());const [open,setOpen]=useState(false);const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>outbox.subscribe(setStatus),[]);
 const offline=status.online===false||connection==='offline';
 const label=offline?'Offline':(status.rejected||status.lastError)?'Review':connection==='syncing'?'Syncing':null;
 const lastLabel=useRef('Offline');if(label)lastLabel.current=label;const showOffline=(label??lastLabel.current)==='Offline';
 useEffect(()=>{setOpen(false);clearTimeout(timer.current);return()=>clearTimeout(timer.current);},[connection,offline]);
 const toggle=()=>{clearTimeout(timer.current);setOpen(!open);if(offline&&!open)timer.current=setTimeout(()=>setOpen(false),5500);};
 return <div className={'offline-indicator'+(label?' is-visible':'')} inert={!label}><button type="button" className={showOffline?'offline-cloud-button':'offline-header-pill'} aria-label={(label??'Online')+' — sync status'} aria-expanded={open} onClick={toggle}>{showOffline?<CloudOff size={19} aria-hidden="true"/>:<><i/>{label??lastLabel.current}</>}</button>
 <div className={'offline-review-popover'+(open?' is-open':'')} inert={!open} role="dialog" aria-label="Sync status">
  {offline&&<p>Downloaded books, saved records, supported edits and downloaded AI models still work offline. Changes sync when you reconnect.</p>}
  <p>{status.pending?status.pending+' saved change(s) waiting to sync':offline?'Showing data saved on this device.':'Syncing saved changes.'}</p>
  {!offline&&status.lastError&&status.rejected===0&&<p>Sync could not finish. Check your connection or device storage and try sync again.</p>}
  {!offline&&status.rejected>0&&<p>Some changes need review. The server version is kept; your saved change has not been discarded.</p>}
  {!offline&&outbox.blocked().map(op=><div key={op.id} className="offline-review-action"><span>{op.kind==='domain.change'?op.domain:op.kind.split('.')[0]} · review required</span>
   {(op.kind==='schedule.change'||op.kind==='domain.change'&&op.domain==='schedules')?<small>Open Schedules to choose a new time or discard.</small>:<button onClick={()=>{if(window.confirm('Discard this unsynced change and later edits to the same item? The cloud record stays unchanged.'))void outbox.discardBlocked(op.id);}}>Discard change</button>}
  </div>)}
  {!offline&&<><button onClick={()=>void outbox.flush()}>Try sync</button><button onClick={()=>setOpen(false)}>Close</button></>}
 </div></div>;
}
