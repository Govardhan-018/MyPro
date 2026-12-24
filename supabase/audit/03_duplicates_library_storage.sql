-- MyPro production database health audit. Read-only; no personal row contents.
-- Paste this complete file into a NEW Supabase SQL Editor query and run it.
-- The final statement must be COMMIT; do not paste the GitHub line numbers.
begin transaction read only;
set local statement_timeout = '45s';

with duplicate_candidates as (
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
)
select jsonb_build_object(
  'possible_duplicate_counts',(select jsonb_agg(to_jsonb(c)) from duplicate_candidates c),
  'library_integrity',(select jsonb_agg(to_jsonb(c)) from library_integrity c),
  'storage_integrity',(select jsonb_agg(to_jsonb(c)) from storage_integrity c),
  'reference_review',(select jsonb_agg(to_jsonb(c)) from reference_review c)
) as mypro_database_health;

commit;
