-- =====================================================================
-- MyPro — 0028 Habits: "N times a week"
--
-- A habit can now ask for a number of completions per Monday–Sunday week
-- (any days), e.g. 3× a week. frequency_type gains 'times_per_week' and the
-- target lives in its own column. The streak counts weeks that hit the
-- target; that logic lives in the habit engine (shared/src/habits.ts).
--
-- APPLY BY HAND in the Supabase SQL editor, after 0027. Safe to re-run.
-- =====================================================================

alter table habits
  add column if not exists weekly_target smallint
  check (weekly_target is null or weekly_target between 1 and 7);

alter table habits drop constraint if exists habits_frequency_type_check;
alter table habits add constraint habits_frequency_type_check
  check (frequency_type in ('daily', 'every_n_days', 'weekly', 'custom', 'times_per_week'));

-- A weekly-target habit must say how many.
alter table habits drop constraint if exists habits_weekly_target_required;
alter table habits add constraint habits_weekly_target_required
  check (frequency_type <> 'times_per_week' or weekly_target is not null);
