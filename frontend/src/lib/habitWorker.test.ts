import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe,expect,it,vi } from 'vitest';
const code=readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8');
const id='b0f9e9ae-6666-4a4b-8a8a-e42c5a234567';
function worker(client?:{url:string;focus:()=>Promise<void>;postMessage:(v:unknown)=>void},fetch=vi.fn(async()=>({ok:true}))){
  const listeners:Record<string,(event:any)=>void>={};
  const showNotification=vi.fn(async()=>{}),openWindow=vi.fn(async()=>{});
  const self={location:{origin:'https://mypro.example'},registration:{showNotification},clients:{matchAll:async()=>client?[client]:[],openWindow},addEventListener:(name:string,cb:(e:any)=>void)=>{listeners[name]=cb;}};
  runInNewContext(code,{self,URL,Date,fetch});
  return {listeners,showNotification,openWindow,fetch};
}
describe('habit push worker',()=>{
  it('uses category artwork and exactly two actions',async()=>{
    const {listeners,showNotification}=worker();
    let pending:Promise<unknown>|undefined;
    listeners.push({data:{json:()=>({kind:'habit_nudge',id:'job',habit_id:id,date:'2026-12-27',title:'Read',body:'3 days streak',deeplink:'/habits?habit='+id})},waitUntil:(p:Promise<unknown>)=>{pending=p;}});
    await pending;
    expect(showNotification).toHaveBeenCalledWith('Read',expect.objectContaining({badge:expect.stringMatching(/^data:image\/png;base64,/),actions:[{action:'done',title:'Mark done'},{action:'snooze',title:'Snooze 10 min'}],data:expect.objectContaining({habit_id:id,date:'2026-12-27'})}));
  });
  it('preserves the action buttons and ID when native artwork is rejected',async()=>{
    const {listeners,showNotification}=worker();
    showNotification.mockRejectedValueOnce(new Error('Artwork unsupported'));
    let pending:Promise<unknown>|undefined;
    listeners.push({data:{json:()=>({kind:'habit_nudge',id:'job',habit_id:id,date:'2026-12-27',title:'Read'})},waitUntil:(p:Promise<unknown>)=>{pending=p;}});
    await pending;
    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(showNotification).toHaveBeenLastCalledWith('Read',expect.objectContaining({badge:'/notification-badge.png',tag:'mypro-job',actions:[{action:'done',title:'Mark done'},{action:'snooze',title:'Snooze 10 min'}]}));
  });
  it.each(['done','snooze'])('uses signed action without opening a window: %s',async(action)=>{
    const {listeners,openWindow,fetch}=worker();let pending:Promise<unknown>|undefined;
    listeners.notificationclick({action,notification:{close:vi.fn(),data:{kind:'habit_nudge',habit_id:id,date:'2026-12-27',action_token:'signed-token',action_url:'https://agent.example/api/v1/internal/habit-action'}},waitUntil:(p:Promise<unknown>)=>{pending=p;}});
    await pending;
    expect(fetch).toHaveBeenCalledWith('https://agent.example/api/v1/internal/habit-action',expect.objectContaining({method:'POST',body:JSON.stringify({token:'signed-token',action})}));
    expect(openWindow).not.toHaveBeenCalled();
  });
  it.each(['done','snooze',''])('cold start route for %s action',async(action)=>{
    const {listeners,openWindow}=worker();let pending:Promise<unknown>|undefined;
    listeners.notificationclick({action,notification:{close:vi.fn(),data:{kind:'habit_nudge',habit_id:id,date:'2026-12-27',deeplink:'/habits?habit='+id}},waitUntil:(p:Promise<unknown>)=>{pending=p;}});
    await pending;
    expect(openWindow).toHaveBeenCalledWith(action?'/#habits?'+action+'='+id+'&date=2026-12-27':'/#habits?habit='+id);
  });
});
