// Synthetic disposable PGlite. Never contacts a live database.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {PGlite}=await import(process.env.MYPRO_PGLITE||'@electric-sql/pglite');
const db=new PGlite();
const sql=file=>readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8');
const q=async(text,params=[])=>(await db.query(text,params)).rows;
const val=async(text,params=[])=>Object.values((await q(text,params))[0]??{})[0];
const A='00000000-0000-4000-8000-000000000001',B='00000000-0000-4000-8000-000000000002';
const uuid=()=>crypto.randomUUID();
let passes=0;
const test=async(name,fn)=>{await fn();passes++;console.log('PASS',name);};
try{
 await db.exec(`create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
 create schema auth;create table auth.users(id uuid primary key,email text);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth,public to anon,authenticated,service_role;
 grant execute on function auth.uid() to anon,authenticated,service_role;
 alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;`);
 for(const file of ['0001_init.sql','0002_rls.sql','0003_nodes.sql','0034_notification_delivery.sql','0039_schedule_transactions.sql','0050_offline_schedule_receipts.sql']){
   await db.exec(sql(file).replace('create extension if not exists "pgcrypto";','-- gen_random_uuid built in'));
 }
 await q("insert into auth.users values($1,'a@example.invalid'),($2,'b@example.invalid')",[A,B]);
 await db.exec('set role service_role');
 const id=uuid(),operation=uuid(),body={name:'Offline reminder',action_type:'notify',action_payload:{body:'Synthetic'},channel:'push',recurrence:'weekly',time_of_day:'08:30',timezone:'Asia/Kolkata',enabled:true,requires_confirmation:false};
 const next=new Date(Date.now()+3600000).toISOString();
 const mutate=(user,op,id,rev,action,body={},days=[],at=next)=>val('select mutate_offline_schedule($1,$2,$3,$4,$5,$6::jsonb,$7::integer[],$8)',[user,op,id,rev,action,body,days,at]);
 const revision=()=>val('select revision from assistant_schedules where id=$1',[id]);
 await test('create and duplicate retry preserve one schedule, receipt and atomic weekdays',async()=>{
   assert.equal(await mutate(A,operation,id,null,'create',body,[1,3,5]),id);
   assert.equal(await mutate(A,operation,id,null,'create',body,[1,3,5],null),id);
   assert.deepEqual((await q('select day_of_week from assistant_schedule_days where schedule_id=$1 order by day_of_week',[id])).map(r=>r.day_of_week),[1,3,5]);
   assert.equal(await val('select count(*)::int from offline_schedule_receipts where user_id=$1',[A]),1);
   await assert.rejects(mutate(A,operation,id,null,'create',{...body,name:'different'},[1,3,5]),/receipt conflicts/);
 });
 const base=await revision();
 await test('non-owner, unsupported types and stale revision fail without receipt',async()=>{
   const blocked=uuid();
   await assert.rejects(mutate(B,blocked,id,base,'edit',body,[1]),/not found/);
   await assert.rejects(mutate(A,blocked,id,uuid(),'edit',body,[1]),/version conflicts/);
   await assert.rejects(mutate(A,blocked,id,base,'edit',{...body,action_type:'email'},[1]),/not supported/);
   assert.equal(await val('select count(*)::int from offline_schedule_receipts where operation_id=$1',[blocked]),0);
 });
 await test('versioned edit cancels old notification job; identical retry does not rotate revision twice',async()=>{
   const job=await val("insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at) values($1,'offline-test',$2,'reminder',false,now()+interval '1 hour',now()+interval '1 hour') returning id",[A,{scheduleId:id}]);
   const change=uuid(),patch={...body,name:'Updated'};
   assert.equal(await mutate(A,change,id,base,'edit',patch,[2]),id);
   const rev=await revision();assert.notEqual(rev,base);
   await mutate(A,change,id,base,'edit',patch,[2]);
   assert.equal(await revision(),rev);
   assert.equal(await val('select status from notification_jobs where id=$1',[job]),'cancelled');
 });
 await test('delete retry and delayed create retry never resurrect deleted schedule',async()=>{
   const rev=await revision(),op=uuid();
   await mutate(A,op,id,rev,'delete',{},[],null);
   await mutate(A,op,id,rev,'delete',{},[],null);
   await mutate(A,operation,id,null,'create',body,[1,3,5],null);
   assert.equal(await val('select count(*)::int from assistant_schedules where id=$1',[id]),0);
 });
 await test('ordinary authenticated user cannot invoke backend service-only RPC',async()=>{
   await db.exec('reset role;set role authenticated');
   await assert.rejects(mutate(A,uuid(),uuid(),null,'create',body,[1]),/permission denied/);
 });
 console.log(passes+' offline schedule database tests passed');
}finally{await db.close();}
