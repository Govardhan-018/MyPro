const {Client}=require('pg'), fs=require('fs'), assert=require('node:assert/strict');
// This runner always starts a NEW throwaway PostgreSQL cluster. No remote
// database URL, Supabase key, or real user data is read.
const {join,dirname}=require('node:path'), {tmpdir,userInfo}=require('node:os');
const {spawnSync}=require('node:child_process'), {randomInt}=require('node:crypto');
const path=join(__dirname,'..','migrations');
const pgBin=join(dirname(require.resolve('@embedded-postgres/linux-x64')),'..','native','bin');
const scratch=fs.mkdtempSync(join(tmpdir(),'mypro-migrations-'));
const data=join(scratch,'data'), log=join(scratch,'postgres.log');
const config={host:'127.0.0.1',port:randomInt(40000,60000),user:userInfo().username,database:'postgres'};
let started=false;
function command(name,args){const r=spawnSync(join(pgBin,name),args,{encoding:'utf8'});if(r.status!==0)throw new Error(name+': '+(r.error||r.stderr||r.stdout));return r.stdout;}
function start(){command('initdb',['-D',data,'-A','trust','--no-locale','-E','UTF8']);command('pg_ctl',['-D',data,'-l',log,'-o',`-p ${config.port} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c wal_level=logical`,'start']);started=true;}
function shutdown(){if(started)command('pg_ctl',['-D',data,'stop','-m','fast']);console.log('Disposable cluster logs retained at '+scratch);}

const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002';
const L='00000000-0000-4000-8000-000000000011', L2='00000000-0000-4000-8000-000000000012', LB='00000000-0000-4000-8000-000000000013', S='00000000-0000-4000-8000-000000000021', SB='00000000-0000-4000-8000-000000000022', R='00000000-0000-4000-8000-000000000031', D='00000000-0000-4000-8000-000000000041';
let c, auth, anon, worker, worker2, passed=0,failed=0;
const q=(sql,params=[],db=c)=>db.query(sql,params);
const rows=async(sql,params=[],db=c)=>(await q(sql,params,db)).rows;
const val=async(sql,params=[],db=c)=>Object.values((await rows(sql,params,db))[0]||{})[0];
async function test(name,fn){try{await fn();console.log('PASS '+name);passed++}catch(e){console.log('FAIL '+name+' — '+e.message);failed++}}
async function denied(fn){await assert.rejects(fn,e=>e.code==='42501')}
async function connect(role,uid){const x=new Client(config);await x.connect();if(role)await x.query('set role '+role);if(uid)await x.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);return x}
async function migrate(file,stub=false){let sql=fs.readFileSync(path+'/'+file,'utf8');if(stub)sql=sql.replace(/^create extension if not exists pg_(net|cron)[^;]*;/gm,'-- cloud extension substituted by inert staging shim');try{await q('begin');await q(sql);await q('commit');console.log('APPLIED '+file+(stub?' (cloud extension declaration shimmed)':''));}catch(e){await q('rollback');throw new Error(file+': '+e.message+' at position '+e.position)}}
async function job(key, options={}){let {user=A,automatic=false,category='reminder',payload={title:key},due='-1 minute',next='-1 minute'}=options;return val("insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at) values($1,$2,$3,$4,$5,now()+$6::interval,now()+$7::interval) returning id",[user,key,payload,category,automatic,due,next],worker)}
async function claim(id,db=worker){return rows('select id,status,attempts from claim_notification_job($1)',[id],db)}
async function status(id){return val('select status from notification_jobs where id=$1',[id],worker)}
async function pref(automatic=true,categories={},limit=50,start='00:00',end='00:00',blocked=[]){await q("insert into notification_preferences(user_id,automatic_enabled,categories,daily_limit,quiet_start,quiet_end,blocked_topics) values($1,$2,$3,$4,$5,$6,$7) on conflict(user_id) do update set automatic_enabled=excluded.automatic_enabled,categories=excluded.categories,daily_limit=excluded.daily_limit,quiet_start=excluded.quiet_start,quiet_end=excluded.quiet_end,blocked_topics=excluded.blocked_topics",[A,automatic,categories,limit,start,end,blocked],worker)}
async function stop(ids=[],sids=[],category=null,all=false,automatic=false,user=A){return val('select stop_notification_jobs($1,$2,$3,$4,$5,$6)',[user,ids,sids,category,all,automatic],worker)}
(async()=>{
start(); c=await connect(); console.log('ENGINE '+await val('select version()'));
await q(`
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth; create schema extensions; create schema storage; create schema cron; create schema vault; create schema net;
create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key,bucket_id text,name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$select (string_to_array(name,'/'))[1:greatest(array_length(string_to_array(name,'/'),1)-1,0)]$$;
create table cron.job(jobid bigserial primary key,jobname text unique,schedule text,command text);
create function cron.schedule(n text,s text,c text) returns bigint language sql as $$insert into cron.job(jobname,schedule,command) values(n,s,c) on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command returning jobid$$;
create function cron.unschedule(n text) returns boolean language sql as $$with d as(delete from cron.job where jobname=n returning 1) select exists(select 1 from d)$$;
create table vault.decrypted_secrets(name text,decrypted_secret text);
create table net._http_response(id bigint,status_code int,content text,error_msg text);
grant usage on schema public,auth,extensions,storage to anon,authenticated,service_role;
grant execute on function auth.uid() to anon,authenticated,service_role;
alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;
alter default privileges in schema public grant usage,select on sequences to anon,authenticated,service_role;
`);
const files=fs.readdirSync(path).sort();
for(const f of files.filter(x=>parseInt(x)<33))await migrate(f,/^001[59]/.test(f));
await q('insert into auth.users(id,email) values($1,$2),($3,$4)',[A,'staging-a@example.invalid',B,'staging-b@example.invalid']);
await q("insert into library_items(id,user_id,type,title,creator,status,progress,accessed_at) values($1,$2,'book','The 48 Laws of Power','Robert Greene','in_progress',24,now()),($3,$2,'book','Completed book',null,'completed',100,now()),($4,$5,'book','The 48 Laws of Power','Private other user','in_progress',20,now())",[L,A,L2,LB,B]);
await q("insert into annotations(user_id,library_item_id,kind,title,body) values($1,$2,'note','Influence strategy','Avoid outshining your superior'),($3,$4,'note','Influence strategy','Secret other user')",[A,L,B,LB]);
await q("insert into annotations(user_id,library_item_id,kind,title,body) values($1,$2,'note','Cross-account annotation','Should never return')",[A,LB]);
await q("insert into skill_invocations(id,user_id,skill,side_effect,status) values($1,$2,'library','read','success')",[R,A]);
await q("insert into assistant_schedules(id,user_id,name,action_type,recurrence,run_at,next_run_at) values($1,$2,'Synthetic reminder','notify','once',now()-interval '1 minute',now()-interval '1 minute'),($3,$4,'Other reminder','notify','once',now()-interval '1 minute',now()-interval '1 minute')",[S,A,SB,B]);
await q("insert into device_tokens(id,user_id,channel_type,token) values($1,$2,'fcm','synthetic-token')",[D,A]);
for(const f of files.filter(x=>parseInt(x)>=33 && parseInt(x)<40))await migrate(f);
auth=await connect('authenticated',A);anon=await connect('anon');worker=await connect('service_role');worker2=await connect('service_role');
await test('0033 preserves existing successful receipt and nullable new columns',async()=>{let r=(await rows('select status,request_id,failure_category from skill_invocations where id=$1',[R],auth))[0];assert.deepEqual(r,{status:'success',request_id:null,failure_category:null})});
await test('0033 service receipt correlation can be written/read',async()=>{await q("update skill_invocations set request_id=$2,failure_category='tool_bug' where id=$1",[R,S],worker);assert.equal(await val('select request_id from skill_invocations where id=$1',[R],auth),S)});
await test('0033 request index exists',async()=>assert.equal(await val("select count(*)::int from pg_indexes where indexname='skill_invocations_request_idx'"),1));
await test('0034 preserves existing device and initializes armed occurrences',async()=>assert.deepEqual(await val('select armed_occurrences from device_tokens where id=$1',[D],auth),[]));
await test('0035 real pg_trgm extension installed',async()=>assert.equal(await val("select extname from pg_extension where extname='pg_trgm'"),'pg_trgm'));
const search=(term,type=null,stat=null,reading=false,db=auth)=>rows('select * from assistant_search_library($1,$2,$3,$4)',[term,type,stat,reading],db);
const knowledge=(term,kind=null,db=auth)=>rows('select * from assistant_search_knowledge($1,$2,20)',[term,kind],db);
await test('reading list returns old in-progress book, not completed or other user',async()=>assert.deepEqual((await search(null,'book',null,true)).map(x=>x.id),[L]));
await test('partial title',async()=>assert.equal((await search('48 law pow'))[0].id,L));
await test('typo and reordered title',async()=>assert.equal((await search('pwer 48 laws'))[0].id,L));
await test('adjacent transposition',async()=>assert.equal((await search('pwoer 48 laws'))[0].id,L));
await test('unrelated number does not match',async()=>assert.equal((await search('49 laws power')).length,0));
await test('case and punctuation',async()=>assert.equal((await search('POWER: LAWS 48'))[0].id,L));
await test('creator search',async()=>assert.equal((await search('Robert Greene'))[0].id,L));
await test('type filter distinguishes empty result',async()=>assert.equal((await search(null,'podcast')).length,0));
await test('unmatched title returns empty not unrelated items',async()=>assert.equal((await search('zebra xylophone')).length,0));
await test('knowledge typo in body',async()=>assert.match((await knowledge('outshinng superior'))[0].body,/outshining/));
await test('knowledge search excludes cross-account annotation and other user',async()=>{let r=await knowledge(null);assert.equal(r.length,1);assert.equal(r[0].body,'Avoid outshining your superior')});
await test('anonymous cannot search library',async()=>denied(()=>search(null,null,null,false,anon)));
await test('anonymous cannot search knowledge',async()=>denied(()=>knowledge(null,null,anon)));
await test('other user cannot see own account library records',async()=>{const other=await connect('authenticated',B);try{assert.deepEqual((await search(null,null,null,false,other)).map(x=>x.id),[LB])}finally{await other.end()}});
await test('authenticated cannot call queue or claim service-only RPCs',async()=>{await denied(()=>claim(S,auth));await denied(()=>q("select * from queue_schedule_notification($1,now(),null,'{}')",[S],auth))});
await test('authenticated cannot call stop RPCs',async()=>{await denied(()=>q('select stop_notification_jobs($1,$2,$3,null,true,false)',[A,[],[]],auth));await denied(()=>q("select stop_notification_topic($1,'sports')",[A],auth))});
const j=await job('owned');const jb=await job('other',{user:B});
await test('RLS owner sees own queue, never other account',async()=>assert.deepEqual((await rows('select id from notification_jobs',[],auth)).map(x=>x.id),[j]));
await test('RLS blocks unauthorized job insertion and mutation',async()=>{await denied(()=>q("insert into notification_jobs(user_id,occurrence_key,payload,category,due_at,next_attempt_at) values($1,'bad','{}','reminder',now(),now())",[A],auth));assert.equal((await q("update notification_jobs set status='sent' where id=$1",[j],auth)).rowCount,0)});
await test('unique occurrence prevents duplicate jobs',async()=>assert.rejects(()=>job('owned'),e=>e.code==='23505'));
await test('two concurrent workers claim one job only once',async()=>{let r=await Promise.all([claim(j),claim(j,worker2)]);assert.equal(r.flat().length,1);assert.equal(r.flat()[0].attempts,1);assert.equal(await status(j),'sending')});
await test('future job not claimable',async()=>{let x=await job('future',{due:'1 hour',next:'1 hour'});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'scheduled')});
await test('due time blocks early claim even if next attempt is already due',async()=>{let x=await job('future-early-retry',{due:'1 hour',next:'-1 minute'});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'scheduled')});
await test('stale job becomes failed with reason',async()=>{let x=await job('expired',{due:'-25 hours'});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'failed');assert.match(await val('select reason from notification_jobs where id=$1',[x]),/Expired/)});
await test('automatic preferences disable only automatic claim; explicit still works',async()=>{await pref(false);let x=await job('auto-disabled',{automatic:true}),y=await job('explicit');assert.equal((await claim(x)).length,0);assert.equal(await status(x),'suppressed');assert.equal((await claim(y)).length,1)});
await test('automatic per-category preference',async()=>{await pref(true,{sports:false});let x=await job('cat-disabled',{automatic:true,category:'sports'});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'suppressed')});
await test('automatic blocked topic',async()=>{await pref(true,{},50,'00:00','00:00',['cricket']);let x=await job('topic',{automatic:true,payload:{title:'Cricket match'}});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'suppressed')});
await test('quiet hours using Asia/Kolkata even under UTC session',async()=>{await q("set timezone='UTC'",[],worker);let clock=await val("select to_char((now() at time zone 'Asia/Kolkata')-interval '1 minute','HH24:MI:SS')");let end=await val("select to_char((now() at time zone 'Asia/Kolkata')+interval '1 minute','HH24:MI:SS')");await pref(true,{},50,clock,end);let x=await job('quiet',{automatic:true});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'suppressed')});
await test('midnight-spanning quiet hours respect Kolkata local clock',async()=>{let t=await val("select extract(hour from now() at time zone 'Asia/Kolkata')::int");let start=t<12?'23:59':'12:00',end=t<12?'12:00':'00:00';await pref(true,{},50,start,end);let x=await job('quiet-wrap',{automatic:true});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'suppressed')});
await test('daily limit 0 suppresses automatic job',async()=>{await pref(true,{},0);let x=await job('limit-zero',{automatic:true});assert.equal((await claim(x)).length,0);assert.equal(await status(x),'suppressed')});
await test('concurrent jobs cannot overshoot automatic daily limit',async()=>{await pref(true,{},1);let x=await job('limit-a',{automatic:true}),y=await job('limit-b',{automatic:true});let result=(await Promise.all([claim(x),claim(y,worker2)])).flat();assert.equal(result.length,1);assert.deepEqual([await status(x),await status(y)].sort(),['sending','suppressed'])});
await test('automatic daily limit resets at IST midnight not UTC midnight',async()=>{await pref(true,{},1);await q("update notification_jobs set updated_at=(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')-interval '1 second' where user_id=$1 and automatic and status in ('sent','sending','uncertain')",[A],worker);let x=await job('after-midnight',{automatic:true}),y=await job('after-midnight-second',{automatic:true});assert.equal((await claim(x)).length,1);assert.equal((await claim(y)).length,0);assert.equal(await status(y),'suppressed')});
await test('future schedule cannot be queued early or advanced',async()=>{const future=await val("insert into assistant_schedules(user_id,name,action_type,recurrence,run_at,next_run_at) values($1,'Future reminder','notify','once',now()+interval '1 hour',now()+interval '1 hour') returning id",[A],worker);const due=await val('select next_run_at::text from assistant_schedules where id=$1',[future],worker);assert.equal((await rows('select * from queue_schedule_notification($1,$2,null,$3)',[future,due,{title:'Future reminder',scheduleId:future}],worker)).length,0);assert.equal(await val('select enabled from assistant_schedules where id=$1',[future],worker),true)});
await test('queue transaction materializes only one occurrence under two workers',async()=>{let due=await val('select next_run_at::text from assistant_schedules where id=$1',[S]);let sql='select * from queue_schedule_notification($1,$2,null,$3)';let p=[S,due,{title:'Synthetic reminder',scheduleId:S}];let results=(await Promise.all([rows(sql,p,worker),rows(sql,p,worker2)])).flat();assert.equal(results.length,1);assert.equal(await val('select count(*)::int from notification_jobs where occurrence_key like $1',[S+':%']),1);let s=(await rows('select enabled,next_run_at,last_run_at from assistant_schedules where id=$1',[S]))[0];assert.equal(s.enabled,false);assert.equal(s.next_run_at,null);assert.equal(s.last_run_at.toISOString(),new Date(due).toISOString());assert.match(results[0].occurrence_key,/Z$/)});
await test('cancelling schedule cancels queued occurrence and preserves other user',async()=>{assert.equal(await stop([], [S]),1);assert.equal(await val('select status from notification_jobs where occurrence_key like $1',[S+':%']),'cancelled');assert.equal(await status(jb),'scheduled')});
await test('stop direct id does not affect other user even with other id supplied',async()=>{let x=await job('cancel-id');assert.equal(await stop([x,jb]),1);assert.equal(await status(x),'cancelled');assert.equal(await status(jb),'scheduled');assert.equal((await claim(x)).length,0)});
await test('stop category disables category and cancels pending category',async()=>{let x=await job('category-stop',{automatic:true,category:'sports'});await stop([],[],'sports');assert.equal(await status(x),'cancelled');assert.equal(await val("select categories->>'sports' from notification_preferences where user_id=$1",[A]),'false')});
await test('stop topic updates existing interests and cancels matching pending automatic jobs',async()=>{await q("insert into interests(user_id,entity,notify) values($1,'Synthetic cricket','push')",[A],worker);let x=await job('topic-stop',{automatic:true,payload:{title:'Synthetic cricket update'}});await q("select stop_notification_topic($1,'cricket')",[A],worker);assert.equal(await status(x),'cancelled');assert.equal(await val("select notify from interests where user_id=$1 and entity='Synthetic cricket'",[A]),'none')});
await test('stop all cancels schedules and jobs but leaves other user intact',async()=>{let x=await job('stop-all');await stop([],[],null,true);assert.equal(await status(x),'cancelled');assert.equal(await status(jb),'scheduled');assert.equal(await val('select enabled from assistant_schedules where id=$1',[SB]),true);assert.equal(await val('select automatic_enabled from notification_preferences where user_id=$1',[A]),false)});
await test('notification delivery ownership and uniqueness',async()=>{await assert.rejects(()=>q("insert into notification_deliveries(job_id,device_id,status) values($1,$2,'sent')",[jb,D],worker),e=>e.code==='23503');await q("insert into notification_deliveries(job_id,device_id,status) values($1,$2,'failed')",[j,D],worker);assert.deepEqual((await rows('select job_id from notification_deliveries',[],auth)).map(r=>r.job_id),[j]);await assert.rejects(()=>q("insert into notification_deliveries(job_id,device_id,status) values($1,$2,'sent')",[j,D],worker),e=>e.code==='23505')});
await test('job status check rejects unsupported state',async()=>assert.rejects(()=>q("update notification_jobs set status='unknown-status' where id=$1",[j],worker),e=>e.code==='23514'));
await test('notification preference constraint rejects invalid daily limit',async()=>assert.rejects(()=>pref(true,{},51),e=>e.code==='23514'));
// Database hardening regressions (all records below are synthetic).
const integrity=async(fn,code='23503')=>assert.rejects(fn,e=>e.code===code);
await test('0036 preserves historical bad links for review, never reassigns them',async()=>assert.equal(await val('select count(*)::int from annotations where user_id=$1 and library_item_id=$2',[A,LB]),1));
await test('0036 prevents new cross-owner annotation',async()=>integrity(()=>q("insert into annotations(user_id,library_item_id,kind,body) values($1,$2,'note','bad')",[A,LB],auth)));
let annotation;
await test('0036 allows valid same-owner annotation',async()=>{annotation=await val("insert into annotations(user_id,library_item_id,kind,body) values($1,$2,'note','valid') returning id",[A,L],auth);assert.ok(annotation)});
await test('0036 blocks changing an annotation to another owner item',async()=>integrity(()=>q('update annotations set library_item_id=$2 where id=$1',[annotation,LB],auth)));
await test('0036 blocks service owner reassignments',async()=>integrity(()=>q('update library_items set user_id=$2 where id=$1',[L,B],worker),'23514'));
const collection=await val("insert into collections(user_id,name) values($1,'Synthetic') returning id",[A],auth);
await test('0036 rejects cross-owner junction inserts',async()=>integrity(()=>q('insert into collection_items(collection_id,library_item_id) values($1,$2)',[collection,LB],auth)));
await test('0036 permits same-owner junction inserts',async()=>assert.equal((await q('insert into collection_items(collection_id,library_item_id) values($1,$2)',[collection,L],auth)).rowCount,1));
const tagB=await val("insert into tags(user_id,name) values($1,'Other tag') returning id",[B],worker);
await test('0036 blocks cross-owner tag junction',async()=>integrity(()=>q('insert into annotation_tags(annotation_id,tag_id) values($1,$2)',[annotation,tagB],worker)));
const task=await val("insert into tasks(user_id,title) values($1,'Task') returning id",[A],auth);
await test('0036 blocks cross-owner task tags',async()=>integrity(()=>q('insert into task_tags(task_id,tag_id) values($1,$2)',[task,tagB],worker)));
const acc1=await val("insert into gmail_accounts(user_id,email) values($1,'first@example.invalid') returning id",[A]),acc2=await val("insert into gmail_accounts(user_id,email) values($1,'second@example.invalid') returning id",[A]);
const email=await val("insert into email_messages(user_id,gmail_account_id,gmail_message_id) values($1,$2,'synthetic') returning id",[A,acc1]);
const label=await val("insert into email_labels(user_id,gmail_account_id,gmail_label_id) values($1,$2,'synthetic') returning id",[A,acc2]);
await test('0036 rejects Gmail labels from another mailbox even for same user',async()=>integrity(()=>q('insert into email_message_labels(email_message_id,email_label_id) values($1,$2)',[email,label],worker)));
await test('0036 rejects mailbox reassignment of existing email',async()=>integrity(()=>q('update email_messages set gmail_account_id=$2 where id=$1',[email,acc2],worker),'23514'));
await test('0036 rejects incorrect library subtype',async()=>integrity(()=>q('insert into note_details(library_item_id) values($1)',[L],auth),'23514'));
await test('0036 rejects changing library type',async()=>integrity(()=>q("update library_items set type='note' where id=$1",[L],auth),'23514'));
const plan=await val("insert into agent_plans(user_id,request) values($1,'synthetic') returning id",[A],auth);
await test('0036 prevents nonexistent plan step receipt',async()=>integrity(()=>q("insert into agent_plan_steps(plan_id,user_id,step_key,goal,capability,invocation_id) values($1,$2,'s1','goal','library',$3)",[plan,A,SB],auth)));
const receiptB=await val("insert into skill_invocations(user_id,skill,side_effect,status) values($1,'read','read','success') returning id",[B],worker);
await test('0036 rejects cross-owner plan step receipt',async()=>integrity(()=>q("insert into agent_plan_steps(plan_id,user_id,step_key,goal,capability,invocation_id) values($1,$2,'s1','goal','library',$3)",[plan,A,receiptB],worker)));
await test('0036 valid plan step receipt works',async()=>assert.equal((await q("insert into agent_plan_steps(plan_id,user_id,step_key,goal,capability,invocation_id) values($1,$2,'s1','goal','library',$3)",[plan,A,R],auth)).rowCount,1));
await test('0036 legacy health RPC privileges removed (no health content accessed)',async()=>{for(const role of ['authenticated','anon','service_role'])assert.equal(await val("select has_function_privilege($1,'public.assistant_read_health(uuid)','EXECUTE')",[role]),false)});
const createLibrary=(item,details={},db=auth)=>val('select mypro_create_library_item($1,$2)',[item,details],db);
const patchLibrary=(id,item,details=null,at=null,db=auth)=>val('select mypro_patch_library_item($1,$2,$3,$4)',[id,item,details,at],db);
let atomicBook;
await test('0038 creates base and subtype in one transaction',async()=>{atomicBook=await createLibrary({type:'book',title:'Atomic staging book',progress:10},{total_pages:100,current_page:10});assert.equal(await val('select current_page from book_details where library_item_id=$1',[atomicBook],auth),10);assert.equal(await val('select progress from library_items where id=$1',[atomicBook],auth),10);await q("update book_details set position_updated_at='2026-12-23T00:00:00Z' where library_item_id=$1",[atomicBook],worker)});
await test('0038 creates every subtype using defaults',async()=>{for(const [type,table] of [['podcast','podcast_details'],['article','article_details'],['note','note_details']]){let id=await createLibrary({type,title:type});assert.equal(await val('select count(*)::int from '+table+' where library_item_id=$1',[id],auth),1)}});
await test('0038 invalid detail rolls back base insert',async()=>{await integrity(()=>createLibrary({type:'book',title:'Failed atomic book'},{body:'wrong subtype'}),'22023');assert.equal(await val("select count(*)::int from library_items where title='Failed atomic book'"),0)});
await test('0038 valid new progress and detail persist together',async()=>{await patchLibrary(atomicBook,{progress:60},{current_page:60},'2026-12-24T11:00:00Z');assert.deepEqual((await rows('select progress,current_page from library_items join book_details on id=library_item_id where id=$1',[atomicBook],auth))[0],{progress:60,current_page:60})});
await test('0038 ignores late offline position across midnight but preserves other edits',async()=>{await patchLibrary(atomicBook,{progress:20,title:'Renamed'},{current_page:20},'2026-12-23T23:00:00+05:30');assert.deepEqual((await rows('select progress,current_page,title from library_items join book_details on id=library_item_id where id=$1',[atomicBook],auth))[0],{progress:60,current_page:60,title:'Renamed'})});
await test('0038 invalid base rolls back subtype update',async()=>{await integrity(()=>patchLibrary(atomicBook,{progress:200},{current_page:99},'2026-12-24T12:00:00Z'),'23514');assert.equal(await val('select current_page from book_details where library_item_id=$1',[atomicBook],auth),60)});
await test('0038 other user cannot modify library item',async()=>integrity(()=>patchLibrary(LB,{title:'Wrong owner'}),'42501'));
await test('0038 anon and service role cannot use user RPC',async()=>{for (const db of [anon,worker]) await denied(()=>createLibrary({type:'book',title:'No access'},{},db))});
await test('0038 does not overwrite manually entered progress',async()=>{await patchLibrary(atomicBook,{progress:70});assert.equal(await val('select progress from library_items where id=$1',[atomicBook],auth),70);assert.equal(await val('select current_page from book_details where library_item_id=$1',[atomicBook],auth),60)});
const convo=await val("insert into assistant_conversations(user_id,title) values($1,'Synthetic old chat') returning id",[A]);
const message=await val("insert into assistant_messages(user_id,conversation_id,role,content,created_at) values($1,$2,'user','Preserved message',now()-interval '400 days') returning id",[A,convo]);
const notice=await val("insert into notifications(user_id,title,created_at) values($1,'Unread alert',now()-interval '400 days') returning id",[A]);
const audit=await val("insert into audit_log(user_id,actor,action,created_at) values($1,'user','synthetic',now()-interval '400 days') returning id",[A]);
const oldJob=await job('retired-old'), uncertain=await job('uncertain-old'), blockedJob=await job('terminal-with-uncertain-device');
await q("update notification_jobs set status='sent',updated_at=now()-interval '190 days',notification_id=$2 where id=$1",[oldJob,notice],worker);
await q("update notification_jobs set status='uncertain',updated_at=now()-interval '190 days' where id=$1",[uncertain],worker);
await q("update notification_jobs set status='failed',updated_at=now()-interval '190 days' where id=$1",[blockedJob],worker);
await q("insert into notification_deliveries(job_id,device_id,status) values($1,$4,'sent'),($2,$4,'uncertain'),($3,$4,'uncertain')",[oldJob,uncertain,blockedJob,D],worker);
const oldPlan=await val("insert into agent_plans(user_id,request,status,completed_at) values($1,'completed old plan','completed',now()-interval '190 days') returning id",[A]);
const queuedPlan=await val("insert into agent_plans(user_id,request,status,completed_at) values($1,'queued plan','failed',now()-interval '190 days') returning id",[A]);
await q("insert into agent_plan_steps(plan_id,user_id,step_key,goal,capability,status) values($1,$3,'done','goal','library','verified'),($2,$3,'queued','goal','email','queued')",[oldPlan,queuedPlan,A]);
const oldRead=await val("insert into skill_invocations(user_id,skill,side_effect,status,args,result,created_at) values($1,'read','read','success','{\"query\":\"synthetic\"}','{\"found\":true}',now()-interval '190 days') returning id",[A]);
const oldWrite=await val("insert into skill_invocations(user_id,skill,side_effect,status,args,created_at) values($1,'write','write','success','{\"value\":1}',now()-interval '190 days') returning id",[A]);
const rejected=await val("insert into pending_actions(user_id,skill,state,args,resolved_at) values($1,'mail','rejected','{\"body\":\"synthetic\"}',now()-interval '100 days') returning id",[A]);
const approved=await val("insert into pending_actions(user_id,skill,state,args,resolved_at) values($1,'mail','approved','{\"body\":\"keep\"}',now()-interval '100 days') returning id",[A]);
const pending=await val("insert into pending_actions(user_id,skill,state,args,expires_at) values($1,'mail','pending','{\"body\":\"keep\"}',now()-interval '100 days') returning id",[A]);
await test('0037 replaces old cron without enabling new destructive job',async()=>{assert.equal(await val("select count(*)::int from cron.job where jobname='mypro-retention'"),1);assert.equal(await val("select count(*)::int from cron.job where command like '%mypro_compact_technical_history%'"),0)});
await test('0037 existing retention preserves old chat, unread notice, receipts and audit',async()=>{await q('select prune_old_history()');for(const [table,id] of [['assistant_messages',message],['notifications',notice],['audit_log',audit],['skill_invocations',oldRead]])assert.equal(await val('select count(*)::int from '+table+' where id=$1',[id]),1)});
await test('0037 preview is owner-only and non-mutating by default',async()=>{const p=await val('select mypro_compact_technical_history()');assert.equal(p.mode,'preview');assert.equal(p.terminal_job_payloads,1);assert.equal(p.resolved_plans,1);assert.equal(p.rejected_or_expired_action_payloads,1);assert.equal(p.old_read_receipt_payloads,1);assert.notDeepEqual(await val('select payload from notification_jobs where id=$1',[oldJob]),{retired:true});for(const db of [auth,anon,worker])await denied(()=>q('select mypro_compact_technical_history(true,500)',[],db))});
const jobBefore=(await rows('select occurrence_key,updated_at,notification_id,status from notification_jobs where id=$1',[oldJob]))[0];
await test('0037 opt-in synthetic compaction keeps dedupe key, notification link and timestamp',async()=>{const p=await val('select mypro_compact_technical_history(true,500)');assert.equal(p.terminal_job_payloads,1);assert.equal(p.terminal_delivery_rows,1);assert.equal(p.resolved_plans,1);assert.equal(p.old_read_receipt_payloads,1);assert.deepEqual(await val('select payload from notification_jobs where id=$1',[oldJob]),{retired:true});assert.deepEqual((await rows('select occurrence_key,updated_at,notification_id,status from notification_jobs where id=$1',[oldJob]))[0],jobBefore);await integrity(()=>job('retired-old'),'23505')});
await test('0037 preserves uncertain jobs and device deliveries, even if parent terminal',async()=>{for(const id of [uncertain,blockedJob]){assert.notDeepEqual(await val('select payload from notification_jobs where id=$1',[id]),{retired:true});assert.equal(await val("select count(*)::int from notification_deliveries where job_id=$1 and status='uncertain'",[id]),1)}});
await test('0037 keeps queued plan and pending/approved actions, compacts rejected only',async()=>{assert.equal(await val('select count(*)::int from agent_plans where id=$1',[queuedPlan]),1);assert.deepEqual(await val('select args from pending_actions where id=$1',[rejected]),{});for(const id of [approved,pending])assert.deepEqual(await val('select args from pending_actions where id=$1',[id]),{body:'keep'})});
await test('0037 read receipt metadata survives, write receipt unchanged; repeat safe',async()=>{assert.deepEqual(await val('select args from skill_invocations where id=$1',[oldRead]),{});assert.deepEqual(await val('select args from skill_invocations where id=$1',[oldWrite]),{value:1});let p=await val('select mypro_compact_technical_history(true,500)');for(const [key,value] of Object.entries(p))if(key!=='mode')assert.equal(value,0)});
// 0039: service-role, retry, revision and row-lock guarantees.
await test('0039 idempotent create and atomic weekly days',async()=>{
  const id='00000000-0000-4000-8000-000000000039';
  const body={name:'Synthetic weekly',action_type:'chat_message',action_payload:{prompt:'test'},channel:'push',recurrence:'weekly',time_of_day:'08:00',timezone:'Asia/Calcutta',enabled:true,requires_confirmation:false};
  const sql=`select save_schedule_v2($1,$2,$3,$4,now()+interval '1 hour',$5)`;
  const results=await Promise.all([val(sql,[A,id,body,[1,3,5],true],worker),val(sql,[A,id,body,[1,3,5],true],worker2)]);
  assert.deepEqual(results,[id,id]);
  assert.equal(await val('select count(*)::int from assistant_schedules where id=$1',[id]),1);
  assert.equal(await val('select count(*)::int from assistant_schedule_days where schedule_id=$1',[id]),3);
  await denied(()=>val(sql,[A,id,body,[1],true],auth));
  const rev=await val('select revision from assistant_schedules where id=$1',[id]);
  await val(sql,[A,id,{...body,name:'Edited'},[2],false],worker);
  assert.notEqual(await val('select revision from assistant_schedules where id=$1',[id]),rev);
  assert.equal(await val('select count(*)::int from assistant_schedule_days where schedule_id=$1',[id]),1);
});
await test('0039 claim writes a durable journal and rejects stale/duplicate claims',async()=>{
  const id=await val("insert into assistant_schedules(user_id,name,action_type,recurrence,run_at,next_run_at) values($1,'synthetic run','chat_message','once',now()-interval '1 minute',now()-interval '1 minute') returning id",[A],worker);
  const data=(await rows('select revision,next_run_at::text due from assistant_schedules where id=$1',[id],worker))[0];
  const sql='select claim_schedule_run_v2($1,$2,$3,null,1)';
  const res=await Promise.all([val(sql,[id,data.revision,data.due],worker),val(sql,[id,data.revision,data.due],worker2)]);
  assert.equal(res.filter(Boolean).length,1);
  assert.equal(await val('select status from schedule_runs where schedule_id=$1',[id]),'running');
  assert.equal(await val('select enabled from assistant_schedules where id=$1',[id]),false);
  await assert.rejects(()=>val('select delete_schedule_v2($1,$2)',[A,id],worker),/already running/);
  assert.equal(await val("select finish_schedule_run_v2($1,$2,'uncertain','interrupted',null,null,1)",[res.find(Boolean),data.revision],worker),true);
  assert.equal(await val('select status from schedule_runs where schedule_id=$1',[id]),'uncertain');
});
await test('0039 queued reminder edit cancels delivery and rejects stale revision',async()=>{
  const id=await val("insert into assistant_schedules(user_id,name,action_type,recurrence,run_at,next_run_at) values($1,'synthetic reminder v2','notify','once',now()-interval '1 minute',now()-interval '1 minute') returning id",[A],worker);
  const data=(await rows('select revision,next_run_at::text due from assistant_schedules where id=$1',[id],worker))[0];
  const sql='select * from queue_schedule_notification_v2($1,$2,$3,null,$4)';
  const params=[id,data.revision,data.due,{title:'Reminder',scheduleId:id}];
  const jobs=(await Promise.all([rows(sql,params,worker),rows(sql,params,worker2)])).flat();
  assert.equal(jobs.length,1);
  assert.equal(await val('select delete_schedule_v2($1,$2)',[A,id],worker),true);
  assert.equal(await status(jobs[0].id),'cancelled');
  assert.equal((await claim(jobs[0].id)).length,0);
  assert.equal((await rows(sql,params,worker)).length,0);
});
await test('catalog all public application tables retain PK/RLS',async()=>{assert.equal(await val("select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and (not c.relrowsecurity or not exists(select 1 from pg_constraint p where p.conrelid=c.oid and p.contype='p'))"),0)});

await test('0038 simultaneous loose notes share a single generated notebook',async()=>{const other=await connect('authenticated',A);try{const ids=await Promise.all([val('select mypro_save_loose_note($1)',[{body:'first'}],auth),val('select mypro_save_loose_note($1)',[{body:'second'}],other)]);assert.notEqual(ids[0],ids[1]);assert.equal(await val("select count(*)::int from library_items where user_id=$1 and title='Notes with MyPro'",[A]),1);assert.equal(await val('select count(distinct library_item_id)::int from annotations where id=any($1::uuid[])',[ids]),1)}finally{await other.end()}});
await test('0038 ambiguous duplicate historical notebooks do not receive a guessed note',async()=>{await createLibrary({type:'note',title:'Notes with MyPro'});await integrity(()=>val('select mypro_save_loose_note($1)',[{body:'do not guess'}],auth),'22023');assert.equal(await val("select count(*)::int from annotations where body='do not guess'"),0)});
await test('0038 concurrent newer and older progress writes cannot rewind',async()=>{const other=await connect('authenticated',A);try{await Promise.all([patchLibrary(atomicBook,{progress:90},{current_page:90},'2026-12-25T12:00:00Z'),patchLibrary(atomicBook,{progress:40},{current_page:40},'2026-12-25T10:00:00Z',other)]);assert.deepEqual((await rows('select progress,current_page from library_items join book_details on id=library_item_id where id=$1',[atomicBook],auth))[0],{progress:90,current_page:90})}finally{await other.end()}});
await test('read-only production audit executes and identifies deliberate existing owner mismatch',async()=>{const sql=fs.readFileSync(join(__dirname,'..','audit','database_health.sql'),'utf8');const res=await q(sql);const report=res.flatMap(r=>r.rows).find(r=>r.mypro_database_health).mypro_database_health;assert.equal(report.public_table_count,73);assert.equal(report.public_tables_with_pk,73);assert.equal(report.public_tables_with_rls,73);assert.equal(report.exact_duplicate_index_candidates.length,0);assert.ok(report.ownership_mismatch_counts.some(x=>x.relationship.startsWith('annotations.library_item_id')&&x.mismatches===1));console.log('CATALOG '+JSON.stringify({tables:report.public_table_count,indexes:report.public_index_count,fks:report.public_fk_count,duplicates:report.exact_duplicate_index_candidates.length}))});
await test('split read-only audit reports are equivalent to complete production audit',async()=>{const run=async(file)=>{const res=await q(fs.readFileSync(join(__dirname,'..','audit',file),'utf8'));return res.flatMap(r=>r.rows).find(r=>r.mypro_database_health).mypro_database_health};const full=await run('database_health.sql');const split={};for(const name of ['01_schema_and_size.sql','02_ownership_integrity.sql','03_duplicates_library_storage.sql','04_retention_and_usage.sql'])Object.assign(split,await run(name));assert.deepEqual(Object.keys(split).sort(),Object.keys(full).sort());for(const key of Object.keys(full)){if(['observed_at_utc','database_bytes','database_table_sizes'].includes(key))continue;const normalize=v=>Array.isArray(v)?v.map(x=>JSON.stringify(x)).sort():v;assert.deepEqual(normalize(split[key]),normalize(full[key]),key)}});
console.log('TOTAL '+passed+' PASS '+failed+' FAIL');process.exitCode=failed?1:0;
})().catch(e=>{console.error('FATAL',e);process.exitCode=2}).finally(async()=>{for(const x of [auth,anon,worker,worker2,c])if(x)await x.end();shutdown()});
