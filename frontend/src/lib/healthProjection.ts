import type {HealthRecordRow,HealthUpdateRow} from '@mypro/shared';
import {timeline} from '../components/health/healthModel';
export function projectHealth(action:string,id:string,input:Record<string,unknown>,before?:HealthRecordRow,updateId?:string):HealthRecordRow|null {
 const now=new Date().toISOString();
 const fields={...input} as Partial<HealthRecordRow>&{medications?:HealthRecordRow['health_medications']};
 const {medications,...plain}=fields;
 if(action==='delete_episode')return null;
 if(action==='create'){
   const base={id,name:String(input.name),started_on:String(input.started_on),ended_on:input.ended_on as string|null??null,severity:fields.severity??null,created_at:now,editable:true,editable_until:null,revision:0,...plain,health_medications:medications??[]} satisfies HealthRecordRow;
   const update={...base,id:updateId!,update_on:base.started_on,episode_position:1} as HealthUpdateRow;
   return {...base,id,revision:1,updates:[update]};
 }
 if(!before)throw new Error('Open the saved episode first.');
 const updates=timeline(before);let next={...before,revision:(before.revision??0)+1,updates};
 if(action==='recover')return {...next,ended_on:String(input.ended_on),recovery_note:input.recovery_note as string|null??null};
 if(action==='reopen')return {...next,ended_on:null,recovery_note:null,recovery_history:[...(before.recovery_history??[]),...(before.ended_on?[{ended_on:before.ended_on,note:before.recovery_note??null}]:[])]};
 if(action==='episode')return {...next,name:String(input.title),started_on:String(input.started_on),updates:updates.map(u=>u.episode_position===1?{...u,started_on:String(input.started_on),update_on:String(input.started_on)}:u)};
 if(action==='continue'){
   const source=updates.filter(u=>u.update_on<=String(input.update_on)).at(-1)??updates[0];
   next.updates=[...updates,{...source,...plain,id:updateId!,started_on:String(input.update_on),update_on:String(input.update_on),episode_position:Math.max(...updates.map(u=>u.episode_position))+1,created_at:now,notes:fields.notes??null,health_medications:medications??source.health_medications} as HealthUpdateRow];
 }else if(action==='edit'){
   const target=input.update_id??updates.at(-1)?.id;
   next.updates=updates.map(u=>u.id===target?{...u,...plain,id:u.id,health_medications:medications??u.health_medications}:u);
 }else if(action==='delete_update')next.updates=updates.filter(u=>u.id!==input.update_id);
 else if(action==='restore_episode'||action==='restore_update')return next;
 const latest=timeline(next).at(-1);
 if(latest)next={...next,severity:latest.severity,doctor:latest.doctor,doctor_visited:latest.doctor_visited,health_medications:latest.health_medications};
 return next;
}
