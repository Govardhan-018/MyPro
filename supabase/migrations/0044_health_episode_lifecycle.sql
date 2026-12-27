-- Health-only, additive repair. Run after 0040; no original medical fields are removed.
-- A private durable snapshot is made and verified before any schema changes.
begin;
set local timezone = 'UTC';
lock table public.health_episodes, public.health_records, public.health_symptoms,
  public.health_medications, public.health_documents in access exclusive mode;
create schema if not exists mypro_health_backup;
revoke all on schema mypro_health_backup from public,anon,authenticated,service_role;
create table if not exists mypro_health_backup.episode_0044 (
  backup_hash text primary key, backed_up_at timestamptz not null default now(), payload jsonb not null
);
alter table mypro_health_backup.episode_0044 enable row level security;
revoke all on mypro_health_backup.episode_0044 from public,anon,authenticated,service_role;
create temporary table health_0044_original on commit drop as
select jsonb_build_object(
 'health_episodes', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_episodes r),'[]'::jsonb),
 'health_records', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_records r),'[]'::jsonb),
 'health_symptoms', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_symptoms r),'[]'::jsonb),
 'health_medications', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_medications r),'[]'::jsonb),
 'health_documents', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_documents r),'[]'::jsonb)
) payload;
insert into mypro_health_backup.episode_0044(backup_hash,payload)
select md5(payload::text),payload from health_0044_original on conflict do nothing;
do $$begin
 if not exists(select 1 from mypro_health_backup.episode_0044 b join health_0044_original o on b.payload=o.payload and b.backup_hash=md5(o.payload::text)) then
  raise exception 'Health backup verification failed';
 end if;
end$$;

alter table public.health_episodes add column title text, add column recovery_note text,
 add column previous_episode_id uuid, add column deleted_at timestamptz,
 add column revision bigint not null default 0, add column recovery_history jsonb not null default '[]'::jsonb;
-- Keep original snapshot names, including misspellings and historical variations.
update public.health_episodes e set title=(select r.name from public.health_records r where r.episode_id=e.id order by r.episode_position limit 1);
alter table public.health_episodes alter column title set not null,
 add constraint health_previous_owner_fk foreign key(previous_episode_id,user_id) references public.health_episodes(id,user_id),
 add constraint health_previous_not_self check(previous_episode_id is distinct from id);
alter table public.health_records add column deleted_at timestamptz;
alter table public.health_medications add column course_status text
 check(course_status in ('active','completed','stopped'));
-- New metadata only: NULL means legacy / unknown, not necessarily active.
create table public.health_mutation_requests (
 user_id uuid not null references public.profiles(user_id) on delete cascade,
 request_id uuid not null, action text not null, target_id uuid, result_id uuid not null,
 primary key(user_id,request_id)
);
alter table public.health_mutation_requests enable row level security;
revoke all on public.health_mutation_requests from public,anon,authenticated,service_role;

create or replace function public.health_episode_list(p_id uuid default null) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(
  (to_jsonb(latest)-'user_id'-'parent_record_id') ||
  jsonb_build_object('id',e.id,'name',e.title,'started_on',e.started_on,'ended_on',e.ended_on,
   'recovery_note',e.recovery_note,'recovery_history',e.recovery_history,'previous_episode_id',e.previous_episode_id,
   'revision',e.revision,'editable',true,'editable_until',null,'updates',history.updates,
   'health_medications',history.updates->-1->'health_medications',
   'health_symptoms',history.updates->-1->'health_symptoms')
  order by (e.ended_on is null) desc,e.started_on desc,e.id),'[]'::jsonb)
 from public.health_episodes e
 cross join lateral (select r.* from public.health_records r where r.episode_id=e.id and r.deleted_at is null
  order by r.update_on desc,r.episode_position desc limit 1) latest
 cross join lateral (
  select jsonb_agg((to_jsonb(r)-'user_id') || jsonb_build_object(
   'health_medications',coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from public.health_medications m where m.health_record_id=r.id),'[]'::jsonb),
   'health_symptoms',coalesce((select jsonb_agg(to_jsonb(s) order by s.id) from public.health_symptoms s where s.health_record_id=r.id),'[]'::jsonb),
   'health_documents',coalesce((select jsonb_agg(to_jsonb(d)-'storage_path' order by d.id) from public.health_documents d where d.health_record_id=r.id),'[]'::jsonb))
   order by r.update_on,r.episode_position) updates
  from public.health_records r where r.episode_id=e.id and r.deleted_at is null
 ) history
 where e.user_id=auth.uid() and e.deleted_at is null and (p_id is null or p_id=e.id);
$$;

create or replace function public.health_episode_write(p_action text,p_id uuid,p_payload jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 uid uuid:=auth.uid(); e public.health_episodes%rowtype; previous public.health_records%rowtype;
 r public.health_records%rowtype; source public.health_records%rowtype; req public.health_mutation_requests%rowtype;
 req_id uuid; update_id uuid; target_id uuid; today date; update_date date; end_date date;
 start_date date; next_position int; medicines jsonb; m jsonb; med_id uuid; keep_ids uuid[]:='{}';
 prior_id uuid; prior_end date;
begin
 if uid is null then raise exception 'Authentication required' using errcode='42501'; end if;
 today:=public.health_episode_today(uid);
 p_payload:=coalesce(p_payload,'{}'::jsonb);
 if jsonb_typeof(p_payload)<>'object' then raise exception 'Invalid health payload' using errcode='22023'; end if;
 if p_payload->>'parent_record_id' is not null then raise exception 'Continuation must target an episode, not a parent entry' using errcode='22023'; end if;
 req_id:=(p_payload->>'request_id')::uuid;
 if req_id is not null then
  perform pg_advisory_xact_lock(hashtextextended(uid::text || req_id::text,0));
  select * into req from public.health_mutation_requests h where h.user_id=uid and h.request_id=req_id;
  if found then
   if req.action<>p_action or req.target_id is distinct from p_id then raise exception 'Request ID already used' using errcode='22023'; end if;
   return req.result_id;
  end if;
 end if;
 if p_action='create' then
  update_date:=(p_payload->>'started_on')::date;
  end_date:=(p_payload->>'ended_on')::date;
  prior_id:=(p_payload->>'previous_episode_id')::uuid;
  if update_date is null or update_date>today or end_date>today or end_date<update_date then raise exception 'Invalid start or end date' using errcode='22023'; end if;
  if nullif(btrim(p_payload->>'name'),'') is null or length(p_payload->>'name')>200 then raise exception 'Name the symptom' using errcode='22023'; end if;
  if prior_id is not null then
   select ended_on into prior_end from public.health_episodes where id=prior_id and user_id=uid and deleted_at is null for update;
   if not found or prior_end is null or update_date<prior_end then raise exception 'Recurrence must start on or after previous recovery' using errcode='22023'; end if;
  end if;
  insert into public.health_episodes(user_id,title,started_on,ended_on,recovery_note,previous_episode_id)
  values(uid,btrim(p_payload->>'name'),update_date,end_date,p_payload->>'recovery_note',prior_id) returning * into e;
  next_position:=1;
  r:=jsonb_populate_record(null::public.health_records,p_payload);
 else
  select * into e from public.health_episodes where id=p_id and user_id=uid for update;
  if not found then raise exception 'No such episode' using errcode='P0002'; end if;
  if p_action='restore_episode' then
   update public.health_episodes set deleted_at=null,revision=revision+1 where id=e.id;
   return e.id;
  end if;
  if e.deleted_at is not null then
   if p_action='delete_episode' then return e.id; end if;
   raise exception 'No such episode' using errcode='P0002';
  end if;
  select * into previous from public.health_records where episode_id=e.id and deleted_at is null order by update_on desc,episode_position desc limit 1;
  if p_payload ? 'expected_revision' and (p_payload->>'expected_revision')::bigint is distinct from e.revision then
   raise exception 'Episode changed; reload before saving' using errcode='40001';
  end if;
  if p_action in ('continue','recover') and not(p_payload ? 'expected_update_id') then raise exception 'Reload and supply the latest update ID' using errcode='22023'; end if;
  if p_payload ? 'expected_update_id' and (p_payload->>'expected_update_id')::uuid is distinct from previous.id then raise exception 'Episode changed; reload before saving' using errcode='40001'; end if;
  if p_action='delete_episode' then
   update public.health_episodes set deleted_at=now(),revision=revision+1 where id=e.id;
   return e.id;
  elsif p_action='recover' then
   end_date:=(p_payload->>'ended_on')::date;
   if end_date is null or end_date<e.started_on or end_date<previous.update_on or end_date>today
     or exists(select 1 from public.health_episodes c where c.previous_episode_id=e.id and c.deleted_at is null and c.started_on<end_date) then
    raise exception 'Recovery date must be between the latest update and today, before any recurrence' using errcode='22023'; end if;
   if length(p_payload->>'recovery_note')>10000 then raise exception 'Recovery note is too long' using errcode='22023'; end if;
   update public.health_episodes set ended_on=end_date,recovery_note=p_payload->>'recovery_note',revision=revision+1 where id=e.id;
   return e.id;
  elsif p_action='reopen' then
   if e.ended_on is not null then
    update public.health_episodes set ended_on=null,recovery_note=null,revision=revision+1,
      recovery_history=recovery_history||jsonb_build_array(jsonb_build_object('ended_on',e.ended_on,'note',e.recovery_note)) where id=e.id;
   end if;
   return e.id;
  elsif p_action='episode' then
   start_date:=coalesce((p_payload->>'started_on')::date,e.started_on);
   if start_date>today or start_date>coalesce(e.ended_on,today)
      or exists(select 1 from public.health_records x where x.episode_id=e.id and x.episode_position>1 and x.deleted_at is null and x.update_on<start_date)
      or exists(select 1 from public.health_episodes p where p.id=e.previous_episode_id and p.ended_on>start_date) then
     raise exception 'Start date cannot follow an update or recovery or precede previous recovery' using errcode='22023';
   end if;
   if p_payload ? 'title' and (nullif(btrim(p_payload->>'title'),'') is null or length(p_payload->>'title')>200) then raise exception 'Name the episode' using errcode='22023'; end if;
   update public.health_episodes set title=coalesce(btrim(p_payload->>'title'),title),started_on=start_date,revision=revision+1 where id=e.id;
   update public.health_records set update_on=start_date where episode_id=e.id and episode_position=1 and update_on<>start_date;
   return e.id;
  elsif p_action in ('delete_update','restore_update') then
   target_id:=(p_payload->>'update_id')::uuid;
   select * into r from public.health_records where id=target_id and episode_id=e.id and episode_position>1;
   if not found then raise exception 'Cannot delete or restore first or unknown update' using errcode='22023'; end if;
   if p_action='restore_update' and (r.update_on<e.started_on or r.update_on>coalesce(e.ended_on,today)) then raise exception 'Update date is outside this episode' using errcode='22023'; end if;
   update public.health_records set deleted_at=case when p_action='delete_update' then coalesce(deleted_at,now()) else null end where id=target_id;
   update public.health_episodes set revision=revision+1 where id=e.id;
   return e.id;
  elsif p_action='symptom' then
   if nullif(btrim(p_payload->>'name'),'') is null or (p_payload->>'started_on')::date>today then raise exception 'Invalid symptom' using errcode='22023'; end if;
   insert into public.health_symptoms(health_record_id,name,started_on,severity,notes)
    values(previous.id,p_payload->>'name',(p_payload->>'started_on')::date,p_payload->>'severity',p_payload->>'notes');
   update public.health_episodes set revision=revision+1 where id=e.id;
   return e.id;
  elsif p_action='continue' then
   if p_payload ? 'started_on' or p_payload ? 'ended_on' then raise exception 'Use update_on; original start and recovery are episode-level' using errcode='22023'; end if;
   update_date:=(p_payload->>'update_on')::date;
   if update_date is null or update_date<e.started_on or update_date>today or update_date>coalesce(e.ended_on,today)
    then raise exception 'Update date must be within the episode (reopen first for later updates)' using errcode='22023'; end if;
   -- Prefill from the snapshot as of the chosen day, never from the future.
   select * into source from public.health_records where episode_id=e.id and deleted_at is null and update_on<=update_date order by update_on desc,episode_position desc limit 1;
   r:=jsonb_populate_record(source,p_payload); r.notes:=p_payload->>'notes'; r.recovery_days:=null;
   select coalesce(max(episode_position),0)+1 into next_position from public.health_records where episode_id=e.id;
  elsif p_action='edit' then
   target_id:=coalesce((p_payload->>'update_id')::uuid,previous.id);
   select * into r from public.health_records where id=target_id and episode_id=e.id and deleted_at is null;
   if not found then raise exception 'No such update' using errcode='P0002'; end if;
   if p_payload ? 'started_on' and (p_payload->>'started_on')::date is distinct from e.started_on then raise exception 'Use Edit episode to change the start date' using errcode='22023'; end if;
   if p_payload ? 'ended_on' and (p_payload->>'ended_on')::date is distinct from e.ended_on then raise exception 'Use recovery or reopen to change the end date' using errcode='22023'; end if;
   update_date:=coalesce((p_payload->>'update_on')::date,r.update_on);
   if update_date<e.started_on or update_date>coalesce(e.ended_on,today) or (r.episode_position=1 and update_date<>e.started_on) then
    raise exception 'Update date is outside this episode; edit episode to change the first date' using errcode='22023'; end if;
   r:=jsonb_populate_record(r,p_payload-'started_on'-'ended_on'-'update_on'); update_id:=target_id;
  else raise exception 'Unknown health action' using errcode='22023'; end if;
 end if;
 if nullif(btrim(r.name),'') is null or length(r.name)>200 or (r.severity is not null and r.severity not in ('mild','moderate','severe'))
  or (p_payload ? 'consultation_on' and r.consultation_on>today) or length(r.notes)>10000 then
  raise exception 'Invalid symptom, severity, notes or consultation date' using errcode='22023'; end if;
 if p_action in ('create','continue') then
  insert into public.health_records(user_id,episode_id,episode_position,update_on,name,started_on,ended_on,status,severity,diagnosis,doctor,consultation_on,notes,doctor_visited,hospital_location,recovery_days)
  values(uid,e.id,next_position,update_date,btrim(r.name),update_date,case when p_action='create' then end_date else null end,
   r.status,r.severity,r.diagnosis,r.doctor,r.consultation_on,r.notes,r.doctor_visited,r.hospital_location,r.recovery_days)
  returning id into update_id;
  if p_action='continue' then
   insert into public.health_symptoms(health_record_id,name,started_on,severity,notes)
    select update_id,name,started_on,severity,notes from public.health_symptoms where health_record_id=source.id;
   if not(p_payload ? 'medications') then
    insert into public.health_medications(health_record_id,name,dosage,frequency,started_on,ended_on,reason,observations,form,quantity,course_status)
     select update_id,name,dosage,frequency,started_on,ended_on,reason,observations,form,quantity,course_status
     from public.health_medications where health_record_id=source.id and coalesce(course_status,'active')='active'
       and (started_on is null or started_on<=update_date) and (ended_on is null or ended_on>=update_date);
   end if;
  end if;
 else
  update public.health_records set name=btrim(r.name),status=r.status,severity=r.severity,diagnosis=r.diagnosis,doctor=r.doctor,
   consultation_on=r.consultation_on,notes=r.notes,doctor_visited=r.doctor_visited,hospital_location=r.hospital_location,
   recovery_days=r.recovery_days,last_edited_at=now(),update_on=update_date where id=update_id and episode_id=e.id;
 end if;
 if p_payload ? 'medications' then
  medicines:=p_payload->'medications';
  if jsonb_typeof(medicines)<>'array' or jsonb_array_length(medicines)>30 then raise exception 'Invalid medications' using errcode='22023'; end if;
  for m in select value from jsonb_array_elements(medicines) loop
   if nullif(btrim(m->>'name'),'') is null or length(m->>'name')>200 then raise exception 'Name the medicine' using errcode='22023'; end if;
   if (m->>'started_on')::date>today or (m->>'ended_on')::date>today
    or (m->>'ended_on')::date<(m->>'started_on')::date then raise exception 'Invalid medicine dates' using errcode='22023'; end if;
   if m->>'course_status' in ('completed','stopped') and m->>'ended_on' is null then raise exception 'Choose the medicine end date' using errcode='22023'; end if;
   med_id:=case when p_action='edit' then (m->>'id')::uuid else null end;
   if med_id is not null then
    if med_id=any(keep_ids) then raise exception 'Duplicate medicine ID' using errcode='22023'; end if;
    update public.health_medications set name=btrim(m->>'name'),form=m->>'form',quantity=(m->>'quantity')::int,
     dosage=m->>'dosage',frequency=m->>'frequency',started_on=(m->>'started_on')::date,ended_on=(m->>'ended_on')::date,
     reason=m->>'reason',observations=m->>'observations',course_status=m->>'course_status' where id=med_id and health_record_id=update_id;
    if not found then raise exception 'Unknown medicine' using errcode='22023'; end if;
   else
    insert into public.health_medications(health_record_id,name,form,quantity,dosage,frequency,started_on,ended_on,reason,observations,course_status)
    values(update_id,btrim(m->>'name'),m->>'form',(m->>'quantity')::int,m->>'dosage',m->>'frequency',(m->>'started_on')::date,
     (m->>'ended_on')::date,m->>'reason',m->>'observations',m->>'course_status') returning id into med_id;
   end if;
   keep_ids:=array_append(keep_ids,med_id);
  end loop;
  delete from public.health_medications where health_record_id=update_id and not(id=any(keep_ids));
 end if;
 update public.health_episodes set revision=revision+1 where id=e.id;
 if req_id is not null then
  insert into public.health_mutation_requests(user_id,request_id,action,target_id,result_id) values(uid,req_id,p_action,p_id,e.id);
 end if;
 return e.id;
end $$;

-- Versioned RPC names prevent a new backend from accidentally using the old
-- destructive delete implementation if deployment is out of order.
create function public.health_episode_list_v2(p_id uuid default null) returns jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
 select public.health_episode_list(p_id);
$$;
create function public.health_episode_write_v2(p_action text,p_id uuid,p_payload jsonb default '{}'::jsonb) returns uuid
language sql security invoker set search_path=pg_catalog,public as $$
 select public.health_episode_write(p_action,p_id,p_payload);
$$;
revoke all on function public.health_episode_list_v2(uuid),public.health_episode_write_v2(text,uuid,jsonb) from public,anon,service_role;
grant execute on function public.health_episode_list_v2(uuid),public.health_episode_write_v2(text,uuid,jsonb) to authenticated;

-- Durable restore list; never expose another owner's titles or deleted children.
create function public.health_episode_trash() returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(to_jsonb(t) order by t.deleted_at desc,t.id),'[]'::jsonb) from (
  select e.id,e.id as episode_id,e.title as name,e.deleted_at,'episode'::text as kind
  from public.health_episodes e where e.user_id=auth.uid() and e.deleted_at is not null
  union all
  select r.id,e.id,e.title||' · '||r.name,r.deleted_at,'update'::text
  from public.health_records r join public.health_episodes e on e.id=r.episode_id
  where e.user_id=auth.uid() and e.deleted_at is null and r.deleted_at is not null
 ) t;
$$;
revoke all on function public.health_episode_trash() from public,anon,service_role;
grant execute on function public.health_episode_trash() to authenticated;

-- Verify all old columns, even nested records/doc metadata, remain byte-for-byte equivalent.
do $$declare original jsonb; migrated jsonb; begin
 select payload into strict original from health_0044_original;
 select jsonb_build_object(
 'health_episodes',coalesce((select jsonb_agg(to_jsonb(r)-'title'-'recovery_note'-'previous_episode_id'-'deleted_at'-'revision'-'recovery_history' order by id) from public.health_episodes r),'[]'::jsonb),
 'health_records',coalesce((select jsonb_agg(to_jsonb(r)-'deleted_at' order by id) from public.health_records r),'[]'::jsonb),
 'health_symptoms',coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_symptoms r),'[]'::jsonb),
 'health_medications',coalesce((select jsonb_agg(to_jsonb(r)-'course_status' order by id) from public.health_medications r),'[]'::jsonb),
 'health_documents',coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_documents r),'[]'::jsonb)
 ) into migrated;
 if original is distinct from migrated then raise exception 'Health migration changed original data; aborted'; end if;
end$$;
select md5(payload::text) as verified_backup_hash from health_0044_original;
commit;
