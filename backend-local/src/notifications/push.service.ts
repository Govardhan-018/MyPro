import { randomUUID, createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import webpush, { type PushSubscription, type SendResult, WebPushError } from 'web-push';
import { SupabaseService } from '../common/supabase.service';
import { addDays, localDate, localTime, normalizeTime, summarizeHabit } from '../habits/habit-engine';
import { signHabitAction, signReceipt, signLedgerSnooze } from './habit-action';
import { env } from '../config/env';
import { ledgerPresentation } from './presentation';

/** What the user actually sees, on whatever surface reaches them. */
export function pushPreview(value: string, maxBytes = 1200): string {
  if (Buffer.byteLength(value,'utf8') <= maxBytes) return value;
  let result = '', bytes = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char,'utf8');
    if (bytes + size > maxBytes - 3) break;
    result += char; bytes += size;
  }
  return result + '…';
}
export interface NotifyPayload {
  title: string;
  body?: string;
  /** In-app route the notification opens, e.g. '/assistant'. */
  deeplink?: string;
  /** brief | nudge | reminder | email_alert | schedule */
  kind?: string;
  scheduleId?: string;
  /**
   * For a "Remind me" the phone may already hold locally: the instant it was
   * due and when its schedule was last edited. An Android device that armed
   * its clock after that edit (and before the moment) already shows it, so it
   * is not pushed a second copy. Absent → push everywhere.
   */
  localCopy?: { dueAt: Date; scheduleUpdatedAt: Date };
  /**
   * Extra string fields carried to the phone with the push, for its buttons
   * (a habit nudge's "Done" needs the habit and the day). Not stored on the
   * notifications row, and never overrides `id`, `deeplink` or `kind`.
   */
  data?: Record<string, string>;
}

export interface NotificationJob { id:string; user_id:string; occurrence_key:string; payload:NotifyPayload & {fanOut?:boolean}; category:string; automatic:boolean; status:string; reason?:string; due_at:string; attempts:number; notification_id?:string|null; ledger_iou_id?:string|null; ledger_due_on?:string|null; ledger_action?:string|null }
interface DeviceRow {
  id: string;
  channel_type: 'web_push' | 'fcm' | 'telegram';
  token: string;
  platform?: string | null;
  armed_at?: string | null;
  armed_occurrences?: string[];
}

/** How far ahead the phone arms (`ARM_WINDOW_HOURS` in android/src/lib/notifications.ts). */
const PHONE_ARM_WINDOW_MS = 168 * 3600_000;

/**
 * Whether an Android device already holds this reminder as a local
 * notification. Pure, so the dedupe rule is unit-tested.
 */
export function deviceHoldsLocalCopy(
  armedAt: string | null | undefined,
  local: { dueAt: Date; scheduleUpdatedAt: Date },
): boolean {
  if (!armedAt) return false;
  const armed = new Date(armedAt).getTime();
  if (!Number.isFinite(armed)) return false;
  const due = local.dueAt.getTime();
  return (
    armed >= local.scheduleUpdatedAt.getTime() && // armed after the last edit
    armed < due && // ...before it fired
    due - armed <= PHONE_ARM_WINDOW_MS // ...and it was inside the armed window
  );
}

/** Expo's push gateway — no key, no project credentials, no cost. */
const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[.+\]$/;
const PUSH_TIMEOUT_MS = 10_000;

/**
 * The Android channel a push should land on, mirroring the local clock's
 * channels (`android/src/lib/notifications.ts`) so the user tunes one set of
 * categories whether a notification was armed locally or pushed. A brief is its
 * own channel; everything else is a reminder.
 */
function channelForKind(kind?: string): 'reminders' | 'briefs' {
  return kind && kind.startsWith('brief') ? 'briefs' : 'reminders';
}

/**
 * The buttons (`categoryId`, registered on the phone in
 * android/src/lib/notifications.ts) and header label (`subtitle`) a push gets,
 * by kind — the same as the phone gives its own armed copy (Phase 30.2).
 * Mirrors shared `pushPresentation` (this package cannot import
 * `@mypro/shared`); `test/push-presentation.test.ts` pins the table. Only kinds
 * whose buttons work are listed: everything else arrives with none, as before.
 */
export function pushPresentation(kind?: string | null): { categoryId?: string; subtitle?: string } {
  if (kind === 'ledger_nudge') return { categoryId: 'ledger', subtitle: 'Ledger' };
  if (kind === 'habit_nudge') return { categoryId: 'habit', subtitle: 'Habit' };
  if (kind === 'reminder') return { categoryId: 'event', subtitle: 'Reminder' };
  return {};
}

/**
 * One way out of the system, used by everything that has something to say.
 *
 * It writes the `notifications` row first — that row is the durable record and
 * the thing Supabase Realtime carries to any open app — and only then tries to
 * reach closed apps through whatever `device_tokens` holds. A push that fails
 * never fails the caller: the notification still exists and still arrives the
 * moment the app is opened.
 *
 * This is Phase 6.4 / 11.5: the `TODO(channels)` that used to sit in render's
 * scheduler, moved to the laptop along with the drain loop that calls it.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private vapidReady: boolean | null = null;
  /** Raw-FCM tokens need a service account we deliberately do not have. */
  private warnedAboutRawFcm = false;

  constructor(private readonly supabase: SupabaseService) {}

  /**
   * Record a notification and fan it out.
   * Returns the new row's id, or null if even the insert failed.
   */
  async send(userId:string,payload:NotifyPayload, options:{fanOut?:boolean; automatic?:boolean; key?:string; category?:string}={}):Promise<string|null> {
    // All callers go through the durable queue. A chat-only message still
    // obeys the automatic policy; it is recorded but never claimed as push.
    const automatic=options.automatic ?? /^(pulse:|habit_nudge|brief|schedule)/.test(payload.kind??'');
    const key=options.key ?? (automatic ? createHash('sha256').update(JSON.stringify([payload.kind,payload.title,payload.body,new Date().toISOString().slice(0,10)])).digest('hex') : randomUUID());
    try {
      const job=await this.enqueue(userId,payload,new Date(),{...options,automatic,key});
      const result=await this.dispatch(job.id);
      return result?.status==='sent' ? result.notification_id??null : null;
    } catch(err) {
      this.logger.warn('Notification failed: '+String(err)); return null;
    }
  }

  async enqueue(userId:string,payload:NotifyPayload,due:Date,options:{fanOut?:boolean;automatic?:boolean;key:string;category?:string}):Promise<NotificationJob> {
    const db=this.supabase.admin;
    const {error}=await db.from('notification_jobs').upsert({
      user_id:userId,occurrence_key:options.key,payload:{...payload,fanOut:options.fanOut!==false},automatic:options.automatic??false,
      category:options.category??(payload.kind==='schedule_result'?'schedule':payload.kind)??'reminder',due_at:due.toISOString(),next_attempt_at:due.toISOString(),
    },{onConflict:'user_id,occurrence_key',ignoreDuplicates:true});
    if(error)throw new Error('Could not schedule notification: '+error.message);
    const read=await db.from('notification_jobs').select('*').eq('user_id',userId).eq('occurrence_key',options.key).single();
    if(read.error||!read.data)throw new Error('Could not verify notification job');
    return read.data as NotificationJob;
  }

  async queueSchedule(s:{id:string;next_run_at:string|null;user_id:string;revision:string},next:Date|null,payload:NotifyPayload):Promise<NotificationJob|null>{
    const r=await this.supabase.admin.rpc('queue_schedule_notification_v2',{p_id:s.id,p_revision:s.revision,p_due:s.next_run_at,p_next:next?.toISOString()??null,p_payload:payload});
    if(r.error)throw new Error(r.error.message);
    return (r.data?.[0] as NotificationJob|undefined)??null;
  }

  async drain():Promise<void>{
    const db=this.supabase.admin;
    // A process terminated during a send leaves an ambiguous outcome: do
    // not blindly retry. Record it for inspection instead.
    const recovery=await db.from('notification_jobs').update({status:'uncertain',reason:'Worker stopped while sending; delivery not confirmed',updated_at:new Date().toISOString()})
      .eq('status','sending').lt('updated_at',new Date(Date.now()-5*60_000).toISOString());
    if(recovery.error)throw new Error('Notification queue recovery failed: '+recovery.error.message);
    const r=await db.from('notification_jobs').select('id').eq('status','scheduled').lte('next_attempt_at',new Date().toISOString()).order('next_attempt_at').limit(30);
    if(r.error)throw new Error(r.error.message);
    for(const row of r.data??[])await this.dispatch(row.id).catch(e=>this.logger.warn(String(e)));
  }

  async dispatch(id:string):Promise<NotificationJob|null>{
    const db=this.supabase.admin;
    const read=async()=>{const r=await db.from('notification_jobs').select('*').eq('id',id).single();if(r.error)throw new Error(r.error.message);return r.data as NotificationJob;};
    const claimed=await db.rpc('claim_notification_job',{p_id:id});
    if(claimed.error)throw new Error(claimed.error.message);
    const j=claimed.data?.[0] as NotificationJob|undefined;
    if(!j)return read();
    const p=j.payload;
    const finish=async(status:string,reason:string,extra:Record<string,unknown>={})=>{
      const r=await db.from('notification_jobs').update({status,reason,updated_at:new Date().toISOString(),...extra}).eq('id',id).eq('status','sending').select('id');
      if(r.error)throw new Error(r.error.message);
      return read();
    };
    try {
      let display: {title:string;body:string;data:Record<string,string>}|undefined;
      let showNativeAmount=false;
      // A claimed calendar job may have been superseded or deleted.
      const calendarCurrent = async () => {
        if (p.kind !== 'calendar_reminder') return true;
        const current = await db.from('calendar_events').select('reminder_revision').eq('user_id',j.user_id).eq('id',p.data?.calendar_event_id ?? '').maybeSingle();
        if (current.error) throw new Error(current.error.message);
        return current.data?.reminder_revision === p.data?.calendar_revision;
      };
      if (p.kind === 'calendar_reminder') {
        try {
          if (!await calendarCurrent()) return finish('suppressed','Calendar reminder changed or deleted');
        } catch {
          return j.attempts < 3 ? finish('scheduled','Could not verify calendar reminder',{next_attempt_at:new Date(Date.now()+60_000).toISOString()}) : finish('failed','Could not verify calendar reminder');
        }
      }
      // For habit nudges, a completion after enqueue makes them obsolete.
      if(p.kind==='habit_nudge'&&p.data?.habit_id&&p.data.date){
        const [h,l,profile]=await Promise.all([
          db.from('habits').select('*,habit_days(day_of_week)').eq('user_id',j.user_id).eq('id',p.data.habit_id).maybeSingle(),
          db.from('habit_logs').select('completed_date').eq('habit_id',p.data.habit_id).eq('user_id',j.user_id).order('completed_date',{ascending:false}).limit(1000),
          db.from('profiles').select('timezone').eq('user_id',j.user_id).maybeSingle()]);
        if(h.error||l.error||profile.error)return j.attempts<3?finish('scheduled','Could not recheck habit; retrying',{next_attempt_at:new Date(Date.now()+60_000).toISOString()}):finish('failed','Could not recheck habit');
        const zone=profile.data?.timezone||'Asia/Kolkata', now=new Date(), day=localDate(now,zone);
        const time=normalizeTime(h.data?.reminder_time??null);
        if(Date.now()-Date.parse(j.due_at)>3600_000)return finish('suppressed','Habit reminder expired');
        if(!h.data||h.data.archived||!h.data.reminder_enabled||!time||day!==p.data.date||(p.data.reminder_time&&p.data.reminder_time!==time)||localTime(now,zone)<time)
          return finish('suppressed','Habit reminder is no longer due');
        const summary=summarizeHabit({...h.data,custom_days:(h.data.habit_days??[]).map((d:{day_of_week:number})=>d.day_of_week)},(l.data??[]).map(r=>r.completed_date),day);
        if(summary.doneToday||!summary.dueToday)return finish('suppressed','Habit no longer needs a reminder');
        display={title:h.data.title||p.title,body:summary.week?summary.week.done+' of '+summary.week.target+' sessions this week':summary.current>0?summary.current+'-'+summary.unit+' streak · Due today':'Due today',data:summary.week?{progress_done:String(summary.week.done),progress_max:String(summary.week.target)}:{}};

      }
      if(j.ledger_iou_id){
        const [e,links]=await Promise.all([
          db.from('ledger_entries').select('kind,person,status,due_on,amount_paise').eq('user_id',j.user_id).eq('id',j.ledger_iou_id).maybeSingle(),
          db.from('ledger_entries').select('amount_paise').eq('user_id',j.user_id).eq('iou_id',j.ledger_iou_id).eq('status','confirmed')]);
        if(e.error||links.error)return finish('failed','Could not recheck ledger IOU');
        const paid=(links.data??[]).reduce((n,p)=>n+BigInt(p.amount_paise),0n);
        if(!e.data||j.ledger_action||e.data.status!=='confirmed'||e.data.due_on!==j.ledger_due_on||(p.kind==='ledger_nudge'&&p.body!==Array.from(String(e.data.person)).slice(0,80).join('')+(e.data.kind==='receivable'?' · I’ll get':' · I’ll give'))||paid>=BigInt(e.data.amount_paise))return finish('suppressed','Ledger IOU no longer needs a reminder');
        // Keep p (and the durable notification row) unchanged: ledger actions validate that original body.
        // The current outstanding amount is derived only after the existing stale/settled checks.
        try {
          const today=localDate(new Date(),'Asia/Kolkata');
          const v=ledgerPresentation({person:String(e.data.person),kind:e.data.kind,remaining:BigInt(e.data.amount_paise)-paid,dueOn:e.data.due_on,today,tomorrow:addDays(today,1)});
          display={title:v.title,body:v.body,data:{rich_title:v.richTitle,ledger_amount:v.amount,ledger_person:v.person,ledger_due:v.due,ledger_direction:v.incoming?'in':'out'}};
          // Privacy choice affects presentation only. Failure to read it defaults to redaction.
          const preferences=await db.from('notification_preferences').select('categories').eq('user_id',j.user_id).maybeSingle();
          showNativeAmount=!preferences.error&&preferences.data?.categories?.['privacy:hide_ledger_amount']!==true;

        } catch { /* Presentation failure must never stop a valid delivery. */ }

      }
      // Dynamic AI facts are checked by their producer; do not retry them
      // later without re-running the research.
      if(j.automatic && Date.now()-Date.parse(j.due_at)>2*60_000)return finish('suppressed','Automatic information is no longer fresh');
      let notificationId=j.notification_id;
      if(!notificationId){
        // Job id is the notification id, making insertion idempotent.
        const r=await db.from('notifications').upsert({id:j.id,user_id:j.user_id,title:p.title,body:p.body??null,
          deeplink:p.deeplink??null,kind:p.kind??null,schedule_id:p.scheduleId??null},{onConflict:'id',ignoreDuplicates:true}).select('id');
        if(r.error)return finish('failed','Could not record notification: '+r.error.message);
        notificationId=j.id;
        const link=await db.from('notification_jobs').update({notification_id:notificationId}).eq('id',id);
        if(link.error)return finish('failed','Could not link notification record');
      }
      if(p.fanOut===false)return finish('sent','Recorded in app only');
      const actionSecret=process.env.NOTIFICATION_ACTION_SECRET, base=process.env.NOTIFICATION_PUBLIC_URL;
      const outbound:NotifyPayload={...p,title:display?.title??p.title,body:display?.body??p.body,data:{...p.data}};
      if(display&&p.kind==='habit_nudge')outbound.data={...outbound.data,...display.data};
      if(p.kind==='habit_nudge' && actionSecret && actionSecret.length>=32 && base?.startsWith("https://")){
        outbound.data={...outbound.data,action_token:signHabitAction(j.id,Date.parse(j.due_at)+2*3600_000,actionSecret),action_url:base.replace(/\/$/,'').replace(/\/api\/v1$/,'')+'/api/v1/internal/habit-action'};
      }
      if(p.kind==='ledger_nudge'&&process.env.NOTIFICATION_LEDGER_SNOOZE_ENABLED==='true'&&actionSecret&&actionSecret.length>=32&&base?.startsWith('https://')){
        // Enable only after migration 0046 is verified. Old builds keep their in-app actions.
        outbound.data={...outbound.data,ledger_snooze_token:signLedgerSnooze(j.id,Date.parse(j.due_at)+24*3600_000,actionSecret),ledger_snooze_url:base.replace(/\/$/,'').replace(/\/api\/v1$/,'')+'/api/v1/internal/habit-action/ledger-snooze'};
      }
      const devices=await this.devicesFor(j.user_id);
      // Recheck immediately before fan-out as well, since recording the
      // notification/device lookup may have overlapped with a calendar edit.
      if (p.kind === 'calendar_reminder' && !await calendarCurrent()) return finish('suppressed','Calendar reminder changed or deleted');
      if(!devices.length){
        if(!j.automatic&&j.attempts<3)return finish('scheduled','No enabled registered device; retrying',{next_attempt_at:new Date(Date.now()+120_000).toISOString()});
        return finish('failed','No enabled registered device; recorded in app only');
      }
      const results=await Promise.all(devices.map(async d=>{
        const current=await db.from('notification_deliveries').select('status').eq('job_id',id).eq('device_id',d.id).maybeSingle();
        if(current.error)throw new Error(current.error.message);
        if(current.data&&current.data.status!=='failed')return current.data.status as string;
        const local=p.kind!=='habit_nudge'&&d.channel_type==='fcm'&&(d.armed_occurrences?.includes(j.occurrence_key) || (p.localCopy && p.scheduleId && d.armed_occurrences?.includes(p.scheduleId+':'+new Date(p.localCopy.dueAt).toISOString())))&&(!p.localCopy||Date.parse(d.armed_at??'')>=Date.parse(String(p.localCopy.scheduleUpdatedAt)));
        const claim=await db.from('notification_deliveries').upsert({job_id:id,device_id:d.id,status:local?'local':'sending',reason:local?'Exact occurrence armed on phone':null}).select('status').single();
        if(claim.error)throw new Error(claim.error.message);
        if(local)return 'local';
        let status='failed',reason='Gateway rejected the notification';
        try {
          const devicePayload={...outbound,data:{...outbound.data}};
          // Only the new native build can render the amount with a public lock-screen version.
          if(p.kind==='ledger_nudge'&&display){
            devicePayload.data={...devicePayload.data,ledger_direction:display.data.ledger_direction};
            if(showNativeAmount&&d.channel_type==='fcm'&&d.platform?.startsWith('android-rich/'))devicePayload.data={...devicePayload.data,...display.data};
          }
          if(actionSecret&&actionSecret.length>=32&&base?.startsWith('https://')){
            devicePayload.data.receipt_token=signReceipt(id,d.id,Date.now()+25*3600_000,actionSecret);
            devicePayload.data.receipt_url=base.replace(/\/$/,'').replace(/\/api\/v1$/,'')+'/api/v1/internal/habit-action/receipt';
          }
          const ok=d.channel_type==='web_push'?await this.sendWebPush(d,notificationId!,devicePayload):await this.sendExpoPush(d,notificationId!,devicePayload);
          if(ok){status='sent';reason='Gateway accepted (phone receipt not confirmed)';}
        }catch(e){status='uncertain';reason=String(e).slice(0,300);}
        const saved=await db.from('notification_deliveries').update({status,reason,updated_at:new Date().toISOString()}).eq('job_id',id).eq('device_id',d.id);
        if(saved.error)throw new Error(saved.error.message);
        return status;
      }));
      if(results.includes('sent')||results.includes('local')){
        await db.from('notifications').update({delivered_at:new Date().toISOString()}).eq('id',notificationId);
        // Accepted devices are not retried. Retry only explicit failures.
        if(results.includes('failed')&&!j.automatic&&j.attempts<3)return finish('scheduled','Some devices rejected delivery; retrying only those devices',{next_attempt_at:new Date(Date.now()+120_000).toISOString()});
        return finish('sent',results.includes('failed')||results.includes('uncertain')?'Some devices accepted; other device outcomes failed or uncertain':'Gateway accepted or exact local occurrence armed');
      }
      if(results.includes('uncertain')||results.includes('sending'))return finish('uncertain','Delivery could not be confirmed; no blind retry');
      if(!j.automatic&&j.attempts<3)return finish('scheduled','Gateway rejected delivery; retrying',{next_attempt_at:new Date(Date.now()+120_000).toISOString()});
      return finish('failed','All enabled devices rejected delivery');
    }catch(e){return finish('uncertain','Delivery interrupted: '+String(e).slice(0,300));}
  }

  async cancel(userId:string,target:string):Promise<{status:string;reason:string}>{
    const t=target.trim().toLowerCase();
    const allAi=/^all (?:ai|automatic|proactive) (?:notifications|alerts|reminders)$/.test(t);
    const all=/^(?:all(?: my)? (?:notifications|alerts|reminders)|everything|all)$/.test(t);
    const categories:Record<string,string>={'email alerts':'pulse:email','task alerts':'pulse:task','habit reminders':'habit_nudge','news alerts':'pulse:discovery','interest alerts':'pulse:interest','morning brief':'pulse:morning','weekly brief':'pulse:weekly'};
    const category=categories[t]??null;
    const db=this.supabase.admin;
    const [jobs,schedules]=await Promise.all([
      db.from('notification_jobs').select('id,payload,status').eq('user_id',userId).in('status',['scheduled','sending']),
      db.from('assistant_schedules').select('id,name,action_payload').eq('user_id',userId).eq('enabled',true).in('action_type',['notify','report','chat_message'])]);
    if(jobs.error||schedules.error)throw new Error('Could not read pending reminders');
    const q=t.replace(/\b(?:notifications?|alerts?|reminders?)\b/g,'').trim();
    const generic=!q||/^(?:it|this|that|me|a)$/.test(q);
    const match=(v:string)=>generic||v.toLowerCase().includes(q);
    const ss=(schedules.data??[]).filter(s=>match(s.name+' '+JSON.stringify(s.action_payload)));
    const js=(jobs.data??[]).filter(j=>match(JSON.stringify(j.payload)));
    if(generic&&!ss.length&&!js.length)return {status:'cancelled',reason:'Nothing was sent; no pending notification was found.'};
    const specificTopic=!all&&!allAi&&!category&&!generic&&/\b(?:alerts?|notifications?)\b/.test(t)&&ss.length===0&&js.length===0;
    if(specificTopic){
      const r=await db.rpc('stop_notification_topic',{p_user:userId,p_topic:q});
      if(r.error)throw new Error(r.error.message);
      return {status:'cancelled',reason:'Stopped future automatic notifications about '+q+'.'};
    }
    if(!all&&!allAi&&!category&&(ss.length+js.filter(j=>!ss.some(s=>s.id===j.payload.scheduleId)).length!==1))return {status:'failed',reason:ss.length+js.length?'Which reminder should I cancel? Please give its title.':'No matching pending reminder. Which notification should I stop?'};
    const r=await db.rpc('stop_notification_jobs',{p_user:userId,p_ids:all||allAi||category?[]:js.map(j=>j.id),p_schedule_ids:all||allAi||category?[]:ss.map(s=>s.id),p_category:category,p_all:all,p_automatic_only:allAi});
    if(r.error)throw new Error(r.error.message);
    const inFlight=js.some(j=>j.status==='sending');
    return {status:'cancelled',reason:'Stopped matching future server notifications.'+(inFlight?' A delivery already in progress may still arrive.':'')+' Previously armed offline phone reminders can remain until the phone next syncs.'};
  }

  /**
   * Devices to try, filtered by the user's own channel preferences. A channel
   * with no `notification_channels` row is treated as enabled — the table
   * records a decision, and its absence is not a decision to stay silent.
   */
  private async devicesFor(userId: string): Promise<DeviceRow[]> {
    const db = this.supabase.admin;
    const [firstDevices, channelsRes] = await Promise.all([
      db.from('device_tokens').select('id, channel_type, token, platform, armed_at, armed_occurrences').eq('user_id', userId),
      db.from('notification_channels').select('type, enabled').eq('user_id', userId),
    ]);
    // Before migration 0022 there is no armed_at; push everywhere instead.
    const devicesRes =
      firstDevices.error && /armed_at|armed_occurrences/.test(firstDevices.error.message)
        ? await db.from('device_tokens').select('id, channel_type, token, platform').eq('user_id', userId)
        : firstDevices;

    if (devicesRes.error) {
      this.logger.warn(`device lookup failed: ${devicesRes.error.message}`);
      throw new Error(devicesRes.error.message);
    }
    if(channelsRes.error)throw new Error(channelsRes.error.message);

    const disabled = new Set(
      ((channelsRes.data ?? []) as { type: string; enabled: boolean }[])
        .filter((c) => !c.enabled)
        .map((c) => c.type),
    );

    return ((devicesRes.data ?? []) as DeviceRow[]).filter(
      (d) => d.channel_type !== 'telegram' && !disabled.has(d.channel_type),
    );
  }

  private async sendToDevice(
    device: DeviceRow,
    notificationId: string,
    payload: NotifyPayload,
  ): Promise<boolean> {
    try {
      if (device.channel_type === 'web_push') {
        return await this.sendWebPush(device, notificationId, payload);
      }
      if (device.channel_type === 'fcm') {
        return await this.sendExpoPush(device, notificationId, payload);
      }
      return false;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(`push to ${device.channel_type} device ${device.id} failed: ${reason}`);
      return false;
    }
  }

  // ---- web push (VAPID) -------------------------------------------------

  /** VAPID keys are optional: without them web push is simply off. */
  private vapidConfigured(): boolean {
    if (this.vapidReady !== null) return this.vapidReady;
    const { WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY, WEB_PUSH_SUBJECT } = env();
    if (!WEB_PUSH_PUBLIC_KEY || !WEB_PUSH_PRIVATE_KEY) {
      this.logger.log('web push is not configured (no VAPID keys) — skipping that channel');
      this.vapidReady = false;
      return false;
    }
    webpush.setVapidDetails(
      WEB_PUSH_SUBJECT || 'mailto:nobody@example.com',
      WEB_PUSH_PUBLIC_KEY,
      WEB_PUSH_PRIVATE_KEY,
    );
    this.vapidReady = true;
    return true;
  }

  private async sendWebPush(
    device: DeviceRow,
    notificationId: string,
    payload: NotifyPayload,
  ): Promise<boolean> {
    if (!this.vapidConfigured()) return false;

    let subscription: PushSubscription;
    try {
      subscription = JSON.parse(device.token) as PushSubscription;
    } catch {
      this.logger.warn(`device ${device.id} holds an unparseable subscription — dropping it`);
      await this.forget(device.id);
      return false;
    }

    try {
      const res: SendResult = await webpush.sendNotification(
        subscription,
        JSON.stringify({
          id: notificationId,
          title: pushPreview(payload.title, 350),
          body: pushPreview(payload.body ?? ''),
          deeplink: payload.deeplink ?? null,
          kind: payload.kind ?? null,
          habit_id: payload.data?.habit_id, date: payload.data?.date,
          ledger_direction:payload.data?.ledger_direction,ledger_snooze_token:payload.data?.ledger_snooze_token,ledger_snooze_url:payload.data?.ledger_snooze_url,
          action_token:payload.data?.action_token, action_url:payload.data?.action_url, receipt_token:payload.data?.receipt_token, receipt_url:payload.data?.receipt_url,
        }),
        { TTL: payload.kind === "habit_nudge" ? 3600 : 60 * 60 * 24, urgency: "high", timeout: PUSH_TIMEOUT_MS },
      );
      return res.statusCode >= 200 && res.statusCode < 300;
    } catch (err) {
      // 404/410 mean the browser threw the subscription away; so should we,
      // or it is retried on every notification forever.
      if (err instanceof WebPushError && (err.statusCode === 404 || err.statusCode === 410)) {
        this.logger.log(`subscription ${device.id} is gone (${err.statusCode}) — forgetting it`);
        await this.forget(device.id);
        return false;
      }
      if(err instanceof WebPushError && err.statusCode>=400)return false;
      throw err;
    }
  }

  // ---- Android, via Expo's push gateway ---------------------------------

  /**
   * `channel_type = 'fcm'` rows hold an **Expo** push token. Expo's gateway
   * delivers through FCM for us and needs no server key, which keeps the
   * zero-cost rule. A bare FCM registration token cannot be used: FCM's v1 API
   * requires a signed service-account JWT, and that is a credential this
   * project has chosen not to carry.
   */
  private async sendExpoPush(
    device: DeviceRow,
    notificationId: string,
    payload: NotifyPayload,
  ): Promise<boolean> {
    if (!EXPO_TOKEN_RE.test(device.token)) {
      if (!this.warnedAboutRawFcm) {
        this.logger.warn(
          'a device registered a raw FCM token; MyPro pushes through Expo and cannot use it',
        );
        this.warnedAboutRawFcm = true;
      }
      return false;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
    try {
      const res = await fetch(EXPO_PUSH_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          to: device.token,
          title: pushPreview(payload.title, 350),
          body: pushPreview(payload.body ?? ''),
          sound: 'default',
          // FCM "high" priority: delivered immediately even in Doze and shown
          // as a heads-up. Without it Android batches the message until the
          // next maintenance window — the "notification arrived 20 minutes
          // late" bug.
          priority: 'high',
          // A reminder that cannot be delivered within a day is stale.
          ttl: payload.kind === "habit_nudge" ? 3600 : 60 * 60 * 24,
          channelId: channelForKind(payload.kind),
          ...pushPresentation(payload.kind),
          data: {
            ...(payload.data ?? {}),
            id: notificationId,
            deeplink: payload.deeplink ?? null,
            kind: payload.kind ?? null,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        this.logger.warn(`expo push responded ${res.status}`);
        if(res.status>=500)throw new Error('Expo gateway outcome unknown: '+res.status);
        return false;
      }

      const body = (await res.json()) as {
        data?: { status?: string; details?: { error?: string } };
      };
      const status = body.data?.status;
      if (status === 'ok') return true;

      // Expo tells us explicitly when a token belongs to an app that is gone.
      if (body.data?.details?.error === 'DeviceNotRegistered') {
        this.logger.log(`expo token ${device.id} is no longer registered — forgetting it`);
        await this.forget(device.id);
      } else {
        this.logger.warn(`expo push rejected: ${body.data?.details?.error ?? status ?? 'unknown'}`);
      }
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- housekeeping -----------------------------------------------------

  private async forget(deviceId: string): Promise<void> {
    const { error } = await this.supabase.admin.from('device_tokens').delete().eq('id', deviceId);
    if (error) this.logger.warn(`could not delete device ${deviceId}: ${error.message}`);
  }
}
