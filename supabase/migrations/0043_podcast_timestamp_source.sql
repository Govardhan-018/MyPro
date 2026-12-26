-- Note and listening-session provenance are synced. Offline episode audio and downloaded-file
-- manifests are exclusively stored on-device, never in the cloud database.
alter table public.annotations
  add column if not exists playback_source text
    check (playback_source in ('youtube', 'rss')),
  add column if not exists playback_source_id text
    check (char_length(playback_source_id) <= 1000);
-- Legacy annotations remain unchanged (unknown provenance); existing RLS applies.

alter table public.listening_sessions
  add column if not exists playback_source text
    check (playback_source in ('youtube', 'rss')),
  add column if not exists playback_source_id text
    check (char_length(playback_source_id) <= 1000);
