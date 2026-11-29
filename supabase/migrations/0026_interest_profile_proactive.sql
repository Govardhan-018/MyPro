-- =====================================================================
-- MyPro — 0026 Interest profile and the proactive dispatch log
--
--   interest_profile        — what you are INTO, inferred rather than declared.
--                             Each row is one topic with a weight that grows
--                             with every signal (a question you asked, a book
--                             you added, a note you wrote, an event you made)
--                             and fades with a half-life when nothing feeds it
--                             (INTEREST_HALF_LIFE_DAYS on the agent). The top
--                             handful is injected into every assistant prompt.
--
--                             Distinct from `interests` (0014): that table is a
--                             standing instruction you gave ("follow India's
--                             cricket team"); this one is the agent noticing.
--                             An inferred topic never notifies on its own
--                             account — it only feeds the Pulse's "discovery"
--                             signal, under every gate the Pulse already has.
--
--   interest_profile_sweeps — per-user watermark for the agent's periodic pass
--                             over library, notes, calendar and chat, so each
--                             row is read once.
--
--   proactive_dispatch_log  — every story and topic the Pulse has sent you,
--                             fingerprinted, so the same article is never sent
--                             twice and the same topic not twice in 24 hours.
--
-- Written only by the agent (service role). The owner may read their own rows
-- (the profile is about them) and delete them (it is theirs to correct).
--
-- APPLY BY HAND in the Supabase SQL editor — a commit does not run migrations.
-- The agent runs without it: profiling and the dispatch log degrade to no-ops
-- with a warning, and the Pulse falls back to its existing dedupe.
-- =====================================================================

create table if not exists interest_profile (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references profiles(user_id) on delete cascade,
  /** Normalised, lowercase: "india cricket", "atomic habits", "formula 1". */
  topic          text not null,
  /** Free label from the extractor: sport|tech|book|person|place|work|topic… */
  category       text not null default 'topic',
  /**
   * Weight as of `last_signal_at`. The live weight is this, halved for every
   * half-life since — computed on read, so nothing has to rewrite rows daily.
   */
  weight         numeric(8,3) not null default 0,
  /** Signal counts by source: {"chat": 3, "library": 1, "research": 2}. */
  source_signals jsonb not null default '{}'::jsonb,
  last_signal_at timestamptz not null default now(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint interest_profile_topic_len check (char_length(topic) between 2 and 80),
  unique (user_id, topic)
);
create index if not exists interest_profile_top
  on interest_profile (user_id, weight desc);

create table if not exists interest_profile_sweeps (
  user_id    uuid primary key references profiles(user_id) on delete cascade,
  swept_at   timestamptz not null default now()
);

create table if not exists proactive_dispatch_log (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references profiles(user_id) on delete cascade,
  /** 'url' — this exact story; 'topic' — anything about this topic. */
  scope        text not null,
  /** sha256 prefix of the normalised URL or the normalised topic. */
  fingerprint  text not null,
  /** The Pulse signal that sent it: discovery | interest | morning | … */
  signal       text not null,
  topic        text,
  url          text,
  created_at   timestamptz not null default now(),
  constraint proactive_dispatch_scope_check check (scope in ('url', 'topic'))
);
create index if not exists proactive_dispatch_lookup
  on proactive_dispatch_log (user_id, fingerprint, created_at desc);

-- ---- RLS: owner may read and delete; only the service role writes -------
do $$
declare t text;
begin
  foreach t in array array['interest_profile', 'interest_profile_sweeps', 'proactive_dispatch_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %1$I_owner_select on %1$I for select using (user_id = auth.uid())', t);
    execute format('create policy %1$I_owner_delete on %1$I for delete using (user_id = auth.uid())', t);
  end loop;
end $$;

create trigger interest_profile_set_updated_at before update on interest_profile
  for each row execute function set_updated_at();

-- ---- retention ----------------------------------------------------------
-- The dispatch log only has to remember long enough to stop a repeat; the
-- profile prunes topics that have faded to nothing (weight is stored as of
-- last_signal_at, so a topic untouched for 6 months is ~2% of what it was).
-- Kept separate from prune_old_history() (0019) so that function does not
-- have to be restated here.
create or replace function prune_proactive_history() returns void
language sql security definer set search_path = public as $$
  delete from proactive_dispatch_log where created_at < now() - interval '60 days';
  delete from interest_profile       where last_signal_at < now() - interval '180 days';
$$;
-- SECURITY DEFINER bypasses RLS, so nobody but the scheduler may call it:
-- without this, anyone holding the publishable key could rpc() it.
revoke all on function prune_proactive_history() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('prune-proactive-history', '17 3 * * *', 'select prune_proactive_history()');
  end if;
end $$;
