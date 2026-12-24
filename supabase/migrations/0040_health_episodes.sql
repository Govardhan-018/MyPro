-- 0040: health episodes. Review supabase/health/0040_preview.sql before applying.
-- Optional durable backup: supabase/health/0040_backup.sql.
-- One atomic transaction; compare every original field before committing.
begin;
set local timezone = 'UTC';
lock table public.health_records,public.health_symptoms,public.health_medications,public.health_documents in access exclusive mode;
create temporary table health_0040_original on commit drop as
select jsonb_build_object(
  'health_records', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_records r), '[]'::jsonb),
  'health_symptoms', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_symptoms r), '[]'::jsonb),
  'health_medications', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_medications r), '[]'::jsonb),
  'health_documents', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_documents r), '[]'::jsonb)
) as payload;

create table public.health_episodes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  started_on date not null,
  ended_on date,
  created_at timestamptz not null default now(),
  check (ended_on is null or ended_on >= started_on),
  unique (id,user_id)
);
alter table public.health_episodes enable row level security;
create policy health_episodes_owner_select on public.health_episodes for select to authenticated using (user_id=auth.uid());
revoke all on public.health_episodes from public,anon,service_role;
grant select on public.health_episodes to authenticated;
revoke insert,update,delete on public.health_episodes from authenticated,anon;

create temporary table health_0040_mapping on commit drop as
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
select id,user_id,episode_id,position,started_on,ended_on,created_at from ordered;

do $$
begin
  if (select count(*) from health_0040_mapping) <> (select count(*) from public.health_records) then
    raise exception 'Invalid continuation graph: cycle, missing root or cross-owner link. Review preview.';
  end if;
  if exists (select 1 from public.health_records r left join public.health_records p on p.id=r.parent_record_id
     where r.started_on is null or r.ended_on < r.started_on or p.started_on > r.started_on
       or r.started_on > (now() at time zone coalesce((select z.name from public.profiles p2 join pg_catalog.pg_timezone_names z on z.name=p2.timezone where p2.user_id=r.user_id),'UTC'))::date
       or r.ended_on > (now() at time zone coalesce((select z.name from public.profiles p2 join pg_catalog.pg_timezone_names z on z.name=p2.timezone where p2.user_id=r.user_id),'UTC'))::date) then
    raise exception 'Invalid historical dates. Review preview before migration.';
  end if;
end $$;
insert into public.health_episodes(id,user_id,started_on,ended_on,created_at)
select episode_id,user_id,min(started_on),(array_agg(ended_on order by position desc))[1],min(created_at)
from health_0040_mapping group by episode_id,user_id;

alter table public.health_records add column episode_id uuid, add column update_on date, add column episode_position int;

-- Preserve all existing row IDs, links, notes, medication/symptom/document FKs
-- and timestamps. Suppress only the generic updated_at trigger during backfill.
alter table public.health_records disable trigger health_records_set_updated_at;
update public.health_records r set episode_id=m.episode_id,update_on=m.started_on,episode_position=m.position
from health_0040_mapping m where m.id=r.id;
alter table public.health_records enable trigger health_records_set_updated_at;
alter table public.health_records
  alter column episode_id set not null, alter column update_on set not null, alter column episode_position set not null,
  add constraint health_records_episode_owner_fk foreign key (episode_id,user_id) references public.health_episodes(id,user_id) on delete cascade,
  add constraint health_records_episode_position_key unique (episode_id,episode_position),
  add constraint health_records_episode_position_positive check (episode_position>0);
create index health_episodes_owner_idx on public.health_episodes(user_id);
-- No new arbitrary parent links. Existing parent links are historical metadata.
revoke insert,update,delete on public.health_records,public.health_symptoms,public.health_medications from authenticated,anon;

-- Use account-local dates; invalid/missing timezones fall back to UTC.
create function public.health_episode_today(p_user uuid) returns date
language sql stable security definer set search_path=pg_catalog,public as $$
  select (now() at time zone coalesce((select z.name from public.profiles p join pg_catalog.pg_timezone_names z on z.name=p.timezone where p.user_id=p_user),'UTC'))::date;
$$;
revoke all on function public.health_episode_today(uuid) from public,anon,authenticated,service_role;
create function public.health_episode_deadline(p_user uuid,p_end date) returns timestamptz
language sql stable security definer set search_path=pg_catalog,public as $$
  select (p_end + 11)::timestamp at time zone coalesce((select z.name from public.profiles p join pg_catalog.pg_timezone_names z on z.name=p.timezone where p.user_id=p_user),'UTC');
$$;
revoke all on function public.health_episode_deadline(uuid,date) from public,anon,authenticated,service_role;

-- Read model: latest symptom plus ordered, complete update snapshots.
create function public.health_episode_list(p_id uuid default null) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(
     (to_jsonb(latest) - 'user_id' - 'parent_record_id') ||
     jsonb_build_object('id',e.id,'started_on',e.started_on,'ended_on',e.ended_on,
       'editable',e.ended_on is null or now() < public.health_episode_deadline(e.user_id,e.ended_on),
       'editable_until',public.health_episode_deadline(e.user_id,e.ended_on),
       'updates',history.updates,'health_medications',history.updates->-1->'health_medications')
     order by (e.ended_on is null) desc,e.started_on desc,e.id), '[]'::jsonb)
  from public.health_episodes e
  cross join lateral (select r.* from public.health_records r where r.episode_id=e.id order by r.episode_position desc limit 1) latest
  cross join lateral (
    select jsonb_agg((to_jsonb(r) - 'user_id') ||
      jsonb_build_object('health_medications',coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from public.health_medications m where m.health_record_id=r.id),'[]'::jsonb),
        'health_symptoms',coalesce((select jsonb_agg(to_jsonb(s) order by s.id) from public.health_symptoms s where s.health_record_id=r.id),'[]'::jsonb))
      order by r.episode_position) as updates
    from public.health_records r where r.episode_id=e.id
  ) history
  where e.user_id=auth.uid() and (p_id is null or p_id=e.id);
$$;
revoke all on function public.health_episode_list(uuid) from public,anon,service_role;
grant execute on function public.health_episode_list(uuid) to authenticated;

-- Single transaction per mutation: medicine/symptom writes and reopening
-- cannot partly succeed. An episode row lock serializes parallel continuations.
create function public.health_episode_write(p_action text,p_id uuid,p_payload jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  uid uuid := auth.uid(); e public.health_episodes%rowtype;
  previous public.health_records%rowtype; r public.health_records%rowtype;
  update_id uuid; target_id uuid; today date; update_date date; end_date date;
  next_position int; medicines jsonb; m jsonb;
begin
  if uid is null then raise exception 'Authentication required' using errcode='42501'; end if;
  today := public.health_episode_today(uid);
  p_payload := coalesce(p_payload,'{}'::jsonb);
  if jsonb_typeof(p_payload)<>'object' then raise exception 'Invalid health payload' using errcode='22023'; end if;
  if p_payload->>'parent_record_id' is not null then
    raise exception 'Continuation must target an episode, not a parent entry' using errcode='22023';
  end if;

  if p_action='create' then
    update_date := (p_payload->>'started_on')::date;
    end_date := (p_payload->>'ended_on')::date;
    if update_date is null or update_date>today or end_date>today or end_date<update_date then
      raise exception 'Invalid start or end date' using errcode='22023';
    end if;
    insert into public.health_episodes(user_id,started_on,ended_on) values(uid,update_date,end_date) returning * into e;
    next_position := 1;
    r := jsonb_populate_record(null::public.health_records,p_payload);
  else
    select * into e from public.health_episodes where id=p_id and user_id=uid for update;
    if not found then raise exception 'No such episode' using errcode='P0002'; end if;
    if p_action='delete_episode' then
      delete from public.health_episodes where id=e.id;
      return e.id;
    end if;
    if e.ended_on is not null and now()>=public.health_episode_deadline(uid,e.ended_on) then
      raise exception 'Editing window (10 days after recovery) has expired' using errcode='42501';
    end if;
    select * into previous from public.health_records where episode_id=e.id order by episode_position desc limit 1;
    if p_action in ('continue','recover') and not(p_payload ? 'expected_update_id') then
      raise exception 'Reload and supply the latest update ID' using errcode='22023';
    end if;
    if p_payload ? 'expected_update_id' and (p_payload->>'expected_update_id')::uuid is distinct from previous.id then
      raise exception 'Episode changed; reload before saving' using errcode='40001';
    end if;
    if p_action='recover' then
      end_date := (p_payload->>'ended_on')::date;
      if end_date is null or end_date<e.started_on or end_date<previous.update_on or end_date>today then
        raise exception 'Recovery date must be between the latest update and today' using errcode='22023';
      end if;
      update public.health_episodes set ended_on=end_date where id=e.id;
      return e.id;
    elsif p_action='delete_update' then
      target_id := (p_payload->>'update_id')::uuid;
      if not exists (select 1 from public.health_records where id=target_id and episode_id=e.id and episode_position>1) then
        raise exception 'Cannot delete first or unknown update' using errcode='22023';
      end if;
      delete from public.health_records where id=target_id and episode_id=e.id;
      return e.id;
    elsif p_action='symptom' then
      if nullif(btrim(p_payload->>'name'),'') is null or (p_payload->>'started_on')::date>today then
        raise exception 'Invalid symptom' using errcode='22023';
      end if;
      insert into public.health_symptoms(health_record_id,name,started_on,severity,notes)
      values(previous.id,p_payload->>'name',(p_payload->>'started_on')::date,p_payload->>'severity',p_payload->>'notes');
      return e.id;
    elsif p_action='continue' then
      if p_payload ? 'started_on' or p_payload ? 'ended_on' then
        raise exception 'Use update_on; original start and recovery are episode-level' using errcode='22023';
      end if;
      if e.ended_on is not null and coalesce((p_payload->>'confirm_reopen')::boolean,false) is not true then
        raise exception 'Confirm reopening this recovered episode' using errcode='22023';
      end if;
      update_date := (p_payload->>'update_on')::date;
      if update_date is null or update_date<previous.update_on or update_date<e.started_on or update_date>today
        or (e.ended_on is not null and update_date<e.ended_on) then
        raise exception 'Update date cannot precede the latest update or recovery, or be in the future' using errcode='22023';
      end if;
      r := jsonb_populate_record(previous,p_payload - 'started_on' - 'ended_on' - 'recovery_days');
      -- Notes explain this update, not the earlier update. Other omitted data carries forward.
      r.notes := p_payload->>'notes';
      r.recovery_days := null;
      next_position := previous.episode_position+1;
      update public.health_episodes set ended_on=null where id=e.id;
    elsif p_action='edit' then
      target_id := coalesce((p_payload->>'update_id')::uuid,previous.id);
      select * into r from public.health_records where id=target_id and episode_id=e.id;
      if not found then raise exception 'No such update' using errcode='P0002'; end if;
      if p_payload ? 'started_on' and (p_payload->>'started_on')::date is distinct from e.started_on then
        raise exception 'The original episode start date cannot be changed' using errcode='22023';
      end if;
      if p_payload ? 'ended_on' and (p_payload->>'ended_on')::date is distinct from e.ended_on then
        raise exception 'Use Mark recovered or confirmed Continuation to change recovery status' using errcode='22023';
      end if;
      r := jsonb_populate_record(r,p_payload - 'started_on' - 'ended_on');
      update_id := target_id;
    else raise exception 'Unknown health action' using errcode='22023';
    end if;
  end if;

  if nullif(btrim(r.name),'') is null or length(r.name)>200 or
      (r.severity is not null and r.severity not in ('mild','moderate','severe')) or
      (p_payload ? 'consultation_on' and r.consultation_on>today) then
    raise exception 'Invalid symptom, severity or consultation date' using errcode='22023';
  end if;
  if p_action in ('create','continue') then
    insert into public.health_records(user_id,episode_id,episode_position,update_on,name,started_on,ended_on,
        status,severity,diagnosis,doctor,consultation_on,notes,doctor_visited,hospital_location,recovery_days)
    values(uid,e.id,next_position,update_date,btrim(r.name),update_date,
        case when p_action='create' then end_date else null end,
        r.status,r.severity,r.diagnosis,r.doctor,r.consultation_on,r.notes,r.doctor_visited,r.hospital_location,r.recovery_days)
    returning id into update_id;
    if p_action='continue' then
      insert into public.health_symptoms(health_record_id,name,started_on,severity,notes)
      select update_id,name,started_on,severity,notes from public.health_symptoms where health_record_id=previous.id;
      if not(p_payload ? 'medications') then
        insert into public.health_medications(health_record_id,name,dosage,frequency,started_on,ended_on,reason,observations,form,quantity)
        select update_id,name,dosage,frequency,started_on,ended_on,reason,observations,form,quantity from public.health_medications where health_record_id=previous.id;
      end if;
    end if;
  else
    update public.health_records set name=btrim(r.name),status=r.status,severity=r.severity,
      diagnosis=r.diagnosis,doctor=r.doctor,consultation_on=r.consultation_on,notes=r.notes,
      doctor_visited=r.doctor_visited,hospital_location=r.hospital_location,recovery_days=r.recovery_days,last_edited_at=now()
    where id=update_id and episode_id=e.id;
  end if;

  if p_payload ? 'medications' then
    medicines := p_payload->'medications';
    if jsonb_typeof(medicines)<>'array' or jsonb_array_length(medicines)>30 then
      raise exception 'Invalid medications' using errcode='22023';
    end if;
    delete from public.health_medications where health_record_id=update_id;
    for m in select value from jsonb_array_elements(medicines) loop
      if nullif(btrim(m->>'name'),'') is null or length(m->>'name')>200 then
        raise exception 'Name the medicine' using errcode='22023';
      end if;
      insert into public.health_medications(health_record_id,name,form,quantity,dosage,frequency,started_on,ended_on,reason,observations)
      values(update_id,btrim(m->>'name'),m->>'form',(m->>'quantity')::int,m->>'dosage',m->>'frequency',
        (m->>'started_on')::date,(m->>'ended_on')::date,m->>'reason',m->>'observations');
    end loop;
  end if;
  return e.id;
end $$;
revoke all on function public.health_episode_write(text,uuid,jsonb) from public,anon,service_role;
grant execute on function public.health_episode_write(text,uuid,jsonb) to authenticated;
-- Any unexpected change, including a trigger changing legacy fields, rolls
-- back the entire schema change. Temporary snapshots disappear on commit.
do $$
declare
  original jsonb;
  migrated jsonb;
begin
  select payload into strict original from pg_temp.health_0040_original;
  select jsonb_build_object(
    'health_records', coalesce((select jsonb_agg(to_jsonb(r)-'episode_id'-'update_on'-'episode_position' order by id) from public.health_records r), '[]'::jsonb),
    'health_symptoms', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_symptoms r), '[]'::jsonb),
    'health_medications', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_medications r), '[]'::jsonb),
    'health_documents', coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.health_documents r), '[]'::jsonb)
  ) into migrated;
  if original is distinct from migrated then
    raise exception 'Health migration changed original data. Transaction aborted.';
  end if;
  if (select count(*) from public.health_episodes) <> (select count(distinct episode_id) from pg_temp.health_0040_mapping)
     or exists (select 1 from pg_temp.health_0040_mapping m join public.health_records r on r.id=m.id
         where (r.episode_id,r.update_on,r.episode_position) is distinct from (m.episode_id,m.started_on,m.position)) then
    raise exception 'Health migration membership verification failed. Transaction aborted.';
  end if;
end $$;
select jsonb_build_object(
  'migration','0040',
  'original_fields_preserved',true,
  'records',(select count(*) from public.health_records),
  'episodes',(select count(*) from public.health_episodes),
  'ongoing',(select count(*) from public.health_episodes where ended_on is null),
  'symptoms',(select count(*) from public.health_symptoms),
  'medications',(select count(*) from public.health_medications),
  'documents',(select count(*) from public.health_documents)
) as migration_result;
commit;
