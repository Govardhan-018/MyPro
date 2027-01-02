// Disposable PostgreSQL (PGlite), never a live Supabase connection.
// MYPRO_PGLITE=/path/to/@electric-sql/pglite/dist/index.js node supabase/tests/calendar.reminders.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const {PGlite}=await import(process.env.MYPRO_PGLITE||'@electric-sql/pglite');
const db=new PGlite();
const sql=file=>readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8');
const q=async(s,p=[])=>(await db.query(s,p)).rows;
const val=async(s,p=[])=>Object.values((await q(s,p))[0]??{})[0];
let passed=0;
const test=async(name,fn)=>{await fn();console.log('PASS',name);passed++;};
const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002';
const jobList=id=>q("select id,due_at,status,payload from notification_jobs where payload->'data'->>'calendar_event_id'=$1 order by due_at",[id]);
const create=async(fields=[],values=[])=>val(`insert into calendar_events(user_id,title,starts_at,reminder_timezone,${fields.join(',')})
values($1,'Synthetic test',now()+interval '2 hours','Asia/Kolkata',${values.map((_,i)=>'$'+(i+2)).join(',')}) returning id`,[A,...values]);
try {
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth,public to anon,authenticated,service_role;
grant execute on function auth.uid() to anon,authenticated,service_role;
alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;`);
  await db.exec(sql('0001_init.sql').replace('create extension if not exists "pgcrypto";','-- gen_random_uuid is built in'));
  await db.exec(sql('0002_rls.sql'));
  await db.exec(sql('0020_event_completion.sql'));
  await db.exec(sql('0025_calendar_item_kind.sql'));
  await db.exec(sql('0034_notification_delivery.sql'));
  await q("insert into auth.users values($1,'a@example.invalid'),($2,'b@example.invalid')",[A,B]);
  const legacy=await val("insert into calendar_events(user_id,title,starts_at) values($1,'Old',now()+interval '2 days') returning id",[A]);
  await q("insert into event_reminders(calendar_event_id,minutes_before) values($1,15),($1,0)",[legacy]);
  await db.exec(sql('0048_calendar_custom_reminders.sql'));
  await test('existing reminders preserved without new jobs',async()=>{
    assert.deepEqual((await q('select minutes_before from event_reminders where calendar_event_id=$1 order by minutes_before',[legacy])).map(x=>x.minutes_before),[0,15]);
    assert.equal((await jobList(legacy)).length,0);
  });
  await db.exec('set role authenticated'); await q("select set_config('request.jwt.claim.sub',$1,false)",[A]);
  const id=await create(['reminder_offset_minutes'],[17]);
  await test('authenticated create stores the custom offset and actual durable job',async()=>{
    const [job]=await jobList(id);
    assert.equal(job.due_at.getTime(),(await val('select starts_at from calendar_events where id=$1',[id])).getTime()-17*60000);
    assert.equal(job.status,'scheduled');
    assert.equal(job.payload.kind,'calendar_reminder');
  });
  await test('event time edit cancels old occurrence and queues new one atomically',async()=>{
    await q("update calendar_events set starts_at=starts_at+interval '1 hour' where id=$1",[id]);
    const jobs=await jobList(id);
    assert.deepEqual(jobs.map(j=>j.status),['cancelled','scheduled']);
    assert.equal(jobs[1].due_at-jobs[0].due_at,3600000);
  });
  await test('deleting event cancels pending job and keeps delivery history',async()=>{
    await q('delete from calendar_events where id=$1',[id]);
    assert.deepEqual((await jobList(id)).map(j=>j.status),['cancelled','cancelled']);
  });
  const exactAt=new Date(Date.now()+3600000).toISOString();
  const exact=await create(['reminder_at'],[exactAt]);
  await test('exact timestamp stays fixed after event moves; earlier event is rejected with no mutation',async()=>{
    await q("update calendar_events set starts_at=starts_at+interval '2 hours' where id=$1",[exact]);
    assert.equal((await jobList(exact)).find(j=>j.status==='scheduled').due_at.toISOString(),exactAt);
    await assert.rejects(q("update calendar_events set starts_at=reminder_at-interval '1 minute' where id=$1",[exact]),/at or before/);
    assert.equal((await jobList(exact)).filter(j=>j.status==='scheduled').length,1);
  });
  await test('past and negative values rejected',async()=>{
    await assert.rejects(create(['reminder_offset_minutes'],[150]),/already passed/);
    await assert.rejects(create(['reminder_offset_minutes'],[-1]),/nonnegative/);
    await assert.rejects(create(['reminder_at'],[new Date(Date.now()-60000).toISOString()]),/already passed/);
  });
  await test('all-day 09:00 IST with two-hour offset = 01:30 UTC',async()=>{
    const allday=await val("insert into calendar_events(user_id,title,starts_at,all_day,reminder_offset_minutes,reminder_timezone) values($1,'All day',date_trunc('day',now() at time zone 'UTC') at time zone 'UTC'+interval '2 days',true,120,'Asia/Kolkata') returning id",[A]);
    assert.equal((await jobList(allday))[0].due_at.toISOString().slice(11,16),'01:30');
  });
  const series=await create(['reminder_offset_minutes','recurrence'],[23,'daily']);
  await test('daily series delivers each offset and refresh is idempotent',async()=>{
    let jobs=await jobList(series); assert.ok(jobs.length>=2);
    assert.equal(jobs[1].due_at-jobs[0].due_at,86400000);
    await assert.rejects(q('select refresh_calendar_reminders()'),/permission denied/);
    await db.exec('reset role;set role service_role');
    await q('select refresh_calendar_reminders()');
    await db.exec('reset role;set role authenticated');await q("select set_config('request.jwt.claim.sub',$1,false)",[A]);
    assert.equal((await jobList(series)).length,jobs.length);
  });
  await test('weekly and monthly series replenish at the same IST wall time',async()=>{
    const weekly=await create(['reminder_offset_minutes','recurrence'],[23,'weekly']);
    const monthly=await create(['reminder_offset_minutes','recurrence'],[23,'monthly']);
    await db.exec('reset role');
    await q("select queue_calendar_reminders(e, e.starts_at + interval '7 days' - interval '1 hour') from calendar_events e where id=$1",[weekly]);
    const weeks=await jobList(weekly);
    assert.equal(weeks[1].due_at-weeks[0].due_at,7*86400000);
    const monthStart=await val("select starts_at+interval '1 month' from calendar_events where id=$1",[monthly]);
    await q("select queue_calendar_reminders(e, $2::timestamptz - interval '1 hour') from calendar_events e where id=$1",[monthly,monthStart.toISOString()]);
    const months=await jobList(monthly);
    // For a calendar day absent next month, the series skips it.
    if (months.length>1) assert.equal(months[1].due_at.toISOString().slice(11),months[0].due_at.toISOString().slice(11));
    await db.exec('set role authenticated');await q("select set_config('request.jwt.claim.sub',$1,false)",[A]);
  });
  await test('other owner cannot change or see reminders',async()=>{
    await q("select set_config('request.jwt.claim.sub',$1,false)",[B]);
    assert.equal((await jobList(series)).length,0);
    assert.equal((await q("update calendar_events set title='bad' where id=$1 returning id",[series])).length,0);
    await q("select set_config('request.jwt.claim.sub',$1,false)",[A]);
  });
  await test('actual database clock: custom 7-minute offset not claimable early, claimable exactly once when due',async()=>{
    const imminent=await val("insert into calendar_events(user_id,title,starts_at,reminder_offset_minutes,reminder_timezone) values($1,'Timed isolated test',now()+interval '7 minutes 2 seconds',7,'Asia/Kolkata') returning id",[A]);
    const [job]=await jobList(imminent);
    await db.exec('reset role; set role service_role');
    assert.equal((await q('select id from claim_notification_job($1)',[job.id])).length,0);
    await new Promise(r=>setTimeout(r,2300));
    assert.equal((await q('select id from claim_notification_job($1)',[job.id])).length,1);
    assert.equal((await q('select id from claim_notification_job($1)',[job.id])).length,0);
    console.log('  Queue claim verified against real database wall clock; no device push sent.');
  });
  await db.exec('reset role');
  await db.exec(sql('0049_offline_calendar_receipts.sql'));
  await db.exec('set role authenticated');
  await q("select set_config('request.jwt.claim.sub',$1,false)",[A]);
  const uuid=()=>globalThis.crypto.randomUUID();
  const readVersion=id=>val('select updated_at::text from calendar_events where id=$1',[id]);
  const createOffline=body=>val('select create_offline_calendar_event($1::jsonb)',[body]);
  const mutate=(operation,id,expected,action,patch={})=>val('select mutate_offline_calendar_event($1,$2,$3,$4,$5::jsonb)',[operation,id,expected,action,patch]);
  const draft={id:uuid(),title:'Offline event',starts_at:new Date(Date.now()+4*3600000).toISOString(),recurrence:'once',reminder_offset_minutes:10,reminder_timezone:'Asia/Kolkata'};
  await test('offline create commits event, receipt and one reminder atomically; duplicate retries do not enqueue twice',async()=>{
    assert.equal(await createOffline(draft),draft.id);
    assert.equal(await createOffline(draft),draft.id);
    assert.equal((await jobList(draft.id)).length,1);
    assert.equal(await val('select count(*)::int from offline_calendar_receipts where operation_id=$1',[draft.id]),1);
    await assert.rejects(createOffline({...draft,title:'Different payload'}),/receipt conflicts/);
  });
  await test('invalid create rolls back receipt and event, can correct the same id',async()=>{
    const bad={...draft,id:uuid(),reminder_offset_minutes:-1};
    await assert.rejects(createOffline(bad));
    assert.equal(await val('select count(*)::int from offline_calendar_receipts where operation_id=$1',[bad.id]),0);
    assert.equal(await val('select count(*)::int from calendar_events where id=$1',[bad.id]),0);
    assert.equal(await createOffline({...bad,reminder_offset_minutes:1}),bad.id);
  });
  await test('owner isolation for receipt, events and mutation',async()=>{
    await q("select set_config('request.jwt.claim.sub',$1,false)",[B]);
    assert.equal(await val('select count(*)::int from offline_calendar_receipts where operation_id=$1',[draft.id]),0);
    await assert.rejects(createOffline(draft));
    await assert.rejects(mutate(uuid(),draft.id,new Date().toISOString(),'edit',{title:'wrong owner'}),/no longer exists/);
    await q("select set_config('request.jwt.claim.sub',$1,false)",[A]);
    assert.equal(await val('select title from calendar_events where id=$1',[draft.id]),draft.title);
  });
  const old=await readVersion(draft.id),edit=uuid(),patch={starts_at:new Date(Date.now()+5*3600000).toISOString(),title:'Edited offline'};
  await test('version-checked offline edit cancels the old reminder, retries do not advance version or queue',async()=>{
    await mutate(edit,draft.id,old,'edit',patch);
    const version=await readVersion(draft.id);
    assert.notEqual(version,old);
    assert.equal(await mutate(edit,draft.id,old,'edit',patch),draft.id);
    assert.equal(await readVersion(draft.id),version);
    assert.deepEqual((await jobList(draft.id)).map(j=>j.status),['cancelled','scheduled']);
    const conflict=uuid();
    await assert.rejects(mutate(conflict,draft.id,old,'edit',{title:'stale'}),/version conflicts/);
    assert.equal(await val('select count(*)::int from offline_calendar_receipts where operation_id=$1',[conflict]),0);
  });
  await test('delete, delayed create replay and delete retry never resurrect the event',async()=>{
    const version=await readVersion(draft.id),op=uuid();
    await mutate(op,draft.id,version,'delete');
    await mutate(op,draft.id,version,'delete');
    await assert.rejects(createOffline(draft),/no longer exists/);
    assert.equal(await val('select count(*)::int from calendar_events where id=$1',[draft.id]),0);
    assert.ok((await jobList(draft.id)).every(j=>j.status==='cancelled'));
  });
  await test('complete and uncomplete use server window and reject future completion',async()=>{
    const id=await val("insert into calendar_events(user_id,title,starts_at) values($1,'Past',now()-interval '1 hour') returning id",[A]);
    await mutate(uuid(),id,await readVersion(id),'complete');
    assert.ok(await val('select completed_at from calendar_events where id=$1',[id]));
    await mutate(uuid(),id,await readVersion(id),'uncomplete');
    assert.equal(await val('select completed_at from calendar_events where id=$1',[id]),null);
    const future=await val("insert into calendar_events(user_id,title,starts_at) values($1,'Future',now()+interval '1 hour') returning id",[A]);
    await assert.rejects(mutate(uuid(),future,await readVersion(future),'complete'),/window is closed/);
  });
  await test('anonymous role cannot execute either mutation RPC',async()=>{
    await db.exec('reset role;set role anon');
    await assert.rejects(createOffline({...draft,id:uuid()}),/permission denied/);
    await assert.rejects(mutate(uuid(),draft.id,old,'delete'),/permission denied/);
    await db.exec('reset role');
  });
  console.log(passed+' database tests passed');
} finally {await db.close();}
