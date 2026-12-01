-- =====================================================================
-- MyPro — 0029 Habits: "Show every day"
--
-- Per habit: whether it stays on the daily list every day (true), or only
-- while it is still owed and on days it was ticked (false, the default).
-- Purely presentational — streaks, reminders and the today-lock ignore it.
--
-- APPLY BY HAND in the Supabase SQL editor, after 0028. Safe to re-run.
-- =====================================================================

alter table habits
  add column if not exists show_every_day boolean not null default false;
