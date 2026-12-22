-- Resumable, read-back-verified revision essays.
-- Additive only: existing content remains untouched and format_version=1
-- deliberately marks it for regeneration by the v2 composer.

alter table library_revisions
  add column if not exists generation_state jsonb not null default '{}'::jsonb,
  add column if not exists pending_content text,
  add column if not exists pending_content_hash text,
  add column if not exists content_hash text,
  add column if not exists source_manifest jsonb not null default '{}'::jsonb,
  add column if not exists format_version integer not null default 1;

comment on column library_revisions.generation_state is
  'Resumable section and join checkpoints for the pending source fingerprint.';
comment on column library_revisions.pending_content is
  'Candidate essay staged for an independent read-back before promotion.';
comment on column library_revisions.content_hash is
  'SHA-256 of the last successfully promoted revision content.';
comment on column library_revisions.source_manifest is
  'Hash, unit count and character count of the complete source used for the revision.';

