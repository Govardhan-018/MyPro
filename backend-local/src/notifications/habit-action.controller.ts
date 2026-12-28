import { Body, Controller, Post, BadRequestException, UnauthorizedException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { SupabaseService } from '../common/supabase.service';
import { PushService, type NotificationJob } from './push.service';
import { verifyHabitAction, verifyReceipt, verifyLedgerSnooze } from './habit-action';
import { localDate, normalizeTime } from '../habits/habit-engine';
@Controller('internal/habit-action')
export class HabitActionController {
  constructor(private readonly db:SupabaseService,private readonly push:PushService){}
  @Post('receipt')
  async receipt(@Body() body:{token?:string}){
    const secret=process.env.NOTIFICATION_ACTION_SECRET;
    if(!secret||secret.length<32||typeof body?.token!=='string'||body.token.length>250)throw new UnauthorizedException();
    const ids=verifyReceipt(body.token,secret);
    if(!ids)throw new UnauthorizedException();
    const r=await this.db.admin.from('notification_deliveries').update({received_at:new Date().toISOString()}).eq('job_id',ids.job).eq('device_id',ids.device).is('received_at',null);
    if(r.error)throw new ServiceUnavailableException();
    return {status:'received'};
  }
  @Post('ledger-snooze')
  async ledgerSnooze(@Body() body:{token?:string}){
    const secret=process.env.NOTIFICATION_ACTION_SECRET;
    if(!secret||secret.length<32||typeof body?.token!=='string'||body.token.length>200)throw new UnauthorizedException();
    const id=verifyLedgerSnooze(body.token,secret);
    if(!id)throw new UnauthorizedException('Action expired or invalid');
    const r=await this.db.admin.rpc('ledger_background_snooze',{p_job:id});
    if(r.error)throw new ServiceUnavailableException('Could not snooze the payment reminder');
    if(r.data?.status!=='snoozed')throw new ConflictException('Payment reminder is no longer current');
    return r.data;
  }
  @Post()
  async action(@Body() body: {token?:string;action?:string}) {
    if(typeof body?.token!=='string'||body.token.length>200||!['done','snooze'].includes(body.action??''))throw new BadRequestException();
    const secret=process.env.NOTIFICATION_ACTION_SECRET;
    if(!secret||secret.length<32)throw new ServiceUnavailableException();
    const id=verifyHabitAction(body.token,secret);
    if(!id)throw new UnauthorizedException('Action expired or invalid');
    const db=this.db.admin;
    const r=await db.from('notification_jobs').select('*').eq('id',id).maybeSingle();
    if(r.error)throw new ServiceUnavailableException();
    const job=r.data as NotificationJob|null, payload=job?.payload;
    if(!job||payload?.kind!=='habit_nudge'||!payload.data?.habit_id||!payload.data.date)throw new UnauthorizedException();
    const [h,p]=await Promise.all([
      db.from('habits').select('id,reminder_enabled,archived,reminder_time').eq('id',payload.data.habit_id).eq('user_id',job.user_id).maybeSingle(),
      db.from('profiles').select('timezone').eq('user_id',job.user_id).maybeSingle()
    ]);
    if(h.error||p.error)throw new ServiceUnavailableException();
    const zone=p.data?.timezone||'Asia/Kolkata', now=new Date();
    if(!h.data||h.data.archived||!h.data.reminder_enabled||normalizeTime(h.data.reminder_time)!==payload.data.reminder_time||localDate(now,zone)!==payload.data.date)throw new ConflictException('Reminder is no longer current');
    if(body.action==='done'){
      const done=await db.from('habit_logs').upsert({habit_id:h.data.id,user_id:job.user_id,completed_date:payload.data.date},{onConflict:'habit_id,completed_date',ignoreDuplicates:true});
      if(done.error)throw new ServiceUnavailableException('Could not mark done');
      return {status:'done'};
    }
    const due=new Date(now.getTime()+600_000);
    if(localDate(due,zone)!==payload.data.date)throw new ConflictException('Snooze would cross midnight');
    const done=await db.from('habit_logs').select('id').eq('habit_id',h.data.id).eq('user_id',job.user_id).eq('completed_date',payload.data.date).maybeSingle();
    if(done.error)throw new ServiceUnavailableException();
    if(done.data)return {status:'done'};
    if(job.occurrence_key.endsWith(':snooze'))throw new ConflictException('Already snoozed today');
    const snooze=await this.push.enqueue(job.user_id,payload,due,{key:`habit:${h.data.id}:${payload.data.date}:snooze`,category:'habit_nudge'});
    return {status:'scheduled',due_at:snooze.due_at};
  }
}
