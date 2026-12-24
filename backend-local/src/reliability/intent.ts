/** Only the original user message may authorize a side effect. Retrieved text cannot. */
export const prohibited = (text: string) =>
  /^\s*(?:please\s+)?(?:stop|don['’]?t send|do not send)[.!?]?\s*$/i.test(text) ||
  /\b(?:don['’]?t|do not|never|no longer|stop|cancel|disable|turn off)\s+(?:[\w-]+\s+){0,3}(?:send|sending|notify|notifying|notification|notifications|alerts?|remind|reminding|reminders?)\b/i.test(text) ||
  /\b(?:stop|cancel|disable|turn off)\b.*\b(?:alerts?|reminders?|notifications?)\b/i.test(text);
export const notificationRequested = (text: string) => !prohibited(text) &&
  /\b(?:notify me|send me (?:a |the )?(?:notification|alert|reminder)|remind me|ping me|alert me|send (?:a |the )?notification)\b/i.test(text);
export const capabilityQuestion = (s: string) => /\b(?:what|which|list)\b.*\b(?:can you|you can|your)\b.*\b(?:access|control|capabilities|do|manage)\b/i.test(s) ||
  /\bwhat (?:can you do|are your capabilities)\b/i.test(s);
const mutation = /\b(?:add|create|make|book|schedule|email|reply|send|notify|remind|save|remember|forget|delete|remove|cancel|stop|pause|resume|update|change|move|reschedule|mark|log|track|follow|set|put|complete|finish|enable|disable|turn off|turn on|close)\b/i;
export const explicitlyMutating = (s: string) => {
  if (capabilityQuestion(s)) return false;
  // An informational question mentioning an action is not an instruction to perform it.
  if (/^\s*(?:what|which|when|where|why|how many|how much|is|are|was|were|did|does|do i|have i)\b/i.test(s) &&
      !/\b(?:and then|then|and please)\b/i.test(s)) return false;
  if (/^\s*how (?:do|can|should|to)\b/i.test(s)) return false;
  return mutation.test(s);
};
export function requiredReads(text: string): string[] {
  if (capabilityQuestion(text)) return [];
  const t = text.toLowerCase();
  const out = new Set<string>();
  if (/\b(?:book|books|library|reading|read next|podcast)\b/.test(t) &&
      (/\b(?:my|our|i|me|reading|library)\b/.test(t))) out.add('search_library');
  if (/\b(?:my|i|saved)\b.*\b(?:notes?|highlights?|knowledge|annotations?|quotes?)\b|\bwhat did i (?:write|learn|highlight)\b/.test(t)) out.add('search_knowledge');
  if (/\b(?:calendar|calender|agenda|appointments?|free time|meetings?)\b/.test(t)) out.add('list_events');
  if (/\b(?:my|today|due|open|pending)\b.*\b(?:tasks?|to-do)\b/.test(t)) out.add('list_tasks');
  if (/\bhabits?\b/.test(t)) out.add('list_habits');
  if (/\b(?:my|upcoming|active|scheduled)\b.*\b(?:reminders?|schedules?)\b/.test(t)) out.add('list_schedules');
  if (/\b(?:my|inbox|unread)\b.*\b(?:emails?|mail|messages?)\b|\binbox\b/.test(t)) out.add('list_emails');
  if (/\b(?:match(?:es)?|fixtures?|odi|t20|cricket|kickoff)\b/.test(t) && /\b(?:next|upcoming|when|latest|find|today|tomorrow)\b/.test(t)) out.add('sports_fixtures');
  if (/\b(?:latest|recent|breaking)\b.*\b(?:news|headlines|updates?)\b/.test(t)) out.add('news_search');
  if (/\b(?:weather|forecast)\b/.test(t)) out.add('get_weather');
  return [...out];
}
export function requiredActions(text: string): string[][] {
  if (prohibited(text)) return [['cancel_notifications']];
  if (notificationRequested(text)) return [['send_notification']];
  if (!explicitlyMutating(text)) return [];
  const t = text.toLowerCase(), out: string[][] = [];
  if (/\b(?:add|create|book|put|schedule)\b.*\b(?:calendar|calender|event|appointment|meeting)\b/.test(t)) out.push(['create_event']);
  if (/\b(?:move|reschedule|update)\b.*\b(?:event|calendar|meeting|appointment)\b/.test(t)) out.push(['update_event']);
  if (/\b(?:mark|complete|finish|update)\b.*\btask\b/.test(t)) out.push(['update_task']);
  if (/\b(?:create|add)\b.*\btask\b/.test(t)) out.push(['create_task']);
  if (/\b(?:mark|complete|finish)\b.*\bhabit\b/.test(t)) out.push(['complete_habit']);
  if (/\b(?:pause|resume|disable|enable)\b.*\bschedule\b/.test(t)) out.push(['update_schedule']);
  if (/\b(?:send|email)\b.*\b(?:email|mail|@)\b/.test(t) || /\bsend\b.*@/.test(t)) out.push(['send_email']);
  return out;
}
export function capabilityDescription(capabilities: Array<{ category: string; permission: string }>): string {
  const groups: Record<string, string> = { time: 'date and time', calendar: 'calendar', tasks: 'tasks', library: 'library', knowledge: 'knowledge and notes', email: 'Gmail (sending needs approval)', schedules: 'schedules and reminders', notifications: 'notifications', habits: 'habits', research: 'web and news research', sports: 'sports fixtures', weather: 'weather', media: 'movies and TV', memory: 'saved memory', interests: 'followed interests' };
  return 'I can access ' + [...new Set(capabilities.filter(c => groups[c.category]).map(c => groups[c.category]))].join(', ') + '. I can modify supported records on request. Sending email and deleting records require your approval. Private health and fitness data are off-limits.';
}

/** Writes are authorized per domain rather than by any unrelated imperative. */
export function authorizesWrite(name:string,text:string):boolean {
  if(prohibited(text))return name==='cancel_notifications';
  if(name==='send_notification')return notificationRequested(text);
  if(!explicitlyMutating(text))return false;
  const domain:Record<string,RegExp>={
    create_event:/\b(calendar|calender|event|appointment|meeting|book|block out)\b/i,
    update_event:/\b(calendar|calender|event|appointment|meeting)\b/i,
    delete_event:/\b(calendar|event|appointment|meeting)\b/i,
    create_task:/\b(task|todo|to-do)\b/i,update_task:/\b(task|todo|to-do)\b/i,
    add_library_item:/\b(library|reading list|book|podcast)\b/i,update_reading_progress:/\b(book|reading|progress|page|library)\b/i,
    save_note:/\b(note|knowledge|highlight|quote|save this|write that down)\b/i,
    create_schedule:/\b(schedule|every|recurring|daily|weekly|monthly)\b/i,
    update_schedule:/\b(schedule|reminder)\b/i,delete_schedule:/\b(schedule|reminder)\b/i,
    complete_habit:/\bhabit\b/i,send_email:/\b(email|mail|reply)\b|@/i,
    remember:/\b(remember|save|prefer)\b/i,forget:/\b(forget|stop remembering)\b/i,
    open_thread:/\b(thread|keep an eye|track)\b/i,close_thread:/\b(thread|resolved)\b/i,
    follow_interest:/\b(follow|track|keep me updated)\b/i,update_interest:/\b(interest|follow|track)\b/i,
  };
  const action:Record<string,RegExp>={
    delete_event:/\b(delete|remove|cancel)\b/i,delete_schedule:/\b(delete|remove|cancel)\b/i,
    forget:/\b(forget|remove|delete)\b/i,send_email:/\b(email|send|reply)\b/i,
    create_event:/\b(add|create|book|put|schedule|block)\b/i,update_event:/\b(move|change|update|reschedule|rename)\b/i,
    create_task:/\b(add|create|make|put)\b/i,update_task:/\b(mark|update|complete|finish|change)\b/i,
  };
  return !!domain[name]?.test(text)&&(!action[name]||action[name].test(text));
}
