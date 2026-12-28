-- Server-owned durable daily cursor. Times are stored as timestamptz.
alter table public.habits add column if not exists next_run_at timestamptz;
create index if not exists habits_next_run on public.habits(next_run_at)
  where reminder_enabled and not archived and next_run_at is not null;

create or replace function public.habit_next_run(p_user uuid, p_time time, p_now timestamptz)
returns timestamptz language plpgsql stable set search_path=public,pg_catalog as $$
declare z text; candidate timestamptz; d date;
begin
  select timezone into z from public.profiles where user_id=p_user;
  if z is null or not exists(select 1 from pg_timezone_names where name=z) then z:='Asia/Kolkata'; end if;
  d:=(p_now at time zone z)::date;
  candidate:=(d+p_time) at time zone z;
  if candidate<=p_now then candidate:=((d+1)+p_time) at time zone z; end if;
  return candidate;
end $$;

create or replace function public.reset_habit_next_run() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
begin
  if not new.reminder_enabled or new.archived or new.reminder_time is null then new.next_run_at:=null;
  elsif TG_OP='UPDATE' and old.reminder_enabled=new.reminder_enabled and old.archived=new.archived and old.reminder_time is not distinct from new.reminder_time and old.user_id=new.user_id and old.next_run_at is not null then new.next_run_at:=old.next_run_at;
  else new.next_run_at:=public.habit_next_run(new.user_id,new.reminder_time,now()); end if;
  return new;
end $$;
drop trigger if exists habits_reset_clock on public.habits;
create trigger habits_reset_clock before insert or update of reminder_enabled,reminder_time,archived,user_id
on public.habits for each row execute function public.reset_habit_next_run();

create or replace function public.reset_habit_timezone_clock() returns trigger language plpgsql
set search_path=public,pg_catalog as $$
begin
  update public.habits set next_run_at=public.habit_next_run(new.user_id,reminder_time,now()) where user_id=new.user_id and reminder_enabled and not archived;
  return new;
end $$;
drop trigger if exists profiles_reset_habit_clock on public.profiles;
create trigger profiles_reset_habit_clock after update of timezone on public.profiles
for each row when(old.timezone is distinct from new.timezone) execute function public.reset_habit_timezone_clock();

update public.habits set reminder_time=reminder_time where reminder_enabled and not archived;

create table if not exists public.notification_scheduler_status (
  id integer primary key check(id=1),
  started_at timestamptz not null,
  finished_at timestamptz,
  status text not null,
  queued integer,
  reason text
);
alter table public.notification_scheduler_status enable row level security;
revoke all on public.notification_scheduler_status from anon,authenticated;
grant all on public.notification_scheduler_status to service_role;

-- A device acknowledgement is separate from gateway acceptance.
alter table public.notification_deliveries add column if not exists received_at timestamptz;
