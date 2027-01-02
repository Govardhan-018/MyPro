-- Owner-only immutable receipts shared by Health and Ledger. Existing RPCs
-- retain validation, linkage, locking and reminders. No record payload stored.
create table public.offline_domain_receipts (
 user_id uuid not null references public.profiles(user_id) on delete cascade,
 operation_id uuid not null, domain text not null, entity_id uuid not null,
 fingerprint text not null, version text, primary key(user_id,operation_id)
);
alter table public.offline_domain_receipts enable row level security;
revoke all on public.offline_domain_receipts from public,anon,authenticated,service_role;

-- Preserve the existing Health implementation, adding client-stable IDs for
-- offline create/continue only; online callers omit those reserved fields.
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
  insert into public.health_episodes(id,user_id,title,started_on,ended_on,recovery_note,previous_episode_id)
  values(coalesce((p_payload->>'offline_episode_id')::uuid,gen_random_uuid()),uid,btrim(p_payload->>'name'),update_date,end_date,p_payload->>'recovery_note',prior_id) returning * into e;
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
  insert into public.health_records(id,user_id,episode_id,episode_position,update_on,name,started_on,ended_on,status,severity,diagnosis,doctor,consultation_on,notes,doctor_visited,hospital_location,recovery_days)
  values(coalesce((p_payload->>'offline_update_id')::uuid,gen_random_uuid()),uid,e.id,next_position,update_date,btrim(r.name),update_date,case when p_action='create' then end_date else null end,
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


create function public.offline_health_write(p_operation uuid,p_action text,p_id uuid,p_payload jsonb,p_expected text,p_previous uuid default null,p_update uuid default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare u uuid:=auth.uid(); old public.health_episodes; prior public.offline_domain_receipts; v text; result uuid;
 hash text:=md5(jsonb_build_array(p_action,p_id,p_payload,p_expected,p_previous,p_update)::text);
begin
 if u is null or p_operation is null or p_id is null or p_action not in ('create','continue','edit','episode','recover','reopen','delete_episode','delete_update','restore_episode','restore_update') then
 raise exception 'Invalid Health operation' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(u::text||p_operation::text,42));
 select * into prior from public.offline_domain_receipts where user_id=u and operation_id=p_operation;
 if found then if prior.domain<>'health' or prior.fingerprint<>hash then raise exception 'Operation changed' using errcode='40001'; end if; return prior.entity_id; end if;
 if p_previous is not null then
  select * into prior from public.offline_domain_receipts where user_id=u and operation_id=p_previous and domain='health' and entity_id=p_id;
  if not found then raise exception 'Earlier change not confirmed' using errcode='40001'; end if;
  p_expected:=prior.version;
 end if;
 if p_action<>'create' then
  select * into old from public.health_episodes where user_id=u and id=p_id for update;
  if not found or p_expected is null or old.revision::text<>p_expected then raise exception 'Episode changed; review saved change' using errcode='40001'; end if;
  p_payload:=p_payload-'expected_revision'||jsonb_build_object('expected_revision',old.revision);
 else
  if p_expected is not null or p_previous is not null then raise exception 'Invalid create version' using errcode='22023'; end if;
  p_payload:=p_payload||jsonb_build_object('offline_episode_id',p_id);
 end if;
 if p_action in ('create','continue') then
  if p_update is null then raise exception 'Missing update id' using errcode='22023'; end if;
  p_payload:=p_payload||jsonb_build_object('offline_update_id',p_update);
 end if;
 result:=public.health_episode_write_v2(p_action,case when p_action='create' then null else p_id end,p_payload-'request_id');
 if result is distinct from p_id then raise exception 'Health receipt mismatch'; end if;
 select revision::text into v from public.health_episodes where id=p_id and user_id=u;
 insert into public.offline_domain_receipts values(u,p_operation,'health',p_id,hash,v);
 return p_id;
end $$;
revoke all on function public.offline_health_write(uuid,text,uuid,jsonb,text,uuid,uuid) from public,anon,service_role;
grant execute on function public.offline_health_write(uuid,text,uuid,jsonb,text,uuid,uuid) to authenticated;

create function public.offline_ledger_write(p_operation uuid,p_action text,p_id uuid,p_payload jsonb,p_expected text,p_previous uuid default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare u uuid:=auth.uid(); prior offline_domain_receipts; old ledger_entries; v text;
 hash text:=md5(jsonb_build_array(p_action,p_id,p_payload,p_expected,p_previous)::text);
begin
 if u is null or p_operation is null or p_id is null or p_action not in ('create','edit','delete') then raise exception 'Invalid Ledger operation' using errcode='22023'; end if;
 -- Same lock as ledger_write, so all validations and CAS share one transaction.
 perform pg_advisory_xact_lock(hashtextextended(u::text,0));
 select * into prior from offline_domain_receipts where user_id=u and operation_id=p_operation;
 if found then if prior.domain<>'ledger' or prior.fingerprint<>hash then raise exception 'Operation changed' using errcode='40001'; end if; return prior.entity_id; end if;
 if p_previous is not null then
  select * into prior from offline_domain_receipts where user_id=u and operation_id=p_previous and domain='ledger' and entity_id=p_id;
  if not found then raise exception 'Earlier change not confirmed' using errcode='40001'; end if;
  p_expected:=prior.version;
 end if;
 select * into old from ledger_entries where user_id=u and id=p_id for update;
 if p_action='create' then
  if found or p_expected is not null then raise exception 'Entry already exists' using errcode='40001'; end if;
 elsif not found or p_expected is null or old.updated_at is distinct from p_expected::timestamptz then
  raise exception 'Entry changed; review saved change' using errcode='40001';
 end if;
 perform ledger_write(p_action,p_id,p_payload);
 select updated_at::text into v from ledger_entries where id=p_id and user_id=u;
 insert into offline_domain_receipts values(u,p_operation,'ledger',p_id,hash,v);
 return p_id;
end $$;
revoke all on function public.offline_ledger_write(uuid,text,uuid,jsonb,text,uuid) from public,anon,service_role;
grant execute on function public.offline_ledger_write(uuid,text,uuid,jsonb,text,uuid) to authenticated;

-- Keep legacy 0050 contract, but support validated email/AI schedules via V2.
alter table public.offline_schedule_receipts add column result_revision uuid;

grant update(result_revision) on public.offline_schedule_receipts to service_role;
create function public.mutate_offline_schedule_v2(p_user uuid,p_operation uuid,p_id uuid,p_expected uuid,p_action text,p_body jsonb,p_days integer[],p_next timestamptz,p_previous uuid default null)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  s assistant_schedules;
  fingerprint text := md5(jsonb_build_array(p_id,p_expected,p_action,p_body,p_days,p_previous)::text);
  previous text;
  inserted uuid;
begin
  if p_user is null or p_operation is null or p_id is null or p_action is null or p_action not in ('create','edit','delete') then
    raise exception 'Invalid offline schedule change';
  end if;
  if p_action <> 'delete' and (coalesce(p_body->>'action_type','') not in ('notify','chat_message','email','report') or coalesce(p_body->>'channel','') not in ('push','in_app','email','telegram')) then
    raise exception 'Offline schedule type not supported';
  end if;
  insert into offline_schedule_receipts(user_id,operation_id,schedule_id,request_hash)
    values(p_user,p_operation,p_id,fingerprint) on conflict(user_id,operation_id) do nothing returning operation_id into inserted;
  if inserted is null then
    select request_hash into previous from offline_schedule_receipts where user_id=p_user and operation_id=p_operation;
    if previous is distinct from fingerprint then raise exception 'Offline schedule receipt conflicts'; end if;
    return p_id;
  end if;
  if p_previous is not null then
    select result_revision into p_expected from offline_schedule_receipts where user_id=p_user and operation_id=p_previous and schedule_id=p_id;
    if not found or p_expected is null then raise exception 'Earlier change conflicts'; end if;
  end if;
  -- The existing save gateway acquires this same lock first; preserve lock order.
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,1));
  select * into s from assistant_schedules where id=p_id for update;
  -- Check again inside the transaction: a queued operation can pass its
  -- intended run time while waiting for a scheduler lock/network roundtrip.
  if p_action<>'delete' and coalesce((p_body->>'enabled')::boolean,true)
      and (p_next is null or p_next<=clock_timestamp()) then
    raise exception 'Scheduled time passed; review conflicts';
  end if;
  if p_action='create' then
    if found then raise exception 'Offline schedule id already exists'; end if;
    if p_expected is not null then raise exception 'Invalid create revision'; end if;
    perform save_schedule_v2(p_user,p_id,p_body,p_days,p_next,true);
  else
    if not found or s.user_id<>p_user then raise exception 'Schedule not found'; end if;
    if s.action_type not in ('notify','chat_message','email','report') or s.channel not in ('push','in_app','email','telegram') then raise exception 'Offline schedule type not supported'; end if;
    if s.revision is distinct from p_expected then raise exception 'Schedule version conflicts'; end if;
    if p_action='delete' then
      if not delete_schedule_v2(p_user,p_id) then raise exception 'Schedule not found'; end if;
    else
      perform save_schedule_v2(p_user,p_id,p_body,p_days,p_next,false);
    end if;
  end if;
  if p_action<>'delete' then
    update offline_schedule_receipts set result_revision=(select revision from assistant_schedules where id=p_id and user_id=p_user)
      where user_id=p_user and operation_id=p_operation;
  end if;
  return p_id;
end $$;
revoke execute on function public.mutate_offline_schedule_v2(uuid,uuid,uuid,uuid,text,jsonb,integer[],timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.mutate_offline_schedule_v2(uuid,uuid,uuid,uuid,text,jsonb,integer[],timestamptz,uuid) to service_role;
