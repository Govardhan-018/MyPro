-- Additive, service-role only. Retain operation hashes after deletion;
-- existing scheduler transaction gateway still owns all actual changes.
create table public.offline_schedule_receipts(
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  operation_id uuid not null,
  schedule_id uuid not null,
  request_hash text not null,
  created_at timestamptz not null default now(),
  primary key(user_id,operation_id)
);
alter table public.offline_schedule_receipts enable row level security;
revoke all on public.offline_schedule_receipts from public,anon,authenticated;
grant select,insert on public.offline_schedule_receipts to service_role;

create function public.mutate_offline_schedule(p_user uuid,p_operation uuid,p_id uuid,p_expected uuid,p_action text,p_body jsonb,p_days integer[],p_next timestamptz)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  s assistant_schedules;
  fingerprint text := md5(jsonb_build_array(p_id,p_expected,p_action,p_body,p_days)::text);
  previous text;
  inserted uuid;
begin
  if p_user is null or p_operation is null or p_id is null or p_action is null or p_action not in ('create','edit','delete') then
    raise exception 'Invalid offline schedule change';
  end if;
  if p_action <> 'delete' and (coalesce(p_body->>'action_type','') not in ('notify','chat_message') or coalesce(p_body->>'channel','') not in ('push','in_app')) then
    raise exception 'Offline schedule type not supported';
  end if;
  insert into offline_schedule_receipts(user_id,operation_id,schedule_id,request_hash)
    values(p_user,p_operation,p_id,fingerprint) on conflict(user_id,operation_id) do nothing returning operation_id into inserted;
  if inserted is null then
    select request_hash into previous from offline_schedule_receipts where user_id=p_user and operation_id=p_operation;
    if previous is distinct from fingerprint then raise exception 'Offline schedule receipt conflicts'; end if;
    return p_id;
  end if;
  -- The existing save gateway acquires this same lock first; preserve lock order.
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,1));
  select * into s from assistant_schedules where id=p_id for update;
  if p_action='create' then
    if found then raise exception 'Offline schedule id already exists'; end if;
    if p_expected is not null then raise exception 'Invalid create revision'; end if;
    perform save_schedule_v2(p_user,p_id,p_body,p_days,p_next,true);
  else
    if not found or s.user_id<>p_user then raise exception 'Schedule not found'; end if;
    if s.action_type not in ('notify','chat_message') or s.channel not in ('push','in_app') then raise exception 'Offline schedule type not supported'; end if;
    if s.revision is distinct from p_expected then raise exception 'Schedule version conflicts'; end if;
    if p_action='delete' then
      if not delete_schedule_v2(p_user,p_id) then raise exception 'Schedule not found'; end if;
    else
      perform save_schedule_v2(p_user,p_id,p_body,p_days,p_next,false);
    end if;
  end if;
  return p_id;
end $$;
revoke execute on function public.mutate_offline_schedule(uuid,uuid,uuid,uuid,text,jsonb,integer[],timestamptz) from public,anon,authenticated;
grant execute on function public.mutate_offline_schedule(uuid,uuid,uuid,uuid,text,jsonb,integer[],timestamptz) to service_role;
