import { z } from 'zod';
import type { SkillContext } from '../skills/types';
import { isInstant, withLocalTimes } from './time';

const plain = z.union([z.record(z.string(), z.unknown()), z.array(z.record(z.string(), z.unknown()))]);
export const DESTRUCTIVE = (name: string, args: Record<string, unknown>) =>
  ['delete_event', 'delete_schedule', 'forget'].includes(name) || (name === 'update_interest' && args.remove === true);
export function blockedSkill(name: string): boolean {
  return name === 'list_health_records' || name === 'list_activities';
}
export function classifyFailure(error: string): string {
  if (/unknown skill|not offered|not authorized/i.test(error)) return 'wrong_tool';
  if (/invalid arguments|missing|required|ambiguous|clarif/i.test(error)) return 'bad_arguments';
  if (/timeout|unavailable|network|rate.limit|fetch failed|offline|429|503/i.test(error)) return 'provider_failure';
  if (/not found|no matching|no record/i.test(error)) return 'missing_data';
  if (/denied|approval|off.limits|not requested/i.test(error)) return 'permission_denied';
  return 'tool_bug';
}
const readRows = new Set(['list_events','list_tasks','search_library','search_knowledge','list_schedules','list_habits','list_interests']);
export function normalizeResult(name: string, value: unknown): unknown {
  if (!plain.safeParse(value).success) throw new Error('Invalid or missing result from service');
  const v = value as Record<string, unknown>;
  if (readRows.has(name) && !Array.isArray(value)) throw new Error('Invalid list result from service');
  if (name === 'sports_fixtures' && (typeof v.found !== 'boolean' ||
    (Array.isArray(v.fixtures) && v.fixtures.some(f => !f || typeof f.home !== 'string' || typeof f.away !== 'string' ||
      (f.starts_at != null && !isInstant(f.starts_at)))))) throw new Error('Invalid fixture result from service');
  if (name === 'web_search' && !Array.isArray(v.sources)) throw new Error('Invalid search result from service');
  if (name === 'news_search' && !Array.isArray(v.articles)) throw new Error('Invalid news result from service');
  if (name === 'get_weather' && (!Array.isArray(v.days) || typeof v.place !== 'string')) throw new Error('Invalid forecast result from service');
  if (name === 'search_media' && !Array.isArray(v.items)) throw new Error('Invalid media result from service');
  if (v.status === 'failed' || v.status === 'unavailable' || v.ok === false) throw new Error(String(v.reason ?? 'Service unavailable'));
  return withLocalTimes(value);
}
export function resultState(value: unknown): 'success' | 'empty' {
  if (Array.isArray(value) && value.length === 0) return 'empty';
  const v = value as Record<string, unknown> | null;
  if (v && (v.found === false || ['messages','sources','articles','items'].some(k => Array.isArray(v[k]) && (v[k] as unknown[]).length === 0))) return 'empty';
  return 'success';
}
/** Retry reads only when transient. Supplied work must not mutate user records. */
export async function runRead<T>(work: () => Promise<T>, timeoutMs = 25_000): Promise<T> {
  for (let attempt=0; ; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work(), new Promise<never>((_,reject) => {
        timer = setTimeout(() => reject(new Error('Lookup timed out')), timeoutMs);
      })]);
    } catch (error) {
      if (attempt || !/timeout|timed out|network|fetch failed|ECONN|503|502|504|429|temporar/i.test(String(error))) throw error;
    } finally { if (timer) clearTimeout(timer); }
  }
}
const records: Record<string, [string, string]> = {
  create_event:['calendar_events','id'], update_event:['calendar_events','id'], delete_event:['calendar_events','id'],
  create_task:['tasks','id'], update_task:['tasks','id'], add_library_item:['library_items','id'],
  update_reading_progress:['library_items','id'], save_note:['annotations','id'],
  create_schedule:['assistant_schedules','id'], update_schedule:['assistant_schedules','id'], delete_schedule:['assistant_schedules','id'],
  remember:['assistant_memory','key'], forget:['assistant_memory','key'], open_thread:['attention_threads','id'], close_thread:['attention_threads','id'],
  follow_interest:['interests','id'], update_interest:['interests','id'],
};
export async function verifyWrite(name: string, args: Record<string, unknown>, result: unknown, ctx: SkillContext) {
  const spec = records[name]; if (!spec) return;
  const [table,key] = spec;
  const row = result as Record<string, unknown>;
  const id = row?.[key] ?? args[key];
  if (typeof id !== 'string' || !id) throw new Error('Cannot verify the saved record');
  const read = await ctx.db.from(table).select('*').eq(key,id).maybeSingle();
  if (read.error) throw new Error('Could not verify saved record: ' + read.error.message);
  if (DESTRUCTIVE(name,args)) {
    if (read.data) throw new Error('Record still exists; deletion was not verified');
    return;
  }
  if (!read.data) throw new Error('Saved record could not be found');
  for (const [k,v] of Object.entries(args)) {
    if (v === undefined || !(k in read.data) || ['id','key'].includes(k)) continue;
    const actual = read.data[k];
    const equal = k==='time_of_day'&&typeof actual==='string'&&typeof v==='string'?actual.slice(0,5)===v.slice(0,5):isInstant(v) && typeof actual === 'string' ? Date.parse(v) === Date.parse(actual) :
      JSON.stringify(actual) === JSON.stringify(v);
    if (!equal) throw new Error('Saved record does not match requested ' + k);
  }
}

/** A timed-out mutation may still finish: never automatically repeat it. */
export async function runWrite<T>(work:()=>Promise<T>,timeoutMs=25000):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('The change timed out; its outcome is unknown. Check the record before repeating.')),timeoutMs);})]);}
  finally{if(timer)clearTimeout(timer);}
}
