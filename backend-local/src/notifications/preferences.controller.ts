import { Body, Controller, Get, Patch, Post, UseGuards, BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { SupabaseService } from '../common/supabase.service';
import { PushService } from './push.service';
const clock=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/);
const schema=z.object({automatic_enabled:z.boolean(),categories:z.record(z.string(),z.boolean()),quiet_start:clock,quiet_end:clock,daily_limit:z.number().int().min(0).max(50)}).strict();
const defaults={automatic_enabled:true,categories:{},quiet_start:'22:00',quiet_end:'07:00',daily_limit:3};
@Controller('assistant/notifications')
@UseGuards(AuthGuard)
export class NotificationPreferencesController {
  constructor(private readonly db:SupabaseService,private readonly push:PushService){}
  @Get('settings')
  async settings(@CurrentUser() u:AuthUser){
    const r=await this.db.admin.from('notification_preferences').select('automatic_enabled,categories,quiet_start,quiet_end,daily_limit').eq('user_id',u.id).maybeSingle();
    if(r.error)throw new BadRequestException('Could not read notification settings');
    return r.data??defaults;
  }
  @Patch('settings')
  async update(@CurrentUser() u:AuthUser,@Body() body:unknown){
    const parsed=schema.safeParse(body);
    if(!parsed.success)throw new BadRequestException('Invalid notification settings');
    const r=await this.db.admin.from('notification_preferences').upsert({user_id:u.id,...parsed.data,updated_at:new Date().toISOString()}).select('automatic_enabled,categories,quiet_start,quiet_end,daily_limit').single();
    if(r.error)throw new BadRequestException('Could not save notification settings');
    return r.data;
  }
  @Post('test')
  async test(@CurrentUser() u:AuthUser,@Body() body:{delay_minutes?:number}){
    const delay=body?.delay_minutes??0;
    if(delay!==0&&delay!==2)throw new BadRequestException('Delay must be 0 or 2 minutes');
    const j=await this.push.enqueue(u.id,{title:'MyPro test notification',body:'This tests delivery from the MyPro server.',kind:'test',deeplink:'/settings'},new Date(Date.now()+delay*60_000),{key:randomUUID(),category:'test'});
    if(delay)return {id:j.id,status:'scheduled',reason:'Scheduled for '+j.due_at};
    const r=await this.push.dispatch(j.id);
    return {id:j.id,status:r?.status??'uncertain',reason:r?.reason??'Delivery could not be confirmed'};
  }
  @Get('debug')
  async debug(@CurrentUser() u:AuthUser){
    const db=this.db.admin;
    const [clock,devices,jobs]=await Promise.all([
      db.from('notification_scheduler_status').select('*').eq('id',1).maybeSingle(),
      db.from('device_tokens').select('id,channel_type,platform').eq('user_id',u.id),
      db.from('notification_jobs').select('id').eq('user_id',u.id).order('created_at',{ascending:false}).limit(30)
    ]);
    if(clock.error||devices.error||jobs.error)throw new BadRequestException('Could not read diagnostic status');
    const ids=(jobs.data??[]).map(j=>j.id);
    const deliveries=ids.length?await db.from('notification_deliveries').select('job_id,device_id,status,reason,updated_at,received_at').in('job_id',ids).order('updated_at',{ascending:false}).limit(50):{data:[],error:null};
    if(deliveries.error)throw new BadRequestException('Could not read delivery log');
    return {clock:clock.data,devices:devices.data,deliveries:deliveries.data,web_push_configured:!!(process.env.WEB_PUSH_PUBLIC_KEY&&process.env.WEB_PUSH_PRIVATE_KEY),action_configured:!!(process.env.NOTIFICATION_ACTION_SECRET&&process.env.NOTIFICATION_PUBLIC_URL)};
  }
  @Get('jobs')
  async jobs(@CurrentUser() u:AuthUser){
    const r=await this.db.forUser(u.token).from('notification_jobs').select('id,category,due_at,status,reason,attempts,updated_at').order('created_at',{ascending:false}).limit(50);
    if(r.error)throw new BadRequestException('Could not read delivery history');
    return r.data;
  }
}
