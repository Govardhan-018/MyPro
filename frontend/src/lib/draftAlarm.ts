/** Draft-local alarms are separate from server-owned occurrences. The durable
 * marker is written BEFORE posting to native, so a lost acknowledgement may
 * never cause a second (server) alarm. Unsupported browsers retain drafts but
 * do not arm alarms. */
const prefix=(owner:string,id:string)=>`mypro.draft-alarm.${owner}.${id}`;
type Marker={at:string;state:'arming'|'armed'|'cancelled'|'expired'};
type Command={action:'arm'|'cancel';owner:string;id:string;at?:string;title?:string};
type Result={ok:boolean;reason?:string};
const margin=30_000;
const supported=()=>typeof window!=='undefined'&&Boolean((window as Window&{__MYPRO_DRAFT_ALARMS__?:boolean}).__MYPRO_DRAFT_ALARMS__&&window.ReactNativeWebView);
function request(command:Command):Promise<Result>{
 if(!supported())return Promise.resolve({ok:false,reason:'Local draft alarms require an updated Android app.'});
 return new Promise(resolve=>{
   const request=crypto.randomUUID();
   const finish=(result:Result)=>{window.removeEventListener('mypro-shell',listen);clearTimeout(timer);resolve(result);};
   const listen=(event:Event)=>{
     const msg=(event as CustomEvent).detail;
     if(msg?.type==='draft-alarm-reply'&&msg.request===request&&msg.owner===command.owner&&msg.id===command.id)
       finish({ok:msg.ok===true,reason:typeof msg.reason==='string'?msg.reason:undefined});
   };
   const timer=window.setTimeout(()=>finish({ok:false,reason:'Android did not confirm the local alarm.'}),5000);
   window.addEventListener('mypro-shell',listen);
   try{window.ReactNativeWebView!.postMessage(JSON.stringify({type:'draft-alarm',...command,request}));}
   catch{finish({ok:false,reason:'Android alarm bridge unavailable.'});}
 });
}
/** Timed explicit single occurrences only. All-day and recurrence rules stay
 * on the authoritative server, avoiding a second timezone calculation. */
export function draftAlarmAt(body:Record<string,unknown>,now=Date.now()):string|null{
 if(body.all_day||body.recurrence!=='once'||typeof body.starts_at!=='string')return null;
 const start=Date.parse(body.starts_at);
 const at=typeof body.reminder_at==='string'?Date.parse(body.reminder_at):
   typeof body.reminder_offset_minutes==='number'&&Number.isInteger(body.reminder_offset_minutes)&&body.reminder_offset_minutes>=0?
   start-body.reminder_offset_minutes*60000:NaN;
 if(!Number.isFinite(at)||at>start||at<=now+margin||at>now+7*86400000)return null;
 return new Date(at).toISOString();
}
/** The marker precedes the outbox append. If the app is killed between these
 * writes no native command was issued. A concurrent replay cannot miss a
 * possible local alarm. */
export function prepareDraftAlarm(owner:string,body:Record<string,unknown>):boolean{
 const at=draftAlarmAt(body);
 if(!at||!supported()||typeof body.id!=='string'||typeof body.title!=='string')return false;
 const key=prefix(owner,body.id);
 if(localStorage.getItem(key))return false;
 try{localStorage.setItem(key,JSON.stringify({at,state:'arming'} satisfies Marker));return true;}
 catch{return false;}
}
export async function armDraftAlarm(owner:string,body:Record<string,unknown>):Promise<Result|null>{
 if(typeof body.id!=='string'||typeof body.title!=='string')return null;
 const key=prefix(owner,body.id);
 const marker=JSON.parse(localStorage.getItem(key)??'null') as Marker|null;
 if(!marker||marker.state!=='arming')return null;
 const result=await request({action:'arm',owner,id:body.id,at:marker.at,title:body.title});
 if(result.ok){
    const saved=JSON.parse(localStorage.getItem(key)??'null') as Marker|null;
    if(saved?.state==='arming')try{localStorage.setItem(key,JSON.stringify({...saved,state:'armed'}));}catch{/* arming marker remains conservative */}
 }
 return result;
}
/** No server create while device ownership is uncertain. Native verifies
 * exact ID cancellation. Never re-arm after the handoff begins: an unknown
 * server outcome might already own that occurrence. */
export class DraftAlarmElapsed extends Error {}
export async function releaseDraftAlarm(owner:string,id:string,discard=false):Promise<void>{
 const key=prefix(owner,id),raw=localStorage.getItem(key);
 if(!raw)return;
 const marker=JSON.parse(raw) as Marker;
 if(marker.state==='cancelled')return;
 if(!['arming','armed','expired'].includes(marker.state)||!Number.isFinite(Date.parse(marker.at)))throw new Error('Draft alarm ownership needs review.');
 if(!discard&&(marker.state==='expired'||Date.parse(marker.at)<=Date.now()+margin))throw new DraftAlarmElapsed('Local alarm is due or may have fired. Review this draft before creating a cloud reminder.');
 const result=await request({action:'cancel',owner,id});
 if(!result.ok)throw new Error(result.reason??'Open the original Android app to confirm alarm cancellation before syncing.');
 if(!discard&&Date.parse(marker.at)<=Date.now()+margin){
   localStorage.setItem(key,JSON.stringify({...marker,state:'expired'}));
   throw new DraftAlarmElapsed('Local alarm cancellation was too close to its scheduled time. Review before creating a cloud reminder.');
 }
 localStorage.setItem(key,JSON.stringify({...marker,state:'cancelled'}));
}
/** Once the authoritative server receipt is confirmed, a marker is redundant. */
export function finishDraftAlarm(owner:string,id:string){try{localStorage.removeItem(prefix(owner,id));}catch{/* cancelled marker is safe */}}
