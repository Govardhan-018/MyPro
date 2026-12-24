-- Durable delivery state. Never resend an occurrence merely because its outcome is unknown.
create table notification_preferences (
  user_id uuid primary key references profiles(user_id) on delete cascade,
  automatic_enabled boolean not null default true,
  categories jsonb not null default '{}'::jsonb,
  quiet_start time not null default '22:00',
  quiet_end time not null default '07:00',
  blocked_topics text[] not null default '{}',
  daily_limit integer not null default 3 check (daily_limit between 0 and 50),
  updated_at timestamptz not null default now()
);
create table notification_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(user_id) on delete cascade,
  occurrence_key text not null, payload jsonb not null,
  category text not null, automatic boolean not null default false,
  due_at timestamptz not null, next_attempt_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','sending','sent','failed','cancelled','suppressed','uncertain')),
  reason text, attempts integer not null default 0,
  notification_id uuid references notifications(id) on delete set null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique(user_id, occurrence_key)
);
create index notification_jobs_due on notification_jobs(next_attempt_at) where status='scheduled';
create table notification_deliveries (
  job_id uuid not null references notification_jobs(id) on delete cascade,
  device_id uuid not null,
  status text not null check (status in ('sending','sent','failed','uncertain','local')),
  reason text, updated_at timestamptz not null default now(),
  primary key(job_id,device_id)
);
alter table device_tokens add column if not exists armed_occurrences text[] not null default '{}';
alter table notification_preferences enable row level security;
alter table notification_jobs enable row level security;
alter table notification_deliveries enable row level security;
create policy notification_preferences_owner on notification_preferences for select using (auth.uid()=user_id);
create policy notification_jobs_owner on notification_jobs for select using (auth.uid()=user_id);
create policy notification_deliveries_owner on notification_deliveries for select using
 (exists(select 1 from notification_jobs j where j.id=job_id and j.user_id=auth.uid()));
-- All mutations are through authenticated server endpoints/service role.
-- Check policy under a per-user lock so two workers cannot each consume the final slot.
create or replace function claim_notification_job(p_id uuid)
returns setof notification_jobs language plpgsql security invoker set search_path=public as $$
declare j notification_jobs; p notification_preferences; local_clock time; day_start timestamptz; n integer;
begin
  select * into j from notification_jobs where id=p_id;
  if not found then return; end if;
  perform pg_advisory_xact_lock(hashtextextended(j.user_id::text,0));
  select * into j from notification_jobs where id=p_id for update;
  if j.status <> 'scheduled' or j.due_at > now() or j.next_attempt_at > now() then return; end if;
  if j.due_at < now()-interval '24 hours' then
    update notification_jobs set status='failed', reason='Expired before delivery', updated_at=now() where id=p_id; return;
  end if;
  if j.automatic then
    select * into p from notification_preferences where user_id=j.user_id;
    local_clock := (now() at time zone 'Asia/Kolkata')::time;
    day_start := date_trunc('day',now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
    select count(*) into n from notification_jobs where user_id=j.user_id and automatic
      and status in ('sent','sending','uncertain') and updated_at>=day_start;
    if coalesce(p.automatic_enabled,true)=false or coalesce(p.categories->>j.category,'true')='false'
      or exists(select 1 from unnest(coalesce(p.blocked_topics,'{}'::text[])) topic where position(lower(topic) in lower(j.payload::text))>0)
      or n>=coalesce(p.daily_limit,3)
      or (case when coalesce(p.quiet_start,'22:00') > coalesce(p.quiet_end,'07:00')
        then local_clock>=coalesce(p.quiet_start,'22:00') or local_clock<coalesce(p.quiet_end,'07:00')
        else local_clock>=coalesce(p.quiet_start,'22:00') and local_clock<coalesce(p.quiet_end,'07:00') end)
    then update notification_jobs set status='suppressed',reason='Automatic notification settings, quiet hours or daily limit',updated_at=now() where id=p_id; return;
    end if;
  end if;
  return query update notification_jobs set status='sending',attempts=attempts+1,updated_at=now()
    where id=p_id returning *;
end $$;
revoke execute on function claim_notification_job(uuid) from public, anon, authenticated;
grant execute on function claim_notification_job(uuid) to service_role;

-- Materialize a reminder job before advancing the schedule, in the same transaction.
create or replace function queue_schedule_notification(p_id uuid,p_due timestamptz,p_next timestamptz,p_payload jsonb)
returns setof notification_jobs language plpgsql security invoker set search_path=public as $$
declare s assistant_schedules; j notification_jobs; k text;
begin
  select * into s from assistant_schedules where id=p_id for update;
  if not found or not s.enabled or s.next_run_at is distinct from p_due or p_due > now() or s.action_type<>'notify' then return; end if;
  k := s.id::text||':'||to_char(p_due at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at)
    values(s.user_id,k,p_payload,'reminder',false,p_due,now())
    on conflict(user_id,occurrence_key) do nothing;
  select * into j from notification_jobs where user_id=s.user_id and occurrence_key=k;
  update assistant_schedules set next_run_at=p_next,last_run_at=p_due,enabled=(p_next is not null) where id=p_id;
  return next j;
end $$;
revoke execute on function queue_schedule_notification(uuid,timestamptz,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function queue_schedule_notification(uuid,timestamptz,timestamptz,jsonb) to service_role;

-- Stop is an update, not a deletion. Refuse fuzzy cancellation of multiple titles in the API.
create or replace function stop_notification_jobs(p_user uuid,p_ids uuid[],p_schedule_ids uuid[],p_category text,p_all boolean,p_automatic_only boolean)
returns integer language plpgsql security invoker set search_path=public as $$
declare n integer;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 if p_all or p_automatic_only or p_category is not null then
   insert into notification_preferences(user_id,automatic_enabled,categories)
   values(p_user,not (p_all or p_automatic_only),case when p_category is null then '{}'::jsonb else jsonb_build_object(p_category,false) end)
   on conflict(user_id) do update set automatic_enabled=case when p_all or p_automatic_only then false else notification_preferences.automatic_enabled end,
     categories=notification_preferences.categories||excluded.categories,updated_at=now();
 end if;
 update assistant_schedules set enabled=false,next_run_at=null where user_id=p_user and
   (id=any(p_schedule_ids) or (p_all and action_type in ('notify','report','chat_message')));
 update notification_jobs set status='cancelled',reason='Cancelled by user',updated_at=now()
   where user_id=p_user and status='scheduled' and
   (id=any(p_ids) or payload->>'scheduleId'=any(array(select unnest(p_schedule_ids)::text))
      or p_all or (p_automatic_only and automatic) or (p_category is not null and category=p_category));
 get diagnostics n=row_count;
 return n;
end $$;
revoke execute on function stop_notification_jobs(uuid,uuid[],uuid[],text,boolean,boolean) from public,anon,authenticated;
grant execute on function stop_notification_jobs(uuid,uuid[],uuid[],text,boolean,boolean) to service_role;

create or replace function stop_notification_topic(p_user uuid,p_topic text)
returns void language plpgsql security invoker set search_path=public as $$
begin
 if length(trim(p_topic))<2 then raise exception 'Specify a notification topic'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 insert into notification_preferences(user_id,blocked_topics) values(p_user,array[lower(trim(p_topic))])
 on conflict(user_id) do update set blocked_topics=array(select distinct unnest(notification_preferences.blocked_topics||excluded.blocked_topics)),updated_at=now();
 update interests set notify='none' where user_id=p_user and position(lower(trim(p_topic)) in lower(entity))>0;
 update notification_jobs set status='cancelled',reason='Topic stopped by user',updated_at=now() where user_id=p_user and automatic and status='scheduled' and position(lower(trim(p_topic)) in lower(payload::text))>0;
end $$;
revoke execute on function stop_notification_topic(uuid,text) from public,anon,authenticated;
grant execute on function stop_notification_topic(uuid,text) to service_role;
