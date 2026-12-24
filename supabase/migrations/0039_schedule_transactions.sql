-- Additive, non-destructive: transactional schedule writes and an execution journal.
-- Deploy before the new core/agent. Existing schedules and history are retained.
alter table public.assistant_schedules add column if not exists revision uuid not null default gen_random_uuid();
alter table public.schedule_runs add column if not exists occurrence_at timestamptz;
alter table public.schedule_runs add column if not exists finished_at timestamptz;
alter table public.schedule_runs drop constraint if exists schedule_runs_status_check;
alter table public.schedule_runs add constraint schedule_runs_status_check
  check (status in ('success','failed','skipped','pending_confirmation','deferred','retrying','running','uncertain'));
create index if not exists schedule_runs_inflight on public.schedule_runs(schedule_id,ran_at) where status='running';

-- Only the authenticated core (service role) supplies the verified user id.
-- A client request UUID is the schedule id: a lost POST response can be retried.
create or replace function public.save_schedule_v2(p_user uuid,p_id uuid,p_body jsonb,p_days integer[],p_next timestamptz,p_create boolean)
returns uuid language plpgsql security invoker set search_path=public as $$
declare s assistant_schedules; v assistant_schedules;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,1));
  select * into s from assistant_schedules where id=p_id for update;
  if found then
    if s.user_id<>p_user then raise exception 'Schedule not found'; end if;
    if p_create then return s.id; end if;
    perform 1 from notification_jobs where user_id=p_user and payload->>'scheduleId'=p_id::text and status in ('scheduled','sending') order by id for update;
    -- A delivery already claimed cannot safely be recalled. Allow the user
    -- to retry edit/delete when it completes, rather than claim cancellation.
    if exists(select 1 from schedule_runs where schedule_id=p_id and status='running')
      or exists(select 1 from notification_jobs where user_id=p_user and payload->>'scheduleId'=p_id::text and status='sending')
    then raise exception 'This occurrence is already running; try again when it completes'; end if;
  elsif not p_create then raise exception 'Schedule not found'; end if;
  v := jsonb_populate_record(null::assistant_schedules,p_body);
  if p_create then
    insert into assistant_schedules(id,user_id,name,description,action_type,action_payload,channel,recurrence,run_at,time_of_day,day_of_month,cron_expr,timezone,enabled,requires_confirmation,next_run_at)
      values(p_id,p_user,v.name,v.description,v.action_type,v.action_payload,v.channel,v.recurrence,v.run_at,v.time_of_day,v.day_of_month,v.cron_expr,v.timezone,v.enabled,v.requires_confirmation,p_next);
  else
    update assistant_schedules set name=v.name,description=v.description,action_type=v.action_type,action_payload=v.action_payload,
      channel=v.channel,recurrence=v.recurrence,run_at=v.run_at,time_of_day=v.time_of_day,day_of_month=v.day_of_month,cron_expr=v.cron_expr,
      timezone=v.timezone,enabled=v.enabled,requires_confirmation=v.requires_confirmation,next_run_at=p_next,deferred_count=0,revision=gen_random_uuid()
      where id=p_id;
    update notification_jobs set status='cancelled',reason='Schedule edited or paused',updated_at=now()
      where user_id=p_user and payload->>'scheduleId'=p_id::text and status='scheduled';
  end if;
  delete from assistant_schedule_days where schedule_id=p_id;
  insert into assistant_schedule_days(schedule_id,day_of_week) select p_id,d from (select distinct unnest(coalesce(p_days,'{}'::integer[])) d) days;
  return p_id;
end $$;
revoke execute on function public.save_schedule_v2(uuid,uuid,jsonb,integer[],timestamptz,boolean) from public,anon,authenticated;
grant execute on function public.save_schedule_v2(uuid,uuid,jsonb,integer[],timestamptz,boolean) to service_role;

create or replace function public.delete_schedule_v2(p_user uuid,p_id uuid)
returns boolean language plpgsql security invoker set search_path=public as $$
begin
  perform 1 from assistant_schedules where id=p_id and user_id=p_user for update;
  if not found then return false; end if;
  perform 1 from notification_jobs where user_id=p_user and payload->>'scheduleId'=p_id::text and status in ('scheduled','sending') order by id for update;
  if exists(select 1 from schedule_runs where schedule_id=p_id and status='running')
    or exists(select 1 from notification_jobs where user_id=p_user and payload->>'scheduleId'=p_id::text and status='sending')
  then raise exception 'This occurrence is already running; try again when it completes'; end if;
  update notification_jobs set status='cancelled',reason='Schedule deleted',updated_at=now()
    where user_id=p_user and payload->>'scheduleId'=p_id::text and status='scheduled';
  delete from assistant_schedules where id=p_id and user_id=p_user;
  return true;
end $$;
revoke execute on function public.delete_schedule_v2(uuid,uuid) from public,anon,authenticated;
grant execute on function public.delete_schedule_v2(uuid,uuid) to service_role;

-- Compare the revision as well as the date, so same-minute edits cannot
-- execute the stale payload. Materialize job before consuming the occurrence.
create or replace function public.queue_schedule_notification_v2(p_id uuid,p_revision uuid,p_due timestamptz,p_next timestamptz,p_payload jsonb)
returns setof notification_jobs language plpgsql security invoker set search_path=public as $$
declare s assistant_schedules; j notification_jobs; k text;
begin
  select * into s from assistant_schedules where id=p_id for update;
  if not found or not s.enabled or s.revision is distinct from p_revision or s.next_run_at is distinct from p_due or p_due > now() or s.action_type<>'notify' then return; end if;
  k := s.id::text||':'||s.revision::text||':'||to_char(p_due at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at)
    values(s.user_id,k,p_payload,'reminder',false,p_due,now()) on conflict(user_id,occurrence_key) do nothing;
  select * into j from notification_jobs where user_id=s.user_id and occurrence_key=k;
  update assistant_schedules set next_run_at=p_next,last_run_at=p_due,enabled=(p_next is not null) where id=p_id;
  return next j;
end $$;
revoke execute on function public.queue_schedule_notification_v2(uuid,uuid,timestamptz,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.queue_schedule_notification_v2(uuid,uuid,timestamptz,timestamptz,jsonb) to service_role;

-- Advance and record the claim in one transaction. If the worker crashes,
-- its journal remains visible; never blindly repeat an AI/tool/email action.
create or replace function public.claim_schedule_run_v2(p_id uuid,p_revision uuid,p_due timestamptz,p_next timestamptz,p_attempt integer)
returns uuid language plpgsql security invoker set search_path=public as $$
declare s assistant_schedules; run_id uuid;
begin
  select * into s from assistant_schedules where id=p_id for update;
  if not found or not s.enabled or s.revision is distinct from p_revision or s.next_run_at is distinct from p_due or p_due>now() then return null; end if;
  if exists(select 1 from schedule_runs where schedule_id=p_id and status='running') then return null; end if;
  insert into schedule_runs(schedule_id,user_id,status,detail,attempt,occurrence_at)
    values(s.id,s.user_id,'running','Execution started; delivery not yet confirmed',p_attempt,p_due) returning id into run_id;
  update assistant_schedules set next_run_at=p_next,last_run_at=p_due,enabled=(p_next is not null) where id=p_id;
  return run_id;
end $$;
revoke execute on function public.claim_schedule_run_v2(uuid,uuid,timestamptz,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.claim_schedule_run_v2(uuid,uuid,timestamptz,timestamptz,integer) to service_role;

create or replace function public.finish_schedule_run_v2(p_run uuid,p_revision uuid,p_status text,p_detail text,p_result text,p_retry timestamptz,p_attempt integer)
returns boolean language plpgsql security invoker set search_path=public as $$
declare sid uuid;
begin
  select schedule_id into sid from schedule_runs where id=p_run;
  if not found then return false; end if;
  perform 1 from assistant_schedules where id=sid for update;
  update schedule_runs set status=p_status,detail=p_detail,result=p_result,finished_at=now()
    where id=p_run and status='running';
  if not found then return false; end if;
  update assistant_schedules set
    next_run_at=coalesce(p_retry,next_run_at),enabled=case when p_retry is not null then true else enabled end,
    deferred_count=case when p_retry is not null then p_attempt else 0 end
    where id=sid and revision=p_revision;
  return true;
end $$;
revoke execute on function public.finish_schedule_run_v2(uuid,uuid,text,text,text,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.finish_schedule_run_v2(uuid,uuid,text,text,text,timestamptz,integer) to service_role;

-- Older clients and assistant skills can still write schedule rows directly.
-- Give those edits/deletes the same cancellation and revision guarantees.
create or replace function public.guard_schedule_edit_v2()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare editing boolean;
begin
  if tg_op='DELETE' then
    if pg_trigger_depth()>1 then return old; end if;
    editing:=true;
  else
    editing := row(new.name,new.description,new.action_type,new.action_payload,new.channel,new.recurrence,new.run_at,new.time_of_day,new.day_of_month,new.cron_expr,new.timezone,new.requires_confirmation)
      is distinct from row(old.name,old.description,old.action_type,old.action_payload,old.channel,old.recurrence,old.run_at,old.time_of_day,old.day_of_month,old.cron_expr,old.timezone,old.requires_confirmation)
      or (new.last_run_at is not distinct from old.last_run_at and new.deferred_count=old.deferred_count
          and (new.enabled is distinct from old.enabled or new.next_run_at is distinct from old.next_run_at));
    -- Our transactional API already rotates the revision and cancels jobs.
    if new.revision is distinct from old.revision then return new; end if;
  end if;
  if not editing then return new; end if;
  perform 1 from notification_jobs where user_id=old.user_id and payload->>'scheduleId'=old.id::text and status in ('scheduled','sending') order by id for update;
  if exists(select 1 from schedule_runs where schedule_id=old.id and status='running')
    or exists(select 1 from notification_jobs where user_id=old.user_id and payload->>'scheduleId'=old.id::text and status='sending')
  then raise exception 'This occurrence is already running; try again when it completes'; end if;
  update notification_jobs set status='cancelled',reason='Schedule edited, paused or deleted',updated_at=now()
    where user_id=old.user_id and payload->>'scheduleId'=old.id::text and status='scheduled';
  if tg_op='DELETE' then return old; end if;
  new.revision:=gen_random_uuid();
  return new;
end $$;
revoke execute on function public.guard_schedule_edit_v2() from public,anon,authenticated;
drop trigger if exists guard_schedule_edit_v2 on public.assistant_schedules;
create trigger guard_schedule_edit_v2 before update or delete on public.assistant_schedules
for each row execute function public.guard_schedule_edit_v2();
