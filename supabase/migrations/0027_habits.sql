-- =====================================================================
-- MyPro — 0027 Habits
--
--   habits          — one row per habit: what, how often, and its own daily
--                     reminder. Binary only: done or not, never a count.
--   habit_days      — the weekdays of a custom weekly schedule (Mon/Wed/Fri).
--                     Multivalued → its own table (4NF), as with
--                     assistant_schedule_days.
--   habit_logs      — one row per habit per local date it was done. The
--                     unique (habit_id, completed_date) makes "done today"
--                     idempotent. Only today's row may ever be written or
--                     removed — enforced in the API (backend-render habits
--                     module), because "today" depends on the user's zone
--                     and the clock, not the schema.
--   habit_insights  — the AI coach line, cached per habit. Regenerated only
--                     when its cache key (today|streak|log count) changes.
--
-- Isolation: habit reminders live ONLY here (reminder_enabled, reminder_time,
-- last_notified_date). They never write calendar_events, event_reminders or
-- assistant_schedules, so they never appear on the Calendar or Today's list.
--
-- APPLY BY HAND in the Supabase SQL editor — a commit does not run migrations.
-- Safe to re-run.
-- =====================================================================

create table if not exists habits (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references profiles(user_id) on delete cascade,
  title              text not null check (char_length(title) between 1 and 80),
  icon               text not null default 'sparkles',
  accent_color       text not null default 'lavender',
  frequency_type     text not null default 'daily'
                     check (frequency_type in ('daily', 'every_n_days', 'weekly', 'custom')),
  interval_days      int not null default 1 check (interval_days between 1 and 365),
  -- The local date tracking began: nothing before it can be "missed".
  start_date         date not null default current_date,
  reminder_enabled   boolean not null default false,
  reminder_time      time,
  -- The local date the reminder last fired; once per day, never twice.
  last_notified_date date,
  archived           boolean not null default false,
  sort_order         int not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists habits_user_active
  on habits (user_id, sort_order, created_at)
  where archived = false;

-- The reminder sweep: only habits that can actually fire.
create index if not exists habits_reminder_due
  on habits (reminder_time)
  where reminder_enabled = true and archived = false;

create table if not exists habit_days (
  habit_id    uuid not null references habits(id) on delete cascade,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  primary key (habit_id, day_of_week)
);

create table if not exists habit_logs (
  id             uuid primary key default gen_random_uuid(),
  habit_id       uuid not null references habits(id) on delete cascade,
  user_id        uuid not null references profiles(user_id) on delete cascade,
  completed_date date not null,
  completed_at   timestamptz not null default now(),
  unique (habit_id, completed_date)
);

create index if not exists habit_logs_user_date
  on habit_logs (user_id, completed_date desc);

create table if not exists habit_insights (
  habit_id   uuid primary key references habits(id) on delete cascade,
  user_id    uuid not null references profiles(user_id) on delete cascade,
  cache_key  text not null,
  text       text not null,
  created_at timestamptz not null default now()
);

-- ---- updated_at ------------------------------------------------------
drop trigger if exists habits_set_updated_at on habits;
create trigger habits_set_updated_at before update on habits
  for each row execute function set_updated_at();

-- ---- RLS: default deny, owner-only -----------------------------------
do $$
declare t text;
begin
  foreach t in array array['habits', 'habit_logs', 'habit_insights'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists %1$I_owner_select on %1$I', t);
    execute format('drop policy if exists %1$I_owner_insert on %1$I', t);
    execute format('drop policy if exists %1$I_owner_update on %1$I', t);
    execute format('drop policy if exists %1$I_owner_delete on %1$I', t);
    execute format('create policy %1$I_owner_select on %1$I for select using (user_id = auth.uid())', t);
    execute format('create policy %1$I_owner_insert on %1$I for insert with check (user_id = auth.uid())', t);
    execute format('create policy %1$I_owner_update on %1$I for update using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    execute format('create policy %1$I_owner_delete on %1$I for delete using (user_id = auth.uid())', t);
  end loop;
end $$;

-- habit_days has no user_id: ownership is through the parent habit.
alter table habit_days enable row level security;
alter table habit_days force row level security;
drop policy if exists habit_days_owner_select on habit_days;
drop policy if exists habit_days_owner_insert on habit_days;
drop policy if exists habit_days_owner_delete on habit_days;
create policy habit_days_owner_select on habit_days for select
  using (exists (select 1 from habits h where h.id = habit_id and h.user_id = auth.uid()));
create policy habit_days_owner_insert on habit_days for insert
  with check (exists (select 1 from habits h where h.id = habit_id and h.user_id = auth.uid()));
create policy habit_days_owner_delete on habit_days for delete
  using (exists (select 1 from habits h where h.id = habit_id and h.user_id = auth.uid()));

-- A log must belong to a habit of the same user.
create or replace function habit_logs_same_owner() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from habits h where h.id = new.habit_id and h.user_id = new.user_id) then
    raise exception 'habit_logs.user_id must match the habit owner';
  end if;
  return new;
end $$;

drop trigger if exists habit_logs_owner_check on habit_logs;
create trigger habit_logs_owner_check before insert or update on habit_logs
  for each row execute function habit_logs_same_owner();
