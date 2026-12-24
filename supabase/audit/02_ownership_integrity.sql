-- MyPro production database health audit. Read-only; no personal row contents.
-- Paste this complete file into a NEW Supabase SQL Editor query and run it.
-- The final statement must be COMMIT; do not paste the GitHub line numbers.
begin transaction read only;
set local statement_timeout = '45s';

with ownership_checks as (
  select 'agent_plan_steps.plan_id -> agent_plans' as relationship, count(*) as mismatches from public.agent_plan_steps c join public.agent_plans p on p.id=c.plan_id where c.user_id is distinct from p.user_id
  union all select 'agent_plan_steps.invocation_id -> skill_invocations', count(*) from public.agent_plan_steps c join public.skill_invocations p on p.id=c.invocation_id where c.user_id is distinct from p.user_id
  union all select 'agent_plan_steps receipt missing',count(*) from public.agent_plan_steps c left join public.skill_invocations p on p.id=c.invocation_id where c.invocation_id is not null and p.id is null
  union all select 'notification_deliveries current device owner',count(*) from public.notification_deliveries d join public.notification_jobs j on j.id=d.job_id join public.device_tokens t on t.id=d.device_id where j.user_id is distinct from t.user_id
  union all select 'agent_plans.conversation_id -> assistant_conversations' as relationship, count(*) as mismatches from public.agent_plans c join public.assistant_conversations p on p.id=c.conversation_id where c.user_id is distinct from p.user_id
  union all select 'annotations.library_item_id -> library_items' as relationship, count(*) as mismatches from public.annotations c join public.library_items p on p.id=c.library_item_id where c.user_id is distinct from p.user_id
  union all select 'assistant_messages.conversation_id -> assistant_conversations' as relationship, count(*) as mismatches from public.assistant_messages c join public.assistant_conversations p on p.id=c.conversation_id where c.user_id is distinct from p.user_id
  union all select 'bookmarks.library_item_id -> library_items' as relationship, count(*) as mismatches from public.bookmarks c join public.library_items p on p.id=c.library_item_id where c.user_id is distinct from p.user_id
  union all select 'calendar_events.category_id -> event_categories' as relationship, count(*) as mismatches from public.calendar_events c join public.event_categories p on p.id=c.category_id where c.user_id is distinct from p.user_id
  union all select 'email_insights.email_message_id -> email_messages' as relationship, count(*) as mismatches from public.email_insights c join public.email_messages p on p.id=c.email_message_id where c.user_id is distinct from p.user_id
  union all select 'email_labels.gmail_account_id -> gmail_accounts' as relationship, count(*) as mismatches from public.email_labels c join public.gmail_accounts p on p.id=c.gmail_account_id where c.user_id is distinct from p.user_id
  union all select 'email_messages.gmail_account_id -> gmail_accounts' as relationship, count(*) as mismatches from public.email_messages c join public.gmail_accounts p on p.id=c.gmail_account_id where c.user_id is distinct from p.user_id
  union all select 'habit_insights.habit_id -> habits' as relationship, count(*) as mismatches from public.habit_insights c join public.habits p on p.id=c.habit_id where c.user_id is distinct from p.user_id
  union all select 'habit_logs.habit_id -> habits' as relationship, count(*) as mismatches from public.habit_logs c join public.habits p on p.id=c.habit_id where c.user_id is distinct from p.user_id
  union all select 'interest_findings.interest_id -> interests' as relationship, count(*) as mismatches from public.interest_findings c join public.interests p on p.id=c.interest_id where c.user_id is distinct from p.user_id
  union all select 'library_revisions.library_item_id -> library_items' as relationship, count(*) as mismatches from public.library_revisions c join public.library_items p on p.id=c.library_item_id where c.user_id is distinct from p.user_id
  union all select 'listening_sessions.library_item_id -> library_items' as relationship, count(*) as mismatches from public.listening_sessions c join public.library_items p on p.id=c.library_item_id where c.user_id is distinct from p.user_id
  union all select 'notification_jobs.notification_id -> notifications' as relationship, count(*) as mismatches from public.notification_jobs c join public.notifications p on p.id=c.notification_id where c.user_id is distinct from p.user_id
  union all select 'notifications.schedule_id -> assistant_schedules' as relationship, count(*) as mismatches from public.notifications c join public.assistant_schedules p on p.id=c.schedule_id where c.user_id is distinct from p.user_id
  union all select 'pending_actions.invocation_id -> skill_invocations' as relationship, count(*) as mismatches from public.pending_actions c join public.skill_invocations p on p.id=c.invocation_id where c.user_id is distinct from p.user_id
  union all select 'reading_sessions.library_item_id -> library_items' as relationship, count(*) as mismatches from public.reading_sessions c join public.library_items p on p.id=c.library_item_id where c.user_id is distinct from p.user_id
  union all select 'schedule_runs.schedule_id -> assistant_schedules' as relationship, count(*) as mismatches from public.schedule_runs c join public.assistant_schedules p on p.id=c.schedule_id where c.user_id is distinct from p.user_id
  union all select 'skill_invocations.conversation_id -> assistant_conversations' as relationship, count(*) as mismatches from public.skill_invocations c join public.assistant_conversations p on p.id=c.conversation_id where c.user_id is distinct from p.user_id
  union all select 'skill_invocations.message_id -> assistant_messages' as relationship, count(*) as mismatches from public.skill_invocations c join public.assistant_messages p on p.id=c.message_id where c.user_id is distinct from p.user_id
  union all select 'annotation_tags both owners', count(*) from public.annotation_tags j join public.annotations a on a.id=j.annotation_id join public.tags t on t.id=j.tag_id where a.user_id is distinct from t.user_id
  union all select 'task_tags both owners', count(*) from public.task_tags j join public.tasks a on a.id=j.task_id join public.tags t on t.id=j.tag_id where a.user_id is distinct from t.user_id
  union all select 'collection_items both owners', count(*) from public.collection_items j join public.collections a on a.id=j.collection_id join public.library_items t on t.id=j.library_item_id where a.user_id is distinct from t.user_id
  union all select 'email_message_labels both accounts', count(*) from public.email_message_labels j join public.email_messages a on a.id=j.email_message_id join public.email_labels t on t.id=j.email_label_id where a.user_id is distinct from t.user_id or a.gmail_account_id is distinct from t.gmail_account_id
)
select jsonb_build_object(
  'ownership_mismatch_counts',(select jsonb_agg(to_jsonb(c) order by relationship) from ownership_checks c)
) as mypro_database_health;

commit;
