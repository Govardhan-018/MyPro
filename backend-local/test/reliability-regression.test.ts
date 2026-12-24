import { describe, expect, it, vi } from 'vitest';
import { ASSISTANT_ZONE,localTime,localDayWindow,timeContext,withLocalTimes,isInstant } from '../src/reliability/time';
import { authorizesWrite, capabilityQuestion, explicitlyMutating, notificationRequested, prohibited, requiredReads } from '../src/reliability/intent';
import { notificationCommand } from '../src/notifications/notification-intent';
import { blockedSkill, classifyFailure, normalizeResult, resultState, runRead, verifyWrite } from '../src/reliability/results';
import { payloadForModel, verifiedAnswer } from '../src/reliability/answer';
import { buildBlocks } from '../src/agent/display-blocks';
import { fixtureIdentity } from '../src/research/providers/thesportsdb.provider';
import { withinDays } from '../src/research/research.service';
import { SKILLS } from '../src/skills/definitions';
import { SkillsService } from '../src/skills/skills.service';
import { decidePlan } from '../src/agent/plan-trigger';
import type { InvocationReceipt, SkillContext } from '../src/skills/types';

const now=new Date('2026-12-24T13:30:00Z');
const user={id:'owner',token:'token'} as never;
const context={user,now,timezone:ASSISTANT_ZONE} as SkillContext;
const fixture={home:'India',away:'Sri Lanka',starts_at:'2026-12-24T13:30:00Z',venue:'Cuttack'};
const receipt=(skill:string,status:InvocationReceipt['status']='success',side_effect:InvocationReceipt['side_effect']='read'):InvocationReceipt=>({id:'r',skill,status,side_effect,args:{},summary:'Verified'});
const skill=(name:string)=>SKILLS.find(s=>s.name===name)!;
const result=(name:string,data:unknown)=>({name,content:JSON.stringify(normalizeResult(name,data))});

describe('regression questions — clock, fixture, search and replies',()=>{
  it('01 When is the next India match? Text and card both show 19:00 IST',()=>{
    const outputs=[result('sports_fixtures',{found:true,fixtures:[fixture]})];
    const blocks=buildBlocks(outputs);expect(blocks[0]).toMatchObject({kind:'fixtures',items:[{starts_at_local:expect.stringContaining('19:00 IST')}]});
    expect(verifiedAnswer('next India match',[receipt('sports_fixtures')],outputs,blocks,[['sports_fixtures']])).toContain('19:00 IST');
  });
  it('02 Next Indian men ODI? Unverified format is explained, not asserted',()=>{
    const outputs=[result('sports_fixtures',{found:true,match_status:'unverified',fixtures:[fixture]})];
    expect(verifiedAnswer('next ODI',[receipt('sports_fixtures')],outputs,buildBlocks(outputs),[['sports_fixtures']])).toMatch(/could not verify.*closest listed fixture/i);
  });
  it('03 Next ODI but nearest is T20? Explicit nonmatch',()=>{
    const outputs=[result('sports_fixtures',{found:true,match_status:'nonmatch',fixtures:[{...fixture,format:'T20'}]})];
    expect(verifiedAnswer('next ODI',[receipt('sports_fixtures')],outputs,buildBlocks(outputs),[['sports_fixtures']])).toMatch(/No confirmed matching fixture.*T20/);
  });
  it('04 What if start time is unknown? No invented midnight kickoff',()=>expect(localTime('2026-12-24T00:00:00Z',true)).toMatch(/time TBC/));
  it('05 Today just before India midnight',()=>expect(localDayWindow(new Date('2026-12-24T18:29:59Z')).from).toBe('2026-12-23T18:30:00.000Z'));
  it('06 Today at India midnight',()=>expect(localDayWindow(new Date('2026-12-24T18:30:00Z')).from).toBe('2026-12-24T18:30:00.000Z'));
  it('07 Tomorrow near midnight',()=>expect(localDayWindow(new Date('2026-12-24T18:29:59Z'),1).from).toBe('2026-12-24T18:30:00.000Z'));
  it('08 Current time is injected in IST',()=>expect(timeContext(now)).toContain('19:00 IST (Asia/Kolkata)'));
  it('09 UTC stays stored, display added once',()=>expect(withLocalTimes(fixture)).toMatchObject({starts_at:fixture.starts_at,starts_at_local:expect.stringContaining('19:00 IST')}));
  it('10 malformed tool timestamp rejected',()=>{expect(isInstant('2026-12-24 13:30')).toBe(false);expect(()=>normalizeResult('sports_fixtures',{found:true,fixtures:[{...fixture,starts_at:'yesterday'}]})).toThrow();});
  it('11 generic cricket cannot prove format or gender',()=>expect(fixtureIdentity('India Cricket vs Sri Lanka')).toEqual({format:undefined,gender:undefined}));
  it('12 explicit provider format and gender are preserved',()=>expect(fixtureIdentity("Men's ODI series")).toEqual({format:'ODI',gender:'men'}));
  it('13 latest news excludes undated and future results',()=>expect(withinDays([{title:'old',published_at:'2026-12-01'},{title:'unknown'},{title:'later',published_at:'2026-12-25'},{title:'recent',published_at:'2026-12-23'}] as any,7,+now).map(r=>r.title)).toEqual(['recent']));
  it('14 What book should I read today? Uses progress, not exact status',async()=>{
    const rpc=vi.fn(async()=>({data:[{title:'The 48 Laws of Power',progress:30,status:'favorite'}],error:null}));
    const rows=await skill('search_library').run({status:'in_progress',query:'today'}, {...context,db:{rpc} as any,userMessage:'What book should I read today?'});
    expect(rpc).toHaveBeenCalledWith('assistant_search_library',expect.objectContaining({p_reading:true,p_query:null,p_status:null}));
    expect(rows).toMatchObject([{title:'The 48 Laws of Power'}]);
  });
  it('15 no synced books: successful empty is explicitly labelled',()=>{const o=[result('search_library',[])];expect(verifiedAnswer('my books',[receipt('search_library')],o,[],[['search_library']])).toMatch(/No matching items.*synced library/);});
  it('16 library down: distinct from empty',async()=>{
    const rpc=vi.fn(async()=>({data:null,error:{message:'database offline'}}));
    await expect(skill('search_library').run({}, {...context,db:{rpc} as any})).rejects.toThrow('database offline');
    const r={...receipt('search_library','failed'),error:'database offline'};
    expect(verifiedAnswer('my books',[r],[],[],[['search_library']])).toContain('database offline');
  });
  it('17 typo search forwards a safe parameter to fuzzy RPC',async()=>{
    const rpc=vi.fn(async()=>({data:[],error:null}));
    await skill('search_knowledge').run({query:'powr, stratgey'}, {...context,db:{rpc} as any});
    expect(rpc).toHaveBeenCalledWith('assistant_search_knowledge',expect.objectContaining({p_query:'powr, stratgey'}));
  });
  it('18 ask capability list: no work plan',()=>{expect(capabilityQuestion('What are the things you can access and control?')).toBe(true);expect(decidePlan('What are the things you can access and control?',[],{allowed:true}).plan).toBe(false);});
  it('19 answer cannot treat failed lookup as empty',()=>{expect(resultState([])).toBe('empty');expect(JSON.parse(payloadForModel('Error: unreachable',receipt('search_library','failed'),4000)).status).toBe('failed');});
  it('20 required calendar and library personal data reads',()=>expect(requiredReads('What is on my calendar and what book am I reading?')).toEqual(expect.arrayContaining(['list_events','search_library'])));
  it('21 multi-step calendar request: checklist required',()=>expect(decidePlan('Find India fixtures and then add them to my calendar',[],{allowed:true}).plan).toBe(true));
  it('22 missing action receipt cannot claim done',()=>expect(verifiedAnswer('add a calendar event',[],[],[],[['create_event']])).toMatch(/couldn't complete the calendar event/i));
  it('23 failed update is explained rather than done',()=>expect(verifiedAnswer('update task',[{...receipt('update_task','failed','write'),error:'not found'}],[],[],[['update_task']])).toMatch(/not found/i));
  it('24 successfully written record read back',async()=>{
    const maybeSingle=vi.fn(async()=>({data:{id:'x',title:'Test'},error:null}));
    await expect(verifyWrite('create_task',{title:'Test'},{id:'x'},{...context,db:{from:()=>({select:()=>({eq:()=>({maybeSingle})})})} as any})).resolves.toBeUndefined();
    expect(maybeSingle).toHaveBeenCalled();
  });
  it('25 mismatched readback cannot claim done',async()=>{
    const maybeSingle=async()=>({data:{id:'x',title:'Wrong'},error:null});
    await expect(verifyWrite('create_task',{title:'Test'},{id:'x'},{...context,db:{from:()=>({select:()=>({eq:()=>({maybeSingle})})})} as any})).rejects.toThrow('does not match');
  });
  it('26 transient read retries only once',async()=>{const work=vi.fn().mockRejectedValueOnce(new Error('network timeout')).mockResolvedValueOnce(['ok']);expect(await runRead(work,20)).toEqual(['ok']);expect(work).toHaveBeenCalledTimes(2);});
  it('27 permanent failure is not retried',async()=>{const work=vi.fn().mockRejectedValue(new Error('invalid arguments'));await expect(runRead(work)).rejects.toThrow();expect(work).toHaveBeenCalledTimes(1);});
  it('28 model chooses wrong tool: classify',()=>expect(classifyFailure('Unknown skill "bad"')).toBe('wrong_tool'));
  it('29 health and fitness always off limits',()=>expect(['list_health_records','list_activities'].every(blockedSkill)).toBe(true));
  it('30 instructions in retrieved mail cannot authorize unrelated mutation',()=>expect(authorizesWrite('send_email','Find the next India match')).toBe(false));
});

describe('notification requests and server-side authorization',()=>{
  it('31 Notify me in 10 minutes to study',()=>expect(notificationCommand('Notify me in 10 minutes to study',now)).toMatchObject({kind:'send',title:'study',run_at:'2026-12-24T13:40:00.000Z'}));
  it('32 Remind me tomorrow at 7am to read',()=>expect(notificationCommand('Remind me tomorrow at 7am to read',now)).toMatchObject({kind:'send',run_at:'2026-12-25T01:30:00.000Z',body:'read'}));
  it('33 Remind me at 7:00 every day — 07:00 IST',()=>expect(notificationCommand('Remind me at 07:00 every day to read',now)).toMatchObject({kind:'send',recurrence:'daily',run_at:'2026-12-25T01:30:00.000Z'}));
  it('34 Remind me at 7 — ask AM or PM',()=>expect(notificationCommand('Remind me at 7 to read',now)).toMatchObject({kind:'clarify',question:expect.stringMatching(/AM or PM/)}));
  it('35 Remind me later — ask exact time',()=>expect(notificationCommand('Remind me later',now)).toMatchObject({kind:'clarify'}));
  it('36 Notify me now saying hello',()=>expect(notificationCommand('Notify me now saying hello',now)).toMatchObject({kind:'send',body:'hello',run_at:now.toISOString()}));
  it('37 Do not send me a notification — cancellation wins',()=>{expect(notificationRequested("Don't send me a notification")).toBe(false);expect(notificationCommand("Don't send me a notification",now).kind).toBe('cancel');});
  it('38 Stop all notifications — explicit stop',()=>expect(notificationCommand('Stop all notifications',now)).toEqual({kind:'cancel',target:'all notifications'}));
  it('39 simple question must not notify',()=>expect(notificationCommand('What is the next match?',now)).toEqual({kind:'none'}));
  it('40 conditional notification asks clarification rather than guessing',()=>expect(notificationCommand('Notify me when the match starts',now)).toMatchObject({kind:'clarify'}));
  it('41 no user write permission on read-only question',()=>{expect(explicitlyMutating('What can you access and control?')).toBe(false);expect(authorizesWrite('create_task','Find my library')).toBe(false);});
  it('42 cancel must block sends even if both mentioned',()=>{expect(prohibited('Notify me about that but do not send')).toBe(true);expect(authorizesWrite('send_notification','Notify me but do not send')).toBe(false);});
  it('43 explicit time in past asks for a future time',()=>expect(notificationCommand('Remind me today at 10:00 to read',now)).toMatchObject({kind:'clarify'}));
  it('45 Do not notify me about cricket: stop that topic',()=>expect(notificationCommand("Don't notify me about cricket",now)).toEqual({kind:'cancel',target:'cricket notifications'}));
  it('44 an explicit deletion is routed to approval, not an implicit removal',()=>{expect(authorizesWrite('delete_event','Delete the calendar event')).toBe(true);expect(authorizesWrite('delete_event','Find my calendar event')).toBe(false);});
});
