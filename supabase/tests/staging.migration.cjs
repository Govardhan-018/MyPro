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
for(const f of files.filter(x=>parseInt(x)>=33))await migrate(f);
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
await test('notification delivery ownership and uniqueness',async()=>{await q("insert into notification_deliveries(job_id,device_id,status) values($1,$2,'failed'),($3,$2,'sent')",[j,D,jb],worker);assert.deepEqual((await rows('select job_id from notification_deliveries',[],auth)).map(r=>r.job_id),[j]);await assert.rejects(()=>q("insert into notification_deliveries(job_id,device_id,status) values($1,$2,'sent')",[j,D],worker),e=>e.code==='23505')});
await test('job status check rejects unsupported state',async()=>assert.rejects(()=>q("update notification_jobs set status='unknown-status' where id=$1",[j],worker),e=>e.code==='23514'));
await test('notification preference constraint rejects invalid daily limit',async()=>assert.rejects(()=>pref(true,{},51),e=>e.code==='23514'));
console.log('TOTAL '+passed+' PASS '+failed+' FAIL');process.exitCode=failed?1:0;
})().catch(e=>{console.error('FATAL',e);process.exitCode=2}).finally(async()=>{for(const x of [auth,anon,worker,worker2,c])if(x)await x.end();shutdown()});
