-- Run only after reviewing the read-only preview. Durable, private backup.
-- Does not change original health data. To verify, match backup_hash with preview.
begin;
set local timezone = 'UTC';
lock table public.health_records,public.health_symptoms,public.health_medications,public.health_documents in share mode;
create schema if not exists mypro_health_backup;
revoke all on schema mypro_health_backup from public,anon,authenticated,service_role;
create table if not exists mypro_health_backup.episode_0040 (
  backup_hash text primary key, backed_up_at timestamptz not null default now(), payload jsonb not null
);
alter table mypro_health_backup.episode_0040 enable row level security;
revoke all on mypro_health_backup.episode_0040 from public,anon,authenticated,service_role;
with snapshot as (
select jsonb_build_object(
  'health_records', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_records r), '[]'::jsonb),
  'health_symptoms', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_symptoms r), '[]'::jsonb),
  'health_medications', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_medications r), '[]'::jsonb),
  'health_documents', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_documents r), '[]'::jsonb)
) as payload
), saved as (
  insert into mypro_health_backup.episode_0040(backup_hash,payload)
  select md5(payload::text),payload from snapshot on conflict (backup_hash) do nothing
)
select md5(payload::text) as backup_hash,
 jsonb_array_length(payload->'health_records') as records,
 jsonb_array_length(payload->'health_symptoms') as symptoms,
 jsonb_array_length(payload->'health_medications') as medications,
 jsonb_array_length(payload->'health_documents') as documents from snapshot;
commit;
