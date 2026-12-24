-- Read-only production preview. Run in Supabase SQL editor as the database owner.
-- Share the result privately; it contains health titles. No changes are made.
begin transaction isolation level repeatable read read only;
set local timezone = 'UTC';
with recursive tree as (
  select r.id, r.user_id, r.id as episode_id, 0 as depth
  from public.health_records r where r.parent_record_id is null
  union all
  select r.id, r.user_id, t.episode_id, t.depth + 1
  from public.health_records r join tree t
    on r.parent_record_id = t.id and r.user_id = t.user_id
), ordered as (
  select r.*, t.episode_id,
    row_number() over (partition by t.episode_id order by r.started_on, t.depth, r.created_at, r.id)::int as position
  from tree t join public.health_records r on r.id = t.id
)
, snapshot as (
select jsonb_build_object(
  'health_records', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_records r), '[]'::jsonb),
  'health_symptoms', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_symptoms r), '[]'::jsonb),
  'health_medications', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_medications r), '[]'::jsonb),
  'health_documents', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_documents r), '[]'::jsonb)
) as payload
), grouped as (
  select episode_id, user_id, min(started_on) as started_on,
    (array_agg(ended_on order by position desc))[1] as ended_on,
    jsonb_agg(jsonb_build_object('id',id,'name',name,'date',started_on,'ended',ended_on,'severity',severity,
      'parent',parent_record_id,'medicines',(select count(*) from public.health_medications m where m.health_record_id=ordered.id),
      'symptoms',(select count(*) from public.health_symptoms s where s.health_record_id=ordered.id),
      'documents',(select count(*) from public.health_documents d where d.health_record_id=ordered.id)) order by position) as updates
  from ordered group by episode_id,user_id
), problems as (
  select r.id, r.name,
    case when t.id is null then 'Cycle, missing root or cross-owner parent'
         when r.started_on is null then 'Missing start date'
         when r.started_on > (now() at time zone coalesce((select z.name from public.profiles p2 join pg_catalog.pg_timezone_names z on z.name=p2.timezone where p2.user_id=r.user_id),'UTC'))::date then 'Future start date'
         when r.ended_on < r.started_on then 'End before start'
         when r.ended_on > (now() at time zone coalesce((select z.name from public.profiles p2 join pg_catalog.pg_timezone_names z on z.name=p2.timezone where p2.user_id=r.user_id),'UTC'))::date then 'Future end date'
         when p.started_on > r.started_on then 'Follow-up before parent'
    end as problem
  from public.health_records r left join tree t on t.id=r.id
  left join public.health_records p on p.id=r.parent_record_id
)
select jsonb_build_object(
  'approval_hash', md5(snapshot.payload::text),
  'before', (select jsonb_agg(jsonb_build_object('id',r.id,'title',r.name,'start',r.started_on,'end',r.ended_on,'parent',r.parent_record_id) order by r.started_on,r.created_at,r.id) from public.health_records r),
  'after', (select jsonb_agg(to_jsonb(g) order by g.started_on,g.episode_id) from grouped g),
  'problems', coalesce((select jsonb_agg(to_jsonb(p)) from problems p where problem is not null),'[]'::jsonb),
  'before_count', (select count(*) from public.health_records),
  'after_count', (select count(*) from grouped),
  'before_ongoing', (select count(*) from public.health_records where ended_on is null),
  'after_ongoing', (select count(*) from grouped where ended_on is null)
) as health_episode_preview from snapshot;
commit;
