-- Device-generated revision versions are immutable and separate from cloud
-- generation leases. Concurrent devices can upload different notes without
-- replacing either note or an existing cloud revision.
create table if not exists public.library_local_revisions (
  id uuid primary key,
  user_id uuid not null references public.profiles(user_id) on delete cascade,
  library_item_id uuid not null references public.library_items(id) on delete cascade,
  source_type text not null check (source_type in ('book', 'podcast')),
  parent_id uuid,
  model text not null check (length(model) between 1 and 120),
  model_version text not null check (length(model_version) between 1 and 120),
  format_version integer not null check (format_version > 0),
  source_fingerprint text not null check (source_fingerprint ~ '^[0-9a-f]{64}$'),
  sections jsonb not null check (jsonb_typeof(sections) = 'array' and octet_length(sections::text) <= 350000),
  content text not null check (length(content) between 1 and 100000),
  position integer not null check (position >= 0),
  coverage text not null check (coverage in ('marks','pages')),
  generated_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists library_local_revisions_source_idx
  on public.library_local_revisions(user_id,library_item_id,created_at desc,id);
alter table public.library_local_revisions enable row level security;
alter table public.library_local_revisions force row level security;
drop policy if exists local_revision_select on public.library_local_revisions;
create policy local_revision_select on public.library_local_revisions for select to authenticated
  using (user_id = auth.uid());
drop policy if exists local_revision_insert on public.library_local_revisions;
create policy local_revision_insert on public.library_local_revisions for insert to authenticated
  with check (user_id = auth.uid() and exists (
    select 1 from public.library_items i where i.id = library_item_id
      and i.user_id = auth.uid() and i.type::text = source_type
  ));
revoke all on public.library_local_revisions from anon, authenticated;
grant select, insert on public.library_local_revisions to authenticated;
