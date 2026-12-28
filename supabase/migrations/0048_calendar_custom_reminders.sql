-- New Calendar choices use the durable server notification queue. Legacy
-- event_reminders rows and their native alarms remain untouched.
alter table calendar_events
  add column reminder_offset_minutes integer check (reminder_offset_minutes >= 0),
  add column reminder_at timestamptz,
  add column reminder_timezone text,
  add column recurrence text not null default 'once' check (recurrence in ('once','daily','weekly','monthly')),
  add column reminder_revision uuid not null default gen_random_uuid(),
  add constraint calendar_reminder_one_mode check (num_nonnulls(reminder_offset_minutes, reminder_at) <= 1),
  add constraint calendar_recurring_offset check (recurrence = 'once' or (reminder_offset_minutes is not null and reminder_at is null));

create index calendar_recurring_reminders on calendar_events (id) where recurrence <> 'once';
create index notification_jobs_calendar_event on notification_jobs ((payload->'data'->>'calendar_event_id'))
  where payload->>'kind' = 'calendar_reminder' and status in ('scheduled','sending');

-- Local calendar wall time, including the established 09:00 all-day anchor.
create function calendar_anchor(e calendar_events) returns timestamptz
language sql stable set search_path=public,pg_temp as $$
  select case when e.all_day then
    ((e.starts_at at time zone 'UTC')::date + time '09:00') at time zone coalesce(e.reminder_timezone,'Asia/Kolkata')
    else e.starts_at end
$$;

-- One-time choices are materialized even if years away. For a repeating
-- series, enqueue the first and the coming two days of *alert* times, not
-- event times (a long lead can precede an occurrence by weeks).
create function queue_calendar_reminders(e calendar_events, p_now timestamptz)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare anchor timestamptz; zone text; wall timestamp; shifted date; d date; at_start timestamptz; due timestamptz;
begin
  if e.reminder_offset_minutes is null and e.reminder_at is null then return; end if;
  zone := coalesce(e.reminder_timezone,'Asia/Kolkata');
  anchor := calendar_anchor(e);
  wall := anchor at time zone zone;
  shifted := ((p_now + make_interval(mins=>coalesce(e.reminder_offset_minutes,0))) at time zone zone)::date;
  for d in
    select wall::date
    union
    select g::date from generate_series(greatest(wall::date,shifted-1)::timestamp,
      greatest(wall::date,shifted+3)::timestamp,interval '1 day') g
    where e.recurrence <> 'once' and g::date >= wall::date and
      (e.recurrence='daily' or
       (e.recurrence='weekly' and extract(isodow from g)=extract(isodow from wall)) or
       (e.recurrence='monthly' and extract(day from g)=extract(day from wall)))
  loop
    at_start := (d + wall::time) at time zone zone;
    due := coalesce(e.reminder_at,at_start - make_interval(mins=>e.reminder_offset_minutes));
    if due <= p_now or due > at_start then continue; end if;
    insert into notification_jobs(user_id,occurrence_key,payload,category,automatic,due_at,next_attempt_at)
    values(e.user_id,'cal:'||e.id||':'||e.reminder_revision||':'||extract(epoch from due),
      jsonb_build_object('kind','calendar_reminder','title',e.title,
        'body',coalesce(nullif(e.description,''),nullif(e.location,''),'Calendar reminder'),
        'deeplink','/calendar?event='||e.id||'&at='||to_char(at_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'data',jsonb_build_object('calendar_event_id',e.id,'calendar_revision',e.reminder_revision),'fanOut',true),
      'reminder',false,due,due)
    on conflict(user_id,occurrence_key) do nothing;
  end loop;
end $$;

create function calendar_reminder_before_write() returns trigger
language plpgsql set search_path=public,pg_temp as $$
declare anchor timestamptz; due timestamptz;
begin
  if tg_op='UPDATE' then new.reminder_revision := old.reminder_revision; end if;
  if new.reminder_offset_minutes is null and new.reminder_at is null then
    if tg_op='UPDATE' and (old.reminder_offset_minutes is not null or old.reminder_at is not null) then
      new.reminder_revision := gen_random_uuid();
    end if;
    return new;
  end if;
  if new.reminder_timezone is null or not exists(select 1 from pg_timezone_names where name=new.reminder_timezone) then
    raise exception 'Choose a valid reminder timezone';
  end if;
  if new.reminder_offset_minutes < 0 then raise exception 'Reminder offset must be nonnegative'; end if;
  anchor := calendar_anchor(new);
  due := coalesce(new.reminder_at, anchor-make_interval(mins=>new.reminder_offset_minutes));
  if tg_op='INSERT' or (new.starts_at,new.all_day,new.reminder_offset_minutes,new.reminder_at,new.reminder_timezone,new.recurrence) is distinct from
    (old.starts_at,old.all_day,old.reminder_offset_minutes,old.reminder_at,old.reminder_timezone,old.recurrence) then
    if due > anchor then raise exception 'Reminder must be at or before the event'; end if;
    if due <= now() then raise exception 'Reminder time has already passed'; end if;
  end if;
  if tg_op='INSERT' or (new.title,new.description,new.location,new.starts_at,new.all_day,new.reminder_offset_minutes,new.reminder_at,new.reminder_timezone,new.recurrence) is distinct from
    (old.title,old.description,old.location,old.starts_at,old.all_day,old.reminder_offset_minutes,old.reminder_at,old.reminder_timezone,old.recurrence) then
    new.reminder_revision := gen_random_uuid();
  end if;
  return new;
end $$;

create function calendar_reminder_after_write() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='UPDATE' and new.reminder_revision=old.reminder_revision then return new; end if;
  if tg_op<>'INSERT' then
    update notification_jobs set status='cancelled',reason='Calendar item changed or deleted',updated_at=now()
      where user_id=old.user_id and payload->>'kind'='calendar_reminder'
        and payload->'data'->>'calendar_event_id'=old.id::text and status in ('scheduled','sending');
  end if;
  if tg_op<>'DELETE' then perform queue_calendar_reminders(new,now()); return new; end if;
  return old;
end $$;
create trigger calendar_reminder_validate before insert or update on calendar_events for each row execute function calendar_reminder_before_write();
create trigger calendar_reminder_queue after insert or update or delete on calendar_events for each row execute function calendar_reminder_after_write();

-- Invoked by the one existing server clock. Lock the series while queuing so
-- concurrent edits/deletes cannot leave obsolete jobs behind.
create function refresh_calendar_reminders() returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare e calendar_events;
begin
  for e in select * from calendar_events where recurrence<>'once' for update skip locked loop
    perform queue_calendar_reminders(e,now());
  end loop;
end $$;
revoke all on function queue_calendar_reminders(calendar_events,timestamptz) from public,anon,authenticated;
revoke all on function refresh_calendar_reminders() from public,anon,authenticated;
grant execute on function refresh_calendar_reminders() to service_role;
-- Trigger functions are internal, not exposed callable RPCs. PostgreSQL
-- invokes them via the registered triggers, not via authenticated EXECUTE.
revoke all on function calendar_reminder_after_write() from public,anon,authenticated;
revoke all on function calendar_reminder_before_write() from public,anon,authenticated;
