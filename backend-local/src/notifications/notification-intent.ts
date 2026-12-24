import { DateTime } from 'luxon';
import { ASSISTANT_ZONE } from '../reliability/time';
import { notificationRequested, prohibited } from '../reliability/intent';

export type NotificationCommand =
  | { kind:'send'; title:string; body:string; run_at:string; recurrence?:'daily' }
  | { kind:'cancel'; target:string }
  | { kind:'clarify'; question:string }
  | { kind:'none' };

/** Parse only unambiguous, literal requests; never guess a time or invent content. */
export function notificationCommand(request:string, now:Date):NotificationCommand {
  const text=request.trim();
  if (prohibited(text)) {
    let target=text.replace(/^(?:please\s+)?(?:don['’]?t|do not|never|stop|cancel|disable|turn off)\s*/i,'')
      .replace(/^(?:send(?:ing)?|notify(?:ing)?|remind(?:ing)?)\s*(?:me\s*)?/i,'').replace(/^(?:my|the|a)\s+/i,'').trim();
    const about=text.match(/\b(?:notify|send|alert)\b.*?\babout\s+(.+?)[.!?]?$/i);
    if(about)target=about[1]+' notifications';
    if(/^any (?:notifications|alerts|reminders)$/i.test(target))target=target.replace(/^any/i,'all');
    return {kind:'cancel',target:target||'this notification'};
  }
  if (!notificationRequested(text)) return {kind:'none'};
  if (/\b(?:when|whenever|if|unless|before|after)\b/i.test(text)) return {kind:'clarify',question:'What exact time should I send the notification?'};
  let local=DateTime.fromJSDate(now,{zone:ASSISTANT_ZONE}), due=local, recurrence:'daily'|undefined;
  let phrase='';
  const relative=text.match(/\bin\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?)\b/i);
  const iso=text.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})\b/i);
  const clock=text.match(/\b(?:(today|tomorrow|every day|daily)\s+)?at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b(?:\s+(today|tomorrow|every day|daily))?/i);
  if (iso) {due=DateTime.fromISO(iso[0],{setZone:true});phrase=iso[0];}
  else if (relative) {
    const n=Number(relative[1]);const unit=relative[2].toLowerCase();
    if(!n||n>10000)return {kind:'clarify',question:'What exact future date and time should I use?'};
    due=local.plus(unit.startsWith('d')?{days:n}:unit.startsWith('h')?{hours:n}:{minutes:n});phrase=relative[0];
  } else if(clock) {
    const day=(clock[1]||clock[5]||text.match(/\b(today|tomorrow|every day|daily)\b/i)?.[0]||'').toLowerCase();
    let h=Number(clock[2]);const m=Number(clock[3]||0);const mer=clock[4]?.toLowerCase();
    if (mer) { if(h<1||h>12)return {kind:'clarify',question:'What time should I use?'}; h=h%12+(mer==='pm'?12:0); }
    else if(!clock[3] && h<=12) return {kind:'clarify',question:'Do you mean AM or PM?'};
    if(h>23||m>59)return {kind:'clarify',question:'What valid time should I use?'};
    due=local.plus({days:day==='tomorrow'?1:0}).set({hour:h,minute:m,second:0,millisecond:0});
    if(day==='every day'||day==='daily'){recurrence='daily';if(due<=local)due=due.plus({days:1});}
    else if(due<=local&&!day)due=due.plus({days:1});
    phrase=clock[0];
  } else if (/\b(?:now|right now|immediately)\b/i.test(text)) {phrase=text.match(/\b(?:right now|now|immediately)\b/i)![0];}
  else if (/\b(?:at|later|morning|evening|tonight|tomorrow|today|every|next|on)\b/i.test(text)) return {kind:'clarify',question:'What exact date and time should I send it? (India time)'};
  else if (/\bremind me\b/i.test(text)) return {kind:'clarify',question:'When should I remind you?'};
  if(!due.isValid||due.toMillis()<local.toMillis())return {kind:'clarify',question:'That time has passed. What future time should I use?'};
  const body=text.replace(/^(?:please\s+)?(?:can you\s+)?(?:notify me|send me (?:a |the )?(?:notification|alert|reminder)|remind me|ping me|alert me|send (?:a |the )?notification)\s*/i,'')
    .replace(phrase,'').replace(/\b(?:today|tomorrow|every day|daily)\b/i,'').trim().replace(/^(?:to|that|about|saying)\s+/i,'').replace(/^[\s,:]+|[\s,?.!]+$/g,'').trim();
  if (!body && !/\b(?:test|now|immediately)\b/i.test(text)) return {kind:'clarify',question:'What should the notification say?'};
  if(body.length>500)return {kind:'clarify',question:'What shorter message (up to 500 characters) should I send?'};
  if(/\b(?:find|search|look up|check|latest|next match)\b/i.test(body))return {kind:'clarify',question:'What exact message should I send, or would you like me to verify the information first?'};
  return {kind:'send',title:body.slice(0,120)||'MyPro',body:body||'Your requested notification.',run_at:due.toUTC().toISO()!,recurrence};
}
