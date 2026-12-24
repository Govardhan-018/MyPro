-- MyPro database health audit. READ ONLY; run on the Supabase SQL editor
-- AFTER migrations 0033-0035 have been applied (also works after 0036-0038). No DDL, mutation, secrets,
-- individual record identifiers, message text, or health record contents.
-- All counts are aggregated; pg_stat values are estimates since last reset.
-- Prefer an isolated staging copy or a quiet period: the exact checks scan tables.
begin transaction read only;
set local statement_timeout = '45s';

with app_tables as (
  select c.oid,c.relname,c.relrowsecurity,c.relforcerowsecurity
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p')
), table_sizes as (
  select t.relname as table_name,
    pg_total_relation_size(t.oid) as total_bytes,
    pg_table_size(t.oid) as table_toast_bytes,
    pg_indexes_size(t.oid) as index_bytes,
    coalesce(s.n_live_tup,0) as estimated_live_rows,
    coalesce(s.n_dead_tup,0) as estimated_dead_rows,
    s.last_autovacuum,s.last_autoanalyze,
    t.relrowsecurity as rls_enabled,
    exists(select 1 from pg_constraint c where c.conrelid=t.oid and c.contype='p') as has_primary_key
  from app_tables t left join pg_stat_user_tables s on s.relid=t.oid
), fk_gaps as (
  -- A partial index can be sufficient for some nullable foreign keys; review
  -- usage and query plans before adding any index.
  select c.conrelid::regclass::text as child,c.conname as constraint_name,
    pg_get_constraintdef(c.oid) as definition
  from pg_constraint c join app_tables t on t.oid=c.conrelid
  where c.contype='f' and not exists (
    select 1 from pg_index i where i.indrelid=c.conrelid and i.indisvalid and i.indpred is null
    and i.indnkeyatts>=cardinality(c.conkey)
    and (select array_agg(x order by x) from unnest(i.indkey::smallint[]) with ordinality k(x,ord) where ord<=cardinality(c.conkey)) =
        (select array_agg(x order by x) from unnest(c.conkey) x)
  )
), duplicate_indexes as (
  -- Exact equal key/index shape candidates only. No recommendation to drop.
  select a.indrelid::regclass::text as table_name,
    a.indexrelid::regclass::text as index_one,b.indexrelid::regclass::text as index_two
  from pg_index a join pg_index b on a.indrelid=b.indrelid and a.indexrelid<b.indexrelid
  join app_tables t on t.oid=a.indrelid
  join pg_class ia on ia.oid=a.indexrelid join pg_class ib on ib.oid=b.indexrelid
  where a.indkey::text=b.indkey::text and a.indclass::text=b.indclass::text
    and a.indcollation::text=b.indcollation::text and a.indoption::text=b.indoption::text
    and a.indnkeyatts=b.indnkeyatts and a.indisunique=b.indisunique
    and a.indnullsnotdistinct=b.indnullsnotdistinct and ia.relam=ib.relam
    and a.indpred::text is not distinct from b.indpred::text
    and a.indexprs::text is not distinct from b.indexprs::text
), ownership_checks as (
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
), duplicate_candidates as (
  -- Count excess rows in plausible duplicate groups; meaningful editions,
  -- repeated events, and distinct user-authored items can share the same label.
  select 'library_items normalized title+creator+type' as candidate,coalesce(sum(n-1),0)::bigint as extra_rows
    from (select count(*) n from public.library_items group by user_id,type,lower(btrim(title)),lower(btrim(coalesce(creator,''))) having count(*)>1) d
  union all select 'tags normalized name',coalesce(sum(n-1),0)::bigint
    from (select count(*) n from public.tags group by user_id,lower(btrim(name)) having count(*)>1) d
  union all select 'collections normalized name',coalesce(sum(n-1),0)::bigint
    from (select count(*) n from public.collections group by user_id,lower(btrim(name)) having count(*)>1) d
  union all select 'event_categories normalized name',coalesce(sum(n-1),0)::bigint
    from (select count(*) n from public.event_categories group by user_id,lower(btrim(name)) having count(*)>1) d
  union all select 'interests normalized entity',coalesce(sum(n-1),0)::bigint
    from (select count(*) n from public.interests group by user_id,category,lower(btrim(entity)) having count(*)>1) d
  union all select 'gmail_accounts normalized address',coalesce(sum(n-1),0)::bigint
    from (select count(*) n from public.gmail_accounts group by user_id,lower(btrim(email)) having count(*)>1) d
  union all select 'memory_episodes identical time window',coalesce(sum(n-1),0)::bigint
    from (select count(*) n from public.memory_episodes where period_start is not null and period_end is not null group by user_id,period_start,period_end having count(*)>1) d
  union all select 'device_tokens same token across accounts (review only)',coalesce(sum(n-1),0)::bigint
    from (select count(*) n from public.device_tokens group by channel_type,token having count(*)>1) d
), library_integrity as (
  select 'wrong book subtype' as issue,count(*) as affected from public.book_details d join public.library_items l on l.id=d.library_item_id where l.type<>'book'
  union all select 'wrong podcast subtype',count(*) from public.podcast_details d join public.library_items l on l.id=d.library_item_id where l.type<>'podcast'
  union all select 'wrong article subtype',count(*) from public.article_details d join public.library_items l on l.id=d.library_item_id where l.type<>'article'
  union all select 'wrong note subtype',count(*) from public.note_details d join public.library_items l on l.id=d.library_item_id where l.type<>'note'
  union all select 'library item missing expected detail (review)',count(*) from public.library_items l
    where (l.type='book' and not exists(select 1 from public.book_details d where d.library_item_id=l.id))
       or (l.type='podcast' and not exists(select 1 from public.podcast_details d where d.library_item_id=l.id))
       or (l.type='article' and not exists(select 1 from public.article_details d where d.library_item_id=l.id))
       or (l.type='note' and not exists(select 1 from public.note_details d where d.library_item_id=l.id))
  union all select 'book progress differs from known page position (review)',count(*) from public.book_details d join public.library_items l on l.id=d.library_item_id
    where l.type='book' and d.total_pages>0 and d.current_page is not null and abs(l.progress-round(100.0*d.current_page/d.total_pages))>1
  union all select 'podcast progress differs from known playback position (review)',count(*) from public.podcast_details d join public.library_items l on l.id=d.library_item_id
    where l.type='podcast' and d.duration_seconds>0 and abs(l.progress-round(100.0*d.current_time_seconds/d.duration_seconds))>1
), storage_integrity as (
  -- Counts only; never manipulate storage.objects. Canonical paths of any
  -- current library item are protected even if confirmation is still pending.
  select 'pdf-text objects with no live item or recorded reference' as issue,count(*) as affected
  from storage.objects o where o.bucket_id='pdf-text'
    and not exists(select 1 from public.book_details d where d.pdf_json_path=o.name)
    and not exists(select 1 from public.library_items l where l.user_id::text||'/'||l.id::text||'.json'=o.name)
  union all select 'book PDF paths without matching storage metadata',count(*) from public.book_details d
    where d.pdf_json_path is not null and not exists(select 1 from storage.objects o where o.bucket_id='pdf-text' and o.name=d.pdf_json_path)
), reference_review as (
  -- Polymorphic IDs and JSON references are not protected by normal FKs.
  -- Only understood targets are tested; do not treat other types as obsolete.
  select 'item_sources task target missing or wrong owner' as issue,count(*) as affected
  from public.item_sources s where s.target_type='task' and not exists(select 1 from public.tasks t where t.id=s.target_id and t.user_id=s.user_id)
  union all select 'item_sources calendar target missing or wrong owner',count(*) from public.item_sources s where s.target_type='calendar_event' and not exists(select 1 from public.calendar_events t where t.id=s.target_id and t.user_id=s.user_id)
  union all select 'item_sources library target missing or wrong owner',count(*) from public.item_sources s where s.target_type='library_item' and not exists(select 1 from public.library_items t where t.id=s.target_id and t.user_id=s.user_id)
  union all select 'active job references absent or foreign schedule (investigate)',count(*) from public.notification_jobs j
    where j.status in ('scheduled','sending') and j.payload->>'scheduleId' is not null
    and not exists(select 1 from public.assistant_schedules s where s.id::text=j.payload->>'scheduleId' and s.user_id=j.user_id)
  union all select 'delivery references retired device (can be valid history)',count(*) from public.notification_deliveries d
    where not exists(select 1 from public.device_tokens t where t.id=d.device_id)
), payload_sizes as (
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
  'observed_at_utc',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'database_bytes',pg_database_size(current_database()),
  'public_table_count',(select count(*) from app_tables),
  'public_tables_with_rls',(select count(*) from table_sizes where rls_enabled),
  'public_tables_with_pk',(select count(*) from table_sizes where has_primary_key),
  'public_index_count',(select count(*) from pg_index i join app_tables t on t.oid=i.indrelid),
  'public_fk_count',(select count(*) from pg_constraint c join app_tables t on t.oid=c.conrelid where c.contype='f'),
  'database_table_sizes',(select jsonb_agg(to_jsonb(t) order by total_bytes desc,table_name) from table_sizes t),
  'foreign_key_index_review',coalesce((select jsonb_agg(to_jsonb(f) order by child,constraint_name) from fk_gaps f),'[]'::jsonb),
  'exact_duplicate_index_candidates',coalesce((select jsonb_agg(to_jsonb(i)) from duplicate_indexes i),'[]'::jsonb),
  'ownership_mismatch_counts',(select jsonb_agg(to_jsonb(c) order by relationship) from ownership_checks c),
  'possible_duplicate_counts',(select jsonb_agg(to_jsonb(c)) from duplicate_candidates c),
  'library_integrity',(select jsonb_agg(to_jsonb(c)) from library_integrity c),
  'storage_integrity',(select jsonb_agg(to_jsonb(c)) from storage_integrity c),
  'reference_review',(select jsonb_agg(to_jsonb(c)) from reference_review c),
  'payload_sizes',(select jsonb_agg(to_jsonb(c) order by value_bytes desc) from payload_sizes c),
  'retention_review',(select jsonb_agg(to_jsonb(c)) from cleanup_candidates c),
  'unused_table_review',(select jsonb_agg(to_jsonb(c)) from usage_candidates c)
) as mypro_database_health;

commit;

-- Optional: after reviewing the audit, independently verify existing jobs
-- and their execution in the Supabase cron dashboard. No job is run here.
-- select jobid, jobname, schedule, active from cron.job
--   where jobname like 'mypro-%' or jobname='prune-proactive-history';
-- select jobid, status, start_time, end_time from cron.job_run_details
--   where jobid in (select jobid from cron.job where jobname like 'mypro-%'
--       or jobname='prune-proactive-history') order by start_time desc limit 50;
