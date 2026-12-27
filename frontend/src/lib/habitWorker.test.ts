import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe,expect,it,vi } from 'vitest';
const code=readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8');
const id='b0f9e9ae-6666-4a4b-8a8a-e42c5a234567';
function worker(client?:{url:string;focus:()=>Promise<void>;postMessage:(v:unknown)=>void}){
  const listeners:Record<string,(event:any)=>void>={};
  const showNotification=vi.fn(async()=>{}),openWindow=vi.fn(async()=>{});
  const self={location:{origin:'https://mypro.example'},registration:{showNotification},clients:{matchAll:async()=>client?[client]:[],openWindow},addEventListener:(name:string,cb:(e:any)=>void)=>{listeners[name]=cb;}};
  runInNewContext(code,{self,URL,Date});
  return {listeners,showNotification,openWindow};
}
describe('habit push worker',()=>{
  it('uses system notification with monochrome badge and exactly two actions',async()=>{
    const {listeners,showNotification}=worker();
    let pending:Promise<unknown>|undefined;
    listeners.push({data:{json:()=>({kind:'habit_nudge',id:'job',habit_id:id,date:'2026-12-27',title:'Read',body:'3 days streak',deeplink:'/habits?habit='+id})},waitUntil:(p:Promise<unknown>)=>{pending=p;}});
    await pending;
    expect(showNotification).toHaveBeenCalledWith('Read',expect.objectContaining({badge:'/notification-badge.png',actions:[{action:'done',title:'Mark done'},{action:'snooze',title:'Snooze 1h'}],data:expect.objectContaining({habit_id:id,date:'2026-12-27'})}));
  });
  it.each(['done','snooze',''])('cold start route for %s action',async(action)=>{
    const {listeners,openWindow}=worker();let pending:Promise<unknown>|undefined;
    listeners.notificationclick({action,notification:{close:vi.fn(),data:{kind:'habit_nudge',habit_id:id,date:'2026-12-27',deeplink:'/habits?habit='+id}},waitUntil:(p:Promise<unknown>)=>{pending=p;}});
    await pending;
    expect(openWindow).toHaveBeenCalledWith(action?'/#habits?'+action+'='+id+'&date=2026-12-27':'/#habits?habit='+id);
  });
});
