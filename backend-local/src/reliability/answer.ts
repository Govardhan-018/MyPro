import type { InvocationReceipt } from '../skills/types';
import type { DisplayBlock, ToolOutput } from '../agent/display-blocks';
import { resultState } from './results';
import { forPeople, failedSummary } from '../skills/receipt-text';
const labels: Record<string,string> = {search_library:'your synced library',search_knowledge:'your knowledge base',list_events:'your calendar',list_tasks:'your tasks',list_habits:'your habits',list_schedules:'your schedules',list_emails:'your mail',sports_fixtures:'matching fixtures',news_search:'recent news',get_weather:'the forecast',send_notification:'your notification',cancel_notifications:'your notification cancellation',create_event:'the calendar event',update_event:'the calendar change',create_task:'the task',update_task:'the task update',send_email:'the email'};
export function unmetGroups(required: readonly string[][], receipts: readonly InvocationReceipt[]) {
  return required.filter(g=>!receipts.some(r=>g.includes(r.skill) && (r.status==='success'||r.status==='needs_approval')));
}
export function explainUnmet(groups: readonly string[][], receipts: readonly InvocationReceipt[]): string {
  return groups.map(g=>{
    const receipt=receipts.find(r=>g.includes(r.skill) && r.error);
    return `I couldn't complete ${labels[g[0]] ?? 'that part of your request'}${receipt?.error ? ': '+forPeople(receipt.error) : '; I could not verify a result'}.`;
  }).join('\n');
}
export function payloadForModel(content: string, receipt: InvocationReceipt, maxChars: number): string {
  if (receipt.status !== 'success') return JSON.stringify({status:receipt.status, reason:receipt.error ?? receipt.summary});
  let data: unknown;
  try { data=JSON.parse(content); } catch { return JSON.stringify({status:'failed',reason:'The result could not be read'}); }
  const state=resultState(data);
  // Preserve valid JSON and the most useful fields, rather than cutting it mid-record.
  const shorten=(v:unknown):unknown=>typeof v==='string' ? v.slice(0,500) : Array.isArray(v) ? v.slice(0,8).map(shorten) :
    v && typeof v==='object' ? Object.fromEntries(Object.entries(v).map(([k,x])=>[k,shorten(x)])) : v;
  const full=JSON.stringify({status:state,data});
  if(full.length<=maxChars)return full;
  const compact=JSON.stringify({status:state,data:shorten(data),truncated:true});
  if(compact.length<=maxChars)return compact;
  if(Array.isArray(data))return JSON.stringify({status:state,data:shorten(data.slice(0,2)),truncated:true});
  const row=data as Record<string,unknown>;
  for(const field of ['fixtures','sources','articles','items','messages','days']){
    if(Array.isArray(row?.[field]))return JSON.stringify({status:state,data:{...shorten({...row,[field]:undefined}) as object,[field]:shorten((row[field] as unknown[]).slice(0,2))},truncated:true});
  }
  return JSON.stringify({status:state,data:shorten(data),truncated:true});
}
export function verifiedAnswer(request:string, receipts: readonly InvocationReceipt[], outputs: readonly ToolOutput[], blocks: readonly DisplayBlock[], required: readonly string[][]): string | undefined {
  const resultFor=(name:string)=>{const found=[...outputs].reverse().find(o=>o.name===name);try{return found?JSON.parse(found.content):null;}catch{return null;}};
  const actions=receipts.filter(r=>r.side_effect!=='read');
  const missing=unmetGroups(required,receipts);
  const successes=actions.filter(r=>r.status==='success').map(r=>r.summary);
  const failures=actions.filter(r=>r.status==='failed'||r.status==='denied').map(r=>`${failedSummary(r.skill)}: ${forPeople(r.error??'Not verified')}`);
  const waiting=actions.filter(r=>r.status==='needs_approval').map(()=> 'Waiting for your approval. Nothing has been sent or removed.');
  const fixture=blocks.find(b=>b.kind==='fixtures');
  let evidence:string|undefined;
  if(fixture?.kind==='fixtures' && fixture.items.length) {
    const f=fixture.items[0], data=resultFor('sports_fixtures');
    const status=data?.match_status;
    evidence=`${status==='unverified'?'I could not verify the requested match format or team; the closest listed fixture is ':status==='nonmatch'?'No confirmed matching fixture was found; the nearest other fixture is ':''}${f.home} vs ${f.away} — ${f.starts_at_local??'time unconfirmed'}${f.venue?' at '+f.venue:''}.${f.format?' Format: '+f.format+'.':''} ${f.source_url?'Source: '+f.source_url:''}`;
  }
  if(!actions.length && required.length===1 && required[0][0]==='search_library'){
    const rows=resultFor('search_library');
    if(Array.isArray(rows)) evidence=rows.length ? rows.slice(0,8).map((r:any)=>`${r.title}${typeof r.progress==='number'?' ('+r.progress+'% complete)':''}`).join('\n') :
      'No matching items were found in your synced library. Offline changes may not have synced yet.';
  }
  if(!actions.length && required.length===1 && !evidence) {
    const name=required[0][0], data=resultFor(name);
    if(data && resultState(data)==='empty') evidence=`No matching results were found in ${labels[name]??'the available records'}.`;
  }
  if(!evidence&&required.some(g=>g.includes('sports_fixtures'))){
    const data=resultFor('sports_fixtures');
    if(data?.answer_from==='web'||data?.answer_from==='news')evidence='I could not verify an exact fixture listing. Related sources are shown below; their dates and match times are not independently confirmed.';
  }
  if(actions.length || missing.length || evidence) return [evidence,...successes,...waiting,...failures,missing.length?explainUnmet(missing,receipts):undefined].filter(Boolean).join('\n');
  return undefined;
}
