-- MyPro production database health audit. Read-only; no personal row contents.
-- Paste this complete file into a NEW Supabase SQL Editor query and run it.
-- The final statement must be COMMIT; do not paste the GitHub line numbers.
begin transaction read only;
set local statement_timeout = '45s';

with payload_sizes as (
  -- pg_column_size describes stored values, not a total table or exact
  -- reclaimable bytes. These aggregates locate potentially large payloads.
  select 'skill_invocations.args + result' as field,coalesce(sum(coalesce(pg_column_size(args),0)::bigint+coalesce(pg_column_size(result),0)),0) as value_bytes from public.skill_invocations
  union all select 'assistant_messages.tool_payload + blocks',coalesce(sum(coalesce(pg_column_size(tool_payload),0)::bigint+coalesce(pg_column_size(blocks),0)),0) from public.assistant_messages
  union all select 'agent_plans.request + routing',coalesce(sum(coalesce(pg_column_size(request),0)::bigint+coalesce(pg_column_size(routing),0)),0) from public.agent_plans
  union all select 'notification_jobs.payload',coalesce(sum(pg_column_size(payload)::bigint),0) from public.notification_jobs
  union all select 'research_cache.payload',coalesce(sum(pg_column_size(payload)::bigint),0) from public.research_cache
  union all select 'library_revisions pending checkpoints',coalesce(sum(coalesce(pg_column_size(pending_content),0)::bigint+coalesce(pg_column_size(generation_state),0)),0) from public.library_revisions
  union all select 'pending_actions.args + result',coalesce(sum(coalesce(pg_column_size(args),0)::bigint+coalesce(pg_column_size(result),0)),0) from public.pending_actions
), cleanup_candidates as (
  -- Existing policy windows: report, not DELETE. Note that some existing
  -- windows may be unsafe for unread or not-yet-summarized user content.
  select 'existing' as policy,'research_cache' as table_name,'expired TTL' as proposed_rule,count(*) as eligible_rows from public.research_cache where expires_at<now()
  union all select 'existing','service_pings','older than 14 days',count(*) from public.service_pings where created_at<now()-interval '14 days'
  union all select 'existing','research_usage','older than 90 days',count(*) from public.research_usage where created_at<now()-interval '90 days'
  union all select 'existing','proactive_dispatch_log','older than 60 days',count(*) from public.proactive_dispatch_log where created_at<now()-interval '60 days'
  union all select 'existing','interest_profile','last signal older than 180 days',count(*) from public.interest_profile where last_signal_at<now()-interval '180 days'
  union all select 'existing','schedule_runs','older than 120 days',count(*) from public.schedule_runs where ran_at<now()-interval '120 days'
  union all select 'existing','interest_findings','older than 120 days',count(*) from public.interest_findings where created_at<now()-interval '120 days'
  union all select 'existing','interventions','older than 180 days',count(*) from public.interventions where created_at<now()-interval '180 days'
  union all select 'review','audit_log','older than 365 days; preserve after 0037',count(*) from public.audit_log where created_at<now()-interval '365 days'
  union all select 'review','skill_invocations','older than 180 days; preserve after 0037',count(*) from public.skill_invocations where created_at<now()-interval '180 days'
  union all select 'review','notifications','read and older than 180 days only',count(*) from public.notifications where read_at is not null and created_at<now()-interval '180 days'
  union all select 'review','notifications','UNREAD formerly eligible under 0019; preserve',count(*) from public.notifications where read_at is null and created_at<now()-interval '180 days'
  union all select 'review','email_messages','older than 365 days formerly eligible under 0019; preserve after 0037',count(*) from public.email_messages where coalesce(internal_date,created_at)<now()-interval '365 days'
  union all select 'review','assistant_messages','older than 365 days formerly eligible under 0019; preserve after 0037',count(*) from public.assistant_messages where created_at<now()-interval '365 days'
  -- Additional proposed windows; do not activate without owner approval.
  union all select 'proposed','notification_jobs','terminal jobs eligible for payload compaction; keep dedupe key',count(*) from public.notification_jobs j where j.status in ('sent','failed','cancelled','suppressed') and j.updated_at<now()-interval '180 days' and j.payload is distinct from '{"retired":true}'::jsonb and not exists(select 1 from public.notification_deliveries d where d.job_id=j.id and d.status in ('sending','uncertain'))
  union all select 'proposed','notification_deliveries','terminal child rows of same eligible jobs',count(*) from public.notification_deliveries d join public.notification_jobs j on j.id=d.job_id where j.status in ('sent','failed','cancelled','suppressed') and j.updated_at<now()-interval '180 days' and j.payload is distinct from '{"retired":true}'::jsonb and not exists(select 1 from public.notification_deliveries x where x.job_id=j.id and x.status in ('sending','uncertain'))
  union all select 'review','notification_jobs','uncertain older than 180 days; inspect, never blindly replay',count(*) from public.notification_jobs where status='uncertain' and updated_at<now()-interval '180 days'
  union all select 'proposed','pending_actions','rejected/expired payloads older than 90 days only',count(*) from public.pending_actions where state in ('rejected','expired') and coalesce(resolved_at,expires_at)<now()-interval '90 days' and (args is distinct from '{}'::jsonb or result is not null)
  union all select 'proposed','agent_plans','completed/failed older than 180 days without unresolved steps/approvals',count(*) from public.agent_plans p where p.status in ('completed','failed') and p.completed_at<now()-interval '180 days' and not exists(select 1 from public.agent_plan_steps s where s.plan_id=p.id and (s.status in ('pending','queued') or exists(select 1 from public.pending_actions a where a.invocation_id=s.invocation_id and a.state in ('pending','approved'))))
  union all select 'proposed','agent_plan_steps','child rows of same eligible plans',count(*) from public.agent_plan_steps s join public.agent_plans p on p.id=s.plan_id where p.status in ('completed','failed') and p.completed_at<now()-interval '180 days' and not exists(select 1 from public.agent_plan_steps x where x.plan_id=p.id and (x.status in ('pending','queued') or exists(select 1 from public.pending_actions a where a.invocation_id=x.invocation_id and a.state in ('pending','approved'))))
  union all select 'review','narrative_snapshots','beyond latest 8 per user; archive first',count(*) from (select row_number() over(partition by user_id order by generated_at desc,id desc) rn from public.narrative_snapshots) x where rn>8
  union all select 'review','device_tokens','not seen for 180 days; verify invalid before removal',count(*) from public.device_tokens where coalesce(last_seen_at,created_at)<now()-interval '180 days'
), usage_candidates as (
  -- No direct table reference found in current application source. This
  -- is not proof the data is unused; verify external integrations first.
  select 'email_attachments' as table_name,count(*) as rows_present from public.email_attachments
  union all select 'email_labels',count(*) from public.email_labels
  union all select 'email_message_labels',count(*) from public.email_message_labels
  union all select 'item_sources',count(*) from public.item_sources
  union all select 'system_jobs',count(*) from public.system_jobs
  union all select 'user_phone_numbers',count(*) from public.user_phone_numbers
)
select jsonb_build_object(
  'payload_sizes',(select jsonb_agg(to_jsonb(c) order by value_bytes desc) from payload_sizes c),
  'retention_review',(select jsonb_agg(to_jsonb(c)) from cleanup_candidates c),
  'unused_table_review',(select jsonb_agg(to_jsonb(c)) from usage_candidates c)
) as mypro_database_health;

commit;
