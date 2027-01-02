-- A small, owner-scoped receipt (not a copy of event content). It survives
-- deletion of an event so delayed retries cannot resurrect it.
create table public.offline_calendar_receipts (
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  operation_id uuid not null,
  event_id uuid not null,
  request_hash text not null,
  created_at timestamptz not null default now(),
  primary key (user_id,operation_id)
);
alter table public.offline_calendar_receipts enable row level security;
create policy offline_calendar_receipts_read on public.offline_calendar_receipts
  for select to authenticated using (user_id = auth.uid());
create policy offline_calendar_receipts_insert on public.offline_calendar_receipts
  for insert to authenticated with check (user_id = auth.uid());
revoke all on public.offline_calendar_receipts from public, anon, authenticated;
grant select, insert on public.offline_calendar_receipts to authenticated;

-- SECURITY INVOKER: both the event and receipt are subject to owner RLS.
-- The receipt and event (including the existing reminder trigger) commit or
-- roll back together. One-shot modern reminders only; no legacy replacement.
create function public.create_offline_calendar_event(p_event jsonb)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  uid uuid := auth.uid();
  eid uuid := (p_event->>'id')::uuid;
  fingerprint text := md5(p_event::text);
  inserted uuid;
  previous_hash text;
begin
  if uid is null or eid is null then raise exception 'Sign in and supply an event id'; end if;
  if coalesce(p_event->>'recurrence','once') <> 'once' then raise exception 'Offline recurring event not supported'; end if;
  insert into public.offline_calendar_receipts(user_id,operation_id,event_id,request_hash)
    values(uid,eid,eid,fingerprint)
    on conflict (user_id,operation_id) do nothing returning event_id into inserted;
  if inserted is null then
    select request_hash into previous_hash from public.offline_calendar_receipts where user_id=uid and operation_id=eid;
    if previous_hash is distinct from fingerprint then raise exception 'Offline event receipt conflicts'; end if;
    if not exists(select 1 from public.calendar_events where id=eid and user_id=uid) then
      raise exception 'Previously synced event no longer exists; not recreated';
    end if;
    return eid;
  end if;
  insert into public.calendar_events(id,user_id,title,description,starts_at,ends_at,all_day,location,kind,category_id,
    reminder_offset_minutes,reminder_at,reminder_timezone,recurrence)
  values(eid,uid,p_event->>'title',p_event->>'description',(p_event->>'starts_at')::timestamptz,
    (p_event->>'ends_at')::timestamptz,coalesce((p_event->>'all_day')::boolean,false),p_event->>'location',
    coalesce(p_event->>'kind','event'),(p_event->>'category_id')::uuid,(p_event->>'reminder_offset_minutes')::integer,
    (p_event->>'reminder_at')::timestamptz,p_event->>'reminder_timezone','once');
  return eid;
end $$;
revoke all on function public.create_offline_calendar_event(jsonb) from public, anon;
grant execute on function public.create_offline_calendar_event(jsonb) to authenticated;

-- Version-checked mutations on confirmed non-recurring events. A successful
-- receipt survives deletion and protects timeout-after-commit retries.
create function public.mutate_offline_calendar_event(p_operation uuid,p_event uuid,p_expected timestamptz,p_action text,p_patch jsonb)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  uid uuid := auth.uid();
  fingerprint text := md5(jsonb_build_array(p_event,p_expected,p_action,p_patch)::text);
  inserted uuid;
  previous_hash text;
  existing public.calendar_events%rowtype;
  changed public.calendar_events%rowtype;
  start_window timestamptz;
begin
  if uid is null or p_operation is null or p_event is null or p_expected is null or (p_action is null or p_action not in ('edit','delete','complete','uncomplete')) then
    raise exception 'Invalid offline calendar operation';
  end if;
  insert into public.offline_calendar_receipts(user_id,operation_id,event_id,request_hash)
    values(uid,p_operation,p_event,fingerprint) on conflict(user_id,operation_id) do nothing returning operation_id into inserted;
  if inserted is null then
    select request_hash into previous_hash from public.offline_calendar_receipts where user_id=uid and operation_id=p_operation;
    if previous_hash is distinct from fingerprint then raise exception 'Offline event receipt conflicts'; end if;
    return p_event;
  end if;
  select * into existing from public.calendar_events where id=p_event and user_id=uid for update;
  if not found then
    if p_action='delete' then return p_event; end if;
    raise exception 'Calendar event no longer exists';
  end if;
  if existing.updated_at is distinct from p_expected then raise exception 'Calendar event version conflicts'; end if;
  if existing.recurrence <> 'once' then raise exception 'Repeating events require a connection'; end if;
  if p_action='delete' then
    delete from public.calendar_events where id=p_event and user_id=uid;
  elsif p_action='complete' then
    start_window := existing.starts_at + case when existing.all_day then interval '24 hours' else interval '12 hours' end;
    if now()<existing.starts_at or now()>start_window then raise exception 'Completion window is closed'; end if;
    update public.calendar_events set completed_at=coalesce(completed_at,now()) where id=p_event and user_id=uid;
  elsif p_action='uncomplete' then
    update public.calendar_events set completed_at=null where id=p_event and user_id=uid;
  else
    if now() >= existing.starts_at + (case when existing.all_day then interval '24 hours' else interval '0 hours' end) then raise exception 'Event can no longer be edited'; end if;
    if exists(select 1 from public.event_reminders where calendar_event_id=p_event) then raise exception 'Legacy reminder edits require a connection'; end if;
    if coalesce(p_patch->>'recurrence','once')<>'once' then raise exception 'Repeating events require a connection'; end if;
    changed := jsonb_populate_record(existing,p_patch);
    update public.calendar_events set title=changed.title,description=changed.description,
      starts_at=changed.starts_at,ends_at=changed.ends_at,all_day=changed.all_day,location=changed.location,
      kind=changed.kind,category_id=changed.category_id,reminder_offset_minutes=changed.reminder_offset_minutes,reminder_at=changed.reminder_at,
      reminder_timezone=changed.reminder_timezone where id=p_event and user_id=uid;
  end if;
  return p_event;
end $$;
revoke all on function public.mutate_offline_calendar_event(uuid,uuid,timestamptz,text,jsonb) from public, anon;
grant execute on function public.mutate_offline_calendar_event(uuid,uuid,timestamptz,text,jsonb) to authenticated;
