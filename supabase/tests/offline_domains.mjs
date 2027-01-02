// Real disposable PostgreSQL engine. Synthetic rows only; no hosted access.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {PGlite}=await import(process.env.MYPRO_PGLITE||'@electric-sql/pglite');
const db=new PGlite();const q=async(s,p=[])=>(await db.query(s,p)).rows;
const val=async(s,p=[])=>Object.values((await q(s,p))[0]??{})[0];
const uuid=()=>crypto.randomUUID();
const A=uuid(),B=uuid();let passes=0;
const test=async(name,fn)=>{await fn();console.log('PASS',name);passes++;};
const as=async u=>{await db.exec('reset role;set role authenticated');await q("select set_config('request.jwt.claim.sub',$1,false)",[u]);};
const admin=()=>db.exec('reset role');
const hs=(op,action,id,body={},expected=null,previous=null,update=null)=>val('select offline_health_write($1,$2,$3,$4::jsonb,$5,$6,$7)',[op,action,id,body,expected,previous,update]);
const ls=(op,action,id,body={},expected=null,previous=null)=>val('select offline_ledger_write($1,$2,$3,$4::jsonb,$5,$6)',[op,action,id,body,expected,previous]);
try{
 await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
 create schema auth; create table auth.users(id uuid primary key,email text);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth,public to anon,authenticated,service_role;
 grant execute on function auth.uid() to anon,authenticated,service_role;
 alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;`);
 for(const file of ['0001_init.sql','0002_rls.sql','0003_nodes.sql','0030_health_wizard.sql','0034_notification_delivery.sql','0039_schedule_transactions.sql','0040_health_episodes.sql','0041_ledger.sql','0042_ledger_pocket.sql','0044_health_episode_lifecycle.sql','0047_ledger_daybook.sql','0050_offline_schedule_receipts.sql','0051_offline_domain_receipts.sql']){
  console.log('APPLY',file);await db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8').replace('create extension if not exists "pgcrypto";','-- built in'));
 }
 await q("insert into auth.users values($1,'a@example.invalid'),($2,'b@example.invalid')",[A,B]);
 const day=await val("select (now() at time zone 'Asia/Kolkata')::date::text");
 await as(A);
 const h=uuid(),u=uuid(),create=uuid(),edit=uuid(),follow=uuid(),recover=uuid(),remove=uuid(),u2=uuid();
 const health={name:'Synthetic episode',started_on:day,severity:'mild'};
 await test('Health offline stable episode/update IDs and exact create replay',async()=>{
  assert.equal(await hs(create,'create',h,health,null,null,u),h);assert.equal(await hs(create,'create',h,health,null,null,u),h);
  const row=(await val('select health_episode_list_v2($1)',[h]))[0];assert.equal(row.id,h);assert.equal(row.updates[0].id,u);
  await assert.rejects(hs(create,'create',h,{...health,name:'different'},null,null,u),/Operation changed/);
 });
 await test('Health chained correction, continuation and recovery, lost response replay',async()=>{
  await hs(edit,'episode',h,{title:'Corrected',started_on:day},null,create);
  await hs(follow,'continue',h,{name:'Follow-up',update_on:day,expected_update_id:u},null,edit,u2);
  const body={ended_on:day,expected_update_id:u2,recovery_note:'Recovered'};
  await hs(recover,'recover',h,body,null,follow);await hs(recover,'recover',h,body,null,follow);
  const r=(await val('select health_episode_list_v2($1)',[h]))[0];assert.equal(r.ended_on,day);assert.equal(r.name,'Corrected');assert.equal(r.updates.length,2);
 });
 await test('Health stale revision, cross-owner and receipt payload mismatch fail closed',async()=>{
  await assert.rejects(hs(uuid(),'delete_episode',h,{},'1'),/Episode changed/);
  await as(B);await assert.rejects(hs(uuid(),'delete_episode',h,{},'4'),/Episode changed/);await as(A);
 });
 await test('Health delete exact replay and old create retry cannot resurrect',async()=>{
  await hs(remove,'delete_episode',h,{},null,recover);await hs(remove,'delete_episode',h,{},null,recover);
  await hs(create,'create',h,health,null,null,u);assert.equal((await val('select health_episode_list_v2($1)',[h])).length,0);
 });
 const entry={kind:'receivable',amount_paise:10000,occurred_at:new Date().toISOString(),person:'Fixture IOU',category:'',note:'',due_on:null,iou_id:null,source:'manual',reference_id:null,status:'confirmed'};
 const l=uuid(),lc=uuid(),le=uuid(),rep=uuid(),rp=uuid(),ld=uuid();
 await test('Ledger create then edit and duplicate replay',async()=>{
  await ls(lc,'create',l,entry);await ls(lc,'create',l,entry);
  await ls(le,'edit',l,{...entry,amount_paise:12000},null,lc);await ls(le,'edit',l,{...entry,amount_paise:12000},null,lc);
  assert.equal(await val('select amount_paise::int from ledger_entries where id=$1',[l]),12000);
 });
 await test('Ledger settlement uses existing transaction arithmetic; duplicate and overpay rejected',async()=>{
  const repayment={...entry,kind:'repayment_in',amount_paise:12000,iou_id:l,occurred_at:new Date(Date.now()+1000).toISOString()};
  await ls(rp,'create',rep,repayment);await ls(rp,'create',rep,repayment);
  assert.equal(await val('select count(*)::int from ledger_entries where iou_id=$1',[l]),1);
  await assert.rejects(ls(uuid(),'create',uuid(),{...repayment,amount_paise:1}),/exceeds/);
 });
 await test('Ledger stale version and account isolation; linked deletion rejected atomically',async()=>{
  await assert.rejects(ls(uuid(),'edit',l,entry,'2020-01-01T00:00:00Z'),/Entry changed/);
  await as(B);await assert.rejects(ls(uuid(),'delete',l,{},null,le),/Earlier change/);await as(A);
  await assert.rejects(ls(uuid(),'delete',l,{},null,le),/repayments first/);
 });
 await test('Ledger delete replay and old create replay do not resurrect',async()=>{
  await ls(uuid(),'delete',rep,{},null,rp);await ls(ld,'delete',l,{},null,le);await ls(ld,'delete',l,{},null,le);
  await ls(lc,'create',l,entry);assert.equal(await val('select count(*)::int from ledger_entries where id=$1',[l]),0);
 });
 await test('Ledger explicit undo of queued deletion, exactly once',async()=>{const restore=uuid();await ls(restore,'create',l,entry,null,ld);await ls(restore,'create',l,entry,null,ld);assert.equal(await val('select count(*)::int from ledger_entries where id=$1',[l]),1);});
 await admin();await db.exec('set role service_role');
 const s=uuid(),sc=uuid(),se=uuid(),sd=uuid();
 const next=new Date(Date.now()+3600000).toISOString();
 const email={name:'Email draft',action_type:'email',action_payload:{to:'test@example.invalid',prompt:'Synthetic'},channel:'email',recurrence:'once',run_at:next,timezone:'Asia/Kolkata',enabled:true,requires_confirmation:true};
 const ss=(user,op,action,id,body={},expected=null,previous=null)=>val('select mutate_offline_schedule_v2($1,$2,$3,$4,$5,$6::jsonb,$7::integer[],$8,$9)',[user,op,id,expected,action,body,[],action==='delete'?null:next,previous]);
 await test('Scheduler email create, pause, repeat receipt and delete after dependent changes',async()=>{
  await ss(A,sc,'create',s,email);await ss(A,sc,'create',s,email);
  await ss(A,se,'edit',s,{...email,enabled:false},null,sc);await ss(A,se,'edit',s,{...email,enabled:false},null,sc);
  assert.equal(await val('select enabled from assistant_schedules where id=$1',[s]),false);
  await ss(A,sd,'delete',s,{},null,se);await ss(A,sd,'delete',s,{},null,se);
  await ss(A,sc,'create',s,email);assert.equal(await val('select count(*)::int from assistant_schedules where id=$1',[s]),0);
 });
 console.log(passes+' offline domain database tests passed');
}finally{await db.close();}
