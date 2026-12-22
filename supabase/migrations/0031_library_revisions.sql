-- Intelligent, persistent revision notes for books and podcasts.
-- Additive and safe to re-run. Apply manually in the Supabase SQL editor.

create table if not exists library_revisions (
  id                         uuid primary key default gen_random_uuid(),
  user_id                    uuid not null references profiles(user_id) on delete cascade,
  library_item_id            uuid not null references library_items(id) on delete cascade,
  source_type                text not null check (source_type in ('book', 'podcast')),
  content                    text not null default '',
  source_fingerprint         text,
  pending_fingerprint        text,
  processed_state            jsonb not null default '{}'::jsonb,
  processed_position         integer not null default 0,
  revision_version           integer not null default 0,
  generation_status          text not null default 'idle'
                               check (generation_status in ('idle', 'generating', 'complete', 'failed')),
  generation_started_at      timestamptz,
  last_error                 text,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  last_successful_update_at  timestamptz,
  unique (user_id, library_item_id)
);

create index if not exists library_revisions_user_updated_idx
  on library_revisions (user_id, updated_at desc);

alter table library_revisions enable row level security;
alter table library_revisions force row level security;

drop policy if exists library_revisions_owner_select on library_revisions;
create policy library_revisions_owner_select on library_revisions for select
  using (user_id = auth.uid());
drop policy if exists library_revisions_owner_insert on library_revisions;
create policy library_revisions_owner_insert on library_revisions for insert
  with check (
    user_id = auth.uid()
    and exists (
      select 1 from library_items item
      where item.id = library_item_id and item.user_id = auth.uid()
    )
  );
drop policy if exists library_revisions_owner_update on library_revisions;
create policy library_revisions_owner_update on library_revisions for update
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (
      select 1 from library_items item
      where item.id = library_item_id and item.user_id = auth.uid()
    )
  );
drop policy if exists library_revisions_owner_delete on library_revisions;
create policy library_revisions_owner_delete on library_revisions for delete
  using (user_id = auth.uid());

drop trigger if exists library_revisions_set_updated_at on library_revisions;
create trigger library_revisions_set_updated_at before update on library_revisions
  for each row execute function set_updated_at();

-- One winner per source. A crashed generation may be reclaimed after ten minutes.
create or replace function claim_library_revision_generation(
  p_library_item_id uuid,
  p_source_type text,
  p_fingerprint text
) returns boolean
language plpgsql security invoker set search_path = public as $$
declare claimed boolean := false;
begin
  insert into library_revisions (
    user_id, library_item_id, source_type, generation_status,
    pending_fingerprint, generation_started_at
  ) values (
    auth.uid(), p_library_item_id, p_source_type, 'generating',
    p_fingerprint, now()
  )
  on conflict (user_id, library_item_id) do update set
    generation_status = 'generating',
    pending_fingerprint = excluded.pending_fingerprint,
    generation_started_at = now(),
    last_error = null
  where library_revisions.generation_status <> 'generating'
     or library_revisions.generation_started_at < now() - interval '10 minutes'
  returning true into claimed;

  return coalesce(claimed, false);
end $$;

revoke all on function claim_library_revision_generation(uuid, text, text) from public;
grant execute on function claim_library_revision_generation(uuid, text, text) to authenticated;
