// Disposable PostgreSQL (PGlite); NEVER accepts a database URL or real data.
// Install @electric-sql/pglite in an isolated directory and set MYPRO_PGLITE
// to its dist/index.js, or install it locally for this test.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { PGlite } = await import(process.env.MYPRO_PGLITE || "@electric-sql/pglite");
const db = new PGlite();
const file = (p) => readFileSync(new URL("../"+p,import.meta.url),"utf8");
const q = async (s,p=[]) => (await db.query(s,p)).rows;
const value = async (s,p=[]) => Object.values((await q(s,p))[0])[0];
const run = s=>db.exec(s);
const A="00000000-0000-4000-8000-000000000001", B="00000000-0000-4000-8000-000000000002";
const R="00000000-0000-4000-8000-000000000011", C="00000000-0000-4000-8000-000000000012", L="00000000-0000-4000-8000-000000000013", E="00000000-0000-4000-8000-000000000014", S="00000000-0000-4000-8000-000000000015", O="00000000-0000-4000-8000-000000000016";
let passed=0;
async function check(label,fn){await fn();console.log("PASS",label);passed++;}
async function reject(fn,pattern){await assert.rejects(fn,pattern);}
const preview=async()=> (await run(file("health/0040_preview.sql"))).find(x=>x.rows?.length).rows[0].health_episode_preview;
const tryMigration=async()=>{try{return await run(file("migrations/0040_health_episodes.sql"));}catch(e){await run("rollback");throw e;}};
const as=async user=>{await run("reset role; set role authenticated");await q("select set_config('request.jwt.claim.sub',$1,false)",[user]);};
const admin=()=>run("reset role");
const write=(action,id,p={})=>value("select public.health_episode_write($1,$2,$3::jsonb)",[action,id,JSON.stringify(p)]);
const list=()=>value("select public.health_episode_list()");
const get=id=>value("select public.health_episode_list($1)",[id]).then(a=>a[0]);
const add=async(id,user,name,offset,parent=null,end=null)=>q("insert into health_records(id,user_id,name,started_on,parent_record_id,ended_on,severity,last_edited_at,notes) values($1,$2,$3,current_date-$4::int,$5,case when $6::int is null then null else current_date-$6::int end,'moderate',now()-interval '30 days','original note')",[id,user,name,offset,parent,end]);
try{
await run(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth,public to anon,authenticated,service_role;
grant execute on function auth.uid() to anon,authenticated,service_role;
alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;`);
await run(file("migrations/0001_init.sql").replace('create extension if not exists "pgcrypto";','-- gen_random_uuid is built in'));
await run(file("migrations/0002_rls.sql"));
await run(file("migrations/0030_health_wizard.sql"));
await run("revoke execute on function public.assistant_read_health(uuid) from public,anon,authenticated,service_role; revoke execute on function public.has_active_health_grant(uuid,text) from public,anon,authenticated,service_role;");
await q("insert into auth.users values($1,'synthetic-a@example.invalid'),($2,'synthetic-b@example.invalid')",[A,B]);
await add(R,A,"Throat infection",30);
await add(C,A,"Cough and cold",20,R);
await add(L,A,"Throt infection",10,C);
await add(S,A,"Second follow-up",19,R);
await add(E,A,"Fever",25,null,11);
await add(O,B,"Other owner",7);
await q("insert into health_medications(health_record_id,name,form,quantity,dosage,frequency,observations) values($1,'Synthetic medicine','pills',4,'legacy dosage','legacy frequency','legacy observations')",[L]);
await q("insert into health_symptoms(health_record_id,name,notes) values($1,'Legacy symptom','untouched')",[L]);
await q("insert into health_documents(health_record_id,filename,storage_path) values($1,'legacy.txt','private/path')",[L]);
await check("self-link rejected even before migration",()=>reject(()=>q("update health_records set parent_record_id=id where id=$1",[R]),/cannot continue itself/));
await check("cycle detected in preview and migration refuses atomically",async()=>{
  await q("update health_records set parent_record_id=$1 where id=$2",[L,R]);
  const p=await preview();assert.ok(p.problems.some(x=>/Cycle/.test(x.problem)));
  await reject(()=>tryMigration(),/Invalid continuation graph/);
  assert.equal(await value("select to_regclass('public.health_episodes')::text"),null);
  await q("update health_records set parent_record_id=null where id=$1",[R]);
});
await check("preview reports before/after including two branches; no writes",async()=>{
  const p=await preview();assert.equal(p.before_count,6);assert.equal(p.after_count,3);assert.equal(p.problems.length,0);
  assert.equal(p.after.find(x=>x.episode_id===R).updates.length,4);
  assert.equal(await value("select to_regclass('public.health_episodes')::text"),null);
});
await check("migration rejects future legacy dates and rolls back",async()=>{
  await q("update health_records set started_on=current_date+1 where id=$1",[O]);
  await reject(()=>tryMigration(),/Invalid historical dates/);
  assert.equal(await value("select to_regclass('public.health_episodes')::text"),null);
  await q("update health_records set started_on=current_date-7 where id=$1",[O]);
});
await check("optional backup is not required; exact original fields snapshotted for test",async()=>{
  assert.equal(await value("select to_regclass('mypro_health_backup.episode_0040')::text"),null);
});
const payload={};
for(const t of ["health_records","health_medications","health_symptoms","health_documents"])
  payload[t]=await value(`select jsonb_agg(to_jsonb(r) order by id) from ${t} r`);
await check("migration succeeds without durable backup and returns verified counts",async()=>{
  const result=(await tryMigration()).find(x=>x.rows?.[0]?.migration_result).rows[0].migration_result;
  assert.deepEqual([result.records,result.episodes,result.ongoing,result.original_fields_preserved],[6,3,2,true]);
  assert.equal(await value("select to_regclass('pg_temp.health_0040_original')::text"),null);
  assert.equal(await value("select to_regclass('mypro_health_backup.episode_0040')::text"),null);
});
await check("every original row and full child object survives, same IDs and timestamps",async()=>{
  const rows=await value("select jsonb_agg(to_jsonb(r)-'episode_id'-'update_on'-'episode_position' order by id) from health_records r");
  assert.deepEqual(rows,payload.health_records);
  for(const t of ["health_medications","health_symptoms","health_documents"])assert.deepEqual(await value(`select jsonb_agg(to_jsonb(r) order by id) from ${t} r`),payload[t]);
});
await as(A);
await check("one card per episode; old ongoing row is editable despite 30-day inactivity",async()=>{
  const rows=await list();assert.equal(rows.length,2);assert.equal(rows.filter(r=>!r.ended_on).length,1);
  const r=await get(R);assert.equal(r.name,"Throt infection");assert.equal(r.editable,true);assert.equal(r.editable_until,null);
  assert.deepEqual(r.updates.map(u=>u.id),[R,C,S,L]);
});
await check("owner isolation and direct writes blocked",async()=>{
  assert.equal(await get(O),undefined);
  await reject(()=>write("delete_episode",O),/No such episode/);
  await reject(()=>q("update health_records set name='bad' where id=$1",[L]),/permission denied/);
});
const today=await value("select current_date::text"), yesterday=await value("select (current_date-1)::text"),
 future=await value("select (current_date+1)::text"), old=await value("select (current_date-31)::text");
await check("future and reversed create dates rejected",async()=>{
  await reject(()=>write("create",null,{name:"x",started_on:future}),/Invalid start or end/);
  await reject(()=>write("create",null,{name:"x",started_on:today,ended_on:yesterday}),/Invalid start or end/);
  await reject(()=>write("create",null,{name:"x",started_on:today,ended_on:future}),/Invalid start or end/);
});
await check("old update dates, future dates and arbitrary link rejected",async()=>{
  await reject(()=>write("continue",R,{update_on:old,expected_update_id:L}),/Update date/);
  await reject(()=>write("continue",R,{update_on:future,expected_update_id:L}),/Update date/);
  await reject(()=>write("continue",R,{update_on:today,parent_record_id:L,expected_update_id:L}),/not a parent entry/);
});
await check("editable title corrected without losing fields",async()=>{
  await write("edit",R,{update_id:L,expected_update_id:L,name:"Throat infection"});
  assert.equal((await get(R)).name,"Throat infection");
  assert.equal((await get(R)).health_medications[0].dosage,"legacy dosage");
});
let next;
await check("continuation carries full medicines and symptoms, keeps start and creates no new episode",async()=>{
  const oldStart=(await get(R)).started_on;
  await write("continue",R,{update_on:today,expected_update_id:L,notes:"changed",severity:"mild"});
  const r=await get(R);next=r.updates.at(-1).id;
  assert.equal(r.started_on,oldStart);assert.equal(r.updates.length,5);assert.equal(r.severity,"mild");
  assert.equal(r.health_medications[0].observations,"legacy observations");
  assert.equal(r.updates.at(-1).health_symptoms[0].notes,"untouched");
  assert.equal((await list()).length,2);
});
await check("second follow-up based on same stale update conflicts instead of branching; retry works",async()=>{
  await reject(()=>write("continue",R,{update_on:today,expected_update_id:L}),/Episode changed/);
  await write("continue",R,{update_on:today,expected_update_id:next});
  next=(await get(R)).updates.at(-1).id;
});
await check("deleting middle update keeps remaining episode and original start",async()=>{
  const oldStart=(await get(R)).started_on;
  await write("delete_update",R,{update_id:C});
  const r=await get(R);assert.equal(r.started_on,oldStart);assert.equal(r.updates.some(u=>u.id===C),false);
  assert.ok(r.updates.some(u=>u.id===L));assert.equal((await list()).length,2);
  await reject(()=>write("delete_update",R,{update_id:R}),/Cannot delete first/);
});
await check("atomic failure leaves episode and medicines intact",async()=>{
  const before=await get(R);
  await reject(()=>write("continue",R,{update_on:today,expected_update_id:next,medications:[{name:""}]}),/Name the medicine/);
  assert.deepEqual(await get(R),before);
});
await check("recover validates end and closes whole episode; confirmation required to reopen",async()=>{
  await reject(()=>write("recover",R,{ended_on:yesterday,expected_update_id:next}),/Recovery date/);
  await reject(()=>write("recover",R,{ended_on:future,expected_update_id:next}),/Recovery date/);
  await write("recover",R,{ended_on:today,expected_update_id:next});
  assert.equal((await get(R)).ended_on,today);assert.equal((await list()).filter(r=>!r.ended_on).length,0);
  await reject(()=>write("continue",R,{update_on:today,expected_update_id:next}),/Confirm reopening/);
  await write("continue",R,{update_on:today,expected_update_id:next,confirm_reopen:true});
  assert.equal((await get(R)).ended_on,null);assert.equal((await get(R)).editable_until,null);
});
await check("end date controls lock: day 10 still open, day 11 locked; no restart on edit",async()=>{
  assert.equal((await get(E)).editable,false);
  await reject(()=>write("edit",E,{name:"no"}),/Editing window/);
  const start=await value("select (current_date-12)::text"),end=await value("select (current_date-10)::text");
  const id=await write("create",null,{name:"boundary",started_on:start,ended_on:end});
  const before=await get(id);assert.equal(before.editable,true);
  await write("edit",id,{name:"boundary corrected"});assert.equal((await get(id)).editable_until,before.editable_until);
  await admin();
  assert.equal(await value("select public.health_episode_deadline($1,$2::date)=($2::date+11)::timestamp at time zone 'UTC'",[A,end]),true);
  await as(A);
});
await check("episode RPC cannot be called by assistant/service role",async()=>{
  await admin();await run("set role service_role");await reject(()=>list(),/permission denied/);
  await reject(()=>value("select public.assistant_read_health($1)",[A]),/permission denied/);
  await admin();
});
console.log(`${passed} PostgreSQL episode integration checks passed`);
} finally { await db.close(); }
