-- Request correlation; existing invocation data and ownership unchanged.
alter table public.skill_invocations add column if not exists request_id uuid;
alter table public.skill_invocations add column if not exists failure_category text;
create index if not exists skill_invocations_request_idx on public.skill_invocations(user_id, request_id)
  where request_id is not null;
