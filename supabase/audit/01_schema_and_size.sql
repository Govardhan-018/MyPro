-- MyPro production database health audit. Read-only; no personal row contents.
-- Paste this complete file into a NEW Supabase SQL Editor query and run it.
-- The final statement must be COMMIT; do not paste the GitHub line numbers.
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
  'exact_duplicate_index_candidates',coalesce((select jsonb_agg(to_jsonb(i)) from duplicate_indexes i),'[]'::jsonb)
) as mypro_database_health;

commit;
