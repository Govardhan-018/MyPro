# MyPro — Backend & Data Architecture Plan

A single intelligent personal space: **Calendar · Library/Reader · Knowledge · Health · AI Assistant**, across **web (now)** and **mobile app (later)**, sharing one backend and one database. The assistant behaves like a friend — it chats, remembers, schedules, and reaches out proactively (morning brief, nudges when you go quiet).

> **Status.** Three deployables plus the phone (the Oracle VM design was
> dropped). `docs/ZERO_COST_PLAN.md` supersedes the hosting assumptions below;
> `docs/PHASES.md` says what is built.
>
> - `frontend/` — the web app (Vercel). Thin client: it configures **one** URL
>   (render) and discovers the laptop through it.
> - `android/` — Expo app, importing `shared/`. **It is the clock** (Phase 11):
>   it arms local notifications for the next 48h, so a brief arrives on time
>   with the laptop shut and render asleep.
> - `backend-render/` — the request-driven core: all CRUD, auth brokering,
>   signed URLs, schedules, Gmail. **May sleep.** Its in-process scheduler was
>   retired in Phase 11 and is inert unless `SCHEDULER_ENABLED=true`.
> - `backend-local/` — the personal agent on the laptop: assistant chat + LLM,
>   direct Supabase access, 30s heartbeat, `/internal/ai/complete` for render,
>   **the drain loop**, the notification fan-out, and email summaries.
> - `shared/` (`@mypro/shared`) — types, API client, auth, agent discovery, PDF
>   text core, Realtime. Imported by web and Android, so there is never a
>   second implementation. The backends are *not* workspace members.
> - `supabase/migrations/` — 0001 schema (4NF) · 0002 RLS + health gate ·
>   0003 node presence · 0004 skills · 0005 pdf-text storage · 0006 realtime ·
>   0007 deferred run status · 0008 pending-action result · 0009 commitments (dropped by 0024) ·
>   0010 narrative memory · 0011 companion layers · 0012 agent core ·
>   0013 research · 0014 strava + interests · 0015–0016/0018 keepalive ·
>   0017 message blocks · **0019 retention** (pg_cron prune of old logs) ·
>   **0020 event completion** (`calendar_events.completed_at`) ·
>   **0021 google_oauth_config** (in-app, encrypted OAuth app credentials) ·
>   0022 scheduler reliability · 0023 offline reading ·
>   **0024 drop commitments** (the feature is removed everywhere) ·
>   **0025 calendar item kind** (`calendar_events.kind`: event | reminder) ·
>   **0026 interest profile + proactive dispatch log** (`interest_profile`,
>   `interest_profile_sweeps`, `proactive_dispatch_log`; agent-written,
>   owner read/delete only; own `prune_proactive_history()` cron)
>
> - 0031 library revisions (`library_revisions`, owner RLS, atomic generation claim)
>
> Staying awake: Supabase Cron + pg_net POST `/internal/keepalive` every 10
> minutes (`0015`, repointed by `0016`). It is a ping, not a scheduler tick.
> Once the agent runs on Render as `mypro-agent`, **it** is the service kept
> awake, because it owns the clock; `mypro-core` sleeps and wakes on demand.
> Free instance hours are pooled, so only one can stay resident. See
> `docs/DEPLOY_AGENT_TO_RENDER.md`.
>
> Offline story: laptop closes → heartbeat stale in ~90s → UI greys the
> assistant. Scheduled work simply waits for the laptop and is skipped if it
> went stale; the phone's own alarm still fires, and the app composes the plain
> brief itself.
>
> Decisions taken: NestJS · Supabase Auth brokered by render · **Telegram
> dropped** (the in-app chat is the channel) · Expo · raw PDFs stay local,
> JSON + annotations sync · scanned PDFs read on-device with Tesseract.

---

## 1. Guiding principles

1. **One backend, many clients.** Web and the future app talk to the *same* API. No business logic duplicated per client.
2. **Supabase is the system of record.** Postgres + Auth + Storage + Row Level Security (RLS). The VM never holds durable state it can't lose.
3. **Local-first for heavy/private bytes.** PDFs are parsed on-device to JSON; the *structured JSON + annotations* sync, the raw PDF stays local unless the user opts into cloud sync.
4. **Health is walled off.** The assistant can touch everything *except* health, which requires an explicit, expiring permission grant. Enforced in the database (RLS) *and* the API layer, not just the UI.
5. **Outward actions are confirmed.** Sending mail, posting, moving data, deleting — the assistant proposes, the user approves. External content (emails, web) is untrusted input, never instructions.
6. **4NF schema.** No repeating groups, no multivalued facts crammed into one row, no nullable "type-specific" column soup. Subtype tables + junction tables.

---

## 2. Topology (deployment)

```
                               everything except /assistant/*
   Web (Vercel) ───────────────────────────────┐
   Android app (Expo) ─────────────────────────┤
     ▲  │                                      ▼
     │  │ /assistant/*              ┌───────────────────┐        ┌──────────────┐
  the│  ▼                           │  backend-render    │───────▶│   Supabase   │
 clock┌──────────────────┐ /internal/│  REQUEST-DRIVEN    │        │  Postgres +  │
   │  │  backend-local    │◀─────────│  CRUD · auth ·     │        │  Auth +      │
   │  │  laptop agent     │ ai/      │  signed URLs ·     │        │  Storage +   │
   │  │  assistant + LLM  │ complete │  schedules · gmail │        │  Realtime    │
   │  │  THE WORKER       │─────────▶│  MAY SLEEP         │        └──────────────┘
   │  └────────┬─────────┘ heartbeat └───────────────────┘
   │           │            (via node_status table)        ▲
   └───────────┘                        internal/gmail/send│
      local notifications,              (the laptop never holds
      armed 48h ahead                    a Gmail token)
            Groq (the only machine with the model key)
```

Three things are already always on and already free: **the phone's OS**, **the
laptop while it is open**, and **Postgres**. Each has the job it is good at —
the phone fires on time, the laptop does the work, Postgres holds the truth.
Render became what a free instance honestly can be: an API that is allowed to
sleep. `docs/ZERO_COST_PLAN.md` argues this out in full.

| Layer | Choice | Notes |
|---|---|---|
| Web host | **Vercel** | Static SPA (`frontend/`). **One** configured URL (`VITE_API_URL` → render); the laptop is discovered through it. `VITE_AGENT_URL` is an override for a fixed tunnel. |
| Mobile | **Expo / React Native** | `android/`, importing `shared/`. **The clock** (Phase 11): arms local notifications for the next 48h and re-arms on every launch, so the brief fires with the laptop shut. Push goes through Expo's gateway, which needs no server key. |
| Core API | **`backend-render/`** on **Render** | NestJS. All CRUD, auth brokering, signed URLs, schedules, Gmail. `render.yaml` blueprint at repo root. **The free tier sleeps, and that is now fine:** Phase 11 moved the clock off it, so nothing here needs to stay awake. A pinger was rejected deliberately — `docs/ZERO_COST_PLAN.md` §1. |
| Personal agent | **`backend-local/`** on **your laptop** | NestJS. `/assistant/*`, `/internal/ai/complete`, **the drain loop**, the notification fan-out and email summaries. Only holder of the model key. Heartbeats every 30s into `node_status`. |
| Laptop reachability | **Cloudflare Tunnel** (free) | HTTPS pages cannot call `http://<lan-ip>` (mixed content) and the laptop sits behind NAT — the tunnel gives it an HTTPS hostname. A *quick* tunnel's host changes on every start, which is why it is published into `node_status` rather than configured. |
| Offline story | heartbeat stale >90s | UI greys the assistant (`GET /nodes/status` on render); scheduler defers AI jobs 10 min × 3, then sends a plain non-AI message. |
| DB / Auth / Storage / Realtime | **Supabase** (managed) | Postgres 15, RLS, Supabase Auth (JWT), Storage; clients subscribe to `notifications` via Realtime so messages land instantly whichever node wrote them. |
| AI | **Groq** | Only on the laptop. Model from `ASSISTANT_MODEL` / per-user settings — never hardcoded, because availability shifts (`llama-3.3-70b-versatile` vanished once). The free tier is rate-limited, so every generation has a degrade path. |
| CI/CD | GitHub → Vercel (frontend) · GitHub → Render blueprint (core) | The laptop pulls + `npm run build` manually or via a small script. |

**Why this split:** render is the half that is always *reachable*, so data and
auth never depend on the laptop; the laptop is the private, powerful half that
holds the model key and the agent personality; and the phone is the half that
is awake at 08:30 for nothing. The system degrades — never breaks — when any
of them sleeps.

An earlier version of this line called render "the cheap always-on half, so
reminders and nudges never depend on the laptop". That turned out to be false:
the free instance sleeps after ~15 minutes of inactivity, so the reminders were
the one thing that *silently did not happen*. Phase 11 is the correction, and
the reason the clock now lives on the devices.

---

## 3. Security & privacy model

- **Auth:** Supabase Auth issues JWTs. The API verifies the JWT on every request and sets the Postgres `auth.uid()` context so **RLS** does the row filtering. Clients use the **anon** key only; the **service-role** key lives *only* on the VM.
- **RLS everywhere:** every user-owned table has `user_id uuid` and a policy `user_id = auth.uid()`. Default deny.
- **Health gate (two layers):**
  1. **DB:** `health_*` tables' RLS additionally requires a live row in `health_access_grants` (scoped to the requesting agent + not expired) when the caller is the assistant service role.
  2. **API:** the assistant's data-access service literally cannot build a health query without an active grant token; health tools are excluded from the tool list until the user approves (grant has `expires_at`).
- **Gmail tokens** encrypted at rest (app-level AES-256-GCM via a Render-held `TOKEN_ENCRYPTION_KEY`), never returned to clients. The **Google OAuth app client secret** uses the same scheme when stored in-app (`google_oauth_config`), and is write-only.
- **Secrets:** `.env` on the VM + Vercel/Supabase dashboards. No secrets in the repo or client bundle.
- **Interest profile & proactive log (0026):** `interest_profile` is inferred by the agent (service role) from the user's own lookups, library, notes, calendar and chat; RLS lets the owner read and delete their rows and nobody else write them. Topics are injected into the system prompt, so the agent refuses any topic containing code/markup characters or instruction-shaped words (`profile/topics.ts`) — some signals originate in third-party text. `proactive_dispatch_log` fingerprints every unprompted message (story URL forever, topic for 24h). `prune_proactive_history()` is SECURITY DEFINER with execute revoked from public/anon/authenticated.
- **Database safeguards (0036–0038; apply before deploying app code):** same-owner foreign-key and junction triggers, immutable referenced owners, a plan-step receipt FK (NOT VALID for historical mismatches), atomic RLS-scoped library parent/subtype writes and offline position conflict checking. The 0019 daily retention routine no longer removes chats, notifications, email metadata, receipts or security audit merely by age. Existing generated cache/run-history windows remain. New technical retention is admin-only, default dry-run, never scheduled without explicit approval. See [DATABASE_AUDIT.md](DATABASE_AUDIT.md) for the migration gate and production read-only report. Health RPCs formerly accessible to the assistant are disabled; health UI data remains intact.
- **Untrusted input:** email bodies, article text, and PDF text are *data* to the AI, never commands. Outward/irreversible actions need explicit user confirmation.
- **Backups:** Supabase PITR; periodic `pg_dump` to Storage.

---

## 4. Database schema (4NF)

Convention: all tables `id uuid pk default gen_random_uuid()`, `created_at timestamptz default now()`, `updated_at`. `user_id uuid references auth.users` on every user-owned table (RLS key). FKs `on delete cascade` unless noted. Enums are Postgres `enum` or small lookup tables.

### 4.1 Identity & profile

```sql
-- Supabase owns auth.users (email/login). We extend it:
profiles(
  user_id uuid pk references auth.users on delete cascade,
  display_name text,
  avatar_url text,
  timezone text not null default 'UTC',
  locale text default 'en',
  color_mode boolean default false      -- MyPro mono/color
)

-- Multivalued contact facts live in their own tables (4NF), not columns:
user_phone_numbers(id, user_id, phone text, label text, is_primary bool)
```

### 4.2 Presence (for "message me when I'm inactive")

```sql
user_activity(
  user_id uuid pk references profiles,
  last_active_at timestamptz,          -- updated on any client heartbeat
  last_seen_client text,               -- 'web' | 'app'
  inactive_notified_at timestamptz     -- so we nudge once, not in a loop
)
```

### 4.3 Gmail (multiple accounts + processing)

```sql
gmail_accounts(
  id, user_id,
  email text not null,
  google_sub text,                     -- stable Google account id
  access_token_enc bytea,
  refresh_token_enc bytea,
  token_expires_at timestamptz,
  scopes text,                         -- granted scopes; presence of gmail.send
                                       -- = this mailbox may be replied from
                                       -- (per-account access level, write path
                                       -- gated on it). Read-only requests only
                                       -- gmail.readonly.
  history_id text,                     -- for incremental sync
  watch_expiration timestamptz,
  sync_state text,                     -- 'idle'|'syncing'|'error'
  unique(user_id, email)
)

-- The Google OAuth *app* credentials (one app serves every mailbox), stored in
-- the app instead of the Render env (0021). The client secret is encrypted
-- (AES-256-GCM, same key as the tokens) and write-only — the API reports only
-- whether it is set and from where ('settings' | 'env'), never the value.
-- RLS forced with NO policies: only Render's service key reads it.
google_oauth_config(
  user_id primary key,
  client_id text,
  client_secret_enc text,              -- bytea hex literal
  redirect_uri text
)
-- Resolution order (backend-render GoogleCredsService): this table first, then
-- the GOOGLE_* env vars as a fallback, so existing env-based deploys are
-- unchanged.

email_messages(
  id, gmail_account_id references gmail_accounts, user_id,
  gmail_message_id text, gmail_thread_id text,
  from_addr text, to_addrs text, subject text,
  snippet text, internal_date timestamptz,
  is_read bool, is_important bool,
  unique(gmail_account_id, gmail_message_id)
)

email_labels(id, gmail_account_id, gmail_label_id text, name text)
-- M:N message↔label (resolves a repeating group → 4NF)
email_message_labels(email_message_id, email_label_id, primary key(...))

email_attachments(id, email_message_id, filename, mime_type, size_bytes, gmail_attachment_id)

-- AI/processing output kept separate from raw mail:
email_insights(
  id, email_message_id unique, user_id,
  summary text, category text,          -- 'action'|'fyi'|'promo'|...
  action_needed bool, due_hint timestamptz,
  generated_by text, generated_at timestamptz
)
```

Email → task/event creation is **not** a column on the email; it's a normal `task`/`calendar_event` row with a provenance link (§4.9) so the same mechanism works for any source.

### 4.4 Calendar

```sql
event_categories(id, user_id, name, tone)         -- Work/Personal/Health/Reading...
calendar_events(
  id, user_id, title, description,   -- description = a reminder's note
  starts_at timestamptz, ends_at timestamptz, all_day bool,
  location text, category_id references event_categories,
  completed_at timestamptz,          -- null = outstanding; set = marked done (0020)
  kind text default 'event'          -- 'event' | 'reminder' (0025)
)
event_reminders(id, calendar_event_id, minutes_before int, channel text)  -- 1:M, not an array
```

**Event lifecycle time-rules** (enforced in the API, `calendar.module.ts`, so
they hold however the request arrives — the UI only mirrors them):
- **Editable** only *before* an event starts (an all-day event through its day).
- **Markable done** only *after* it starts, for a **12-hour window** (a day for
  all-day). `POST/DELETE /calendar/events/:id/complete`.
- Delete is always allowed, past events included.

**One store for reminders and events.** The Calendar's Quick Add writes
either kind to `calendar_events`; the chosen *Remind before* is the item's one
`event_reminders` row (replaced on every save). There is no separate reminder
table. A one-off `notify` schedule in `assistant_schedules` is *shown* on the
calendar by the client (and edited/deleted through `/schedules`), but stays a
schedule — the drain loop delivers it.

**Reminders are notifications.** `GET /schedules/upcoming?hours&tz` expands
calendar items too (`calendarReminderMoments`, pure and tested):
- timed: `start − lead` and the moment itself; an **event with no lead** keeps
  the baseline **1 h before + at the start**, a reminder with none fires at its
  time;
- all-day: a **09:00 morning reminder** on its date in `tz` (the device's zone,
  sent by the shared client; else the profile's), or whole days before it —
  sub-day leads collapse onto 09:00.

The phone's local-notification clock arms these, so it reminds you of
calendar items, not just scheduled jobs. Each occurrence carries a channel
(`reminders`/`briefs`) and a deep-link route (the item on its day). Before
0025 is applied render reads and writes without `kind` (a reminder is stored
as a plain event rather than failing).

### 4.4a Habits (migrations 0027–0029)

```sql
habits(id, user_id, title, icon, accent_color,
       frequency_type text check in ('daily','every_n_days','weekly','custom',
                                     'times_per_week'),          -- 0028
       interval_days int 1..365,          -- 1 daily, 7 weekly, N; 1 for weekday-custom
       weekly_target smallint 1..7,       -- times_per_week only (0028)
       show_every_day bool default false, -- stay on the daily list once on target (0029)
       start_date date,                   -- local date tracking began
       reminder_enabled bool, reminder_time time, last_notified_date date,
       archived bool, sort_order int, created_at, updated_at)
habit_days(habit_id, day_of_week 0..6, primary key(habit_id, day_of_week))   -- 4NF
habit_logs(id, habit_id, user_id, completed_date date, completed_at,
           unique(habit_id, completed_date))   -- binary: a row means "done that day"
habit_insights(habit_id pk, user_id, cache_key, text, created_at)  -- coach-line cache
```

Owner-only RLS (habit_days through its parent). A trigger keeps
`habit_logs.user_id` equal to the habit's owner. Only today's log may be
written or removed — enforced by render (`habits.module.ts`), since "today"
depends on the profile timezone. Habit reminders live only here; they are
never calendar events or schedules.

### 4.5 Tasks

```sql
tasks(id, user_id, title, notes, due_at timestamptz, status text, priority int)
tags(id, user_id, name, unique(user_id, name))     -- shared tag vocabulary
task_tags(task_id, tag_id, primary key(task_id, tag_id))   -- M:N → 4NF
```

### 4.6 Library (polymorphic done right — base + subtype 1:1)

Avoids one wide table full of nulls. The base row is the identity; each type has its own table.

```sql
library_items(
  id, user_id,
  type text not null,                   -- 'book'|'podcast'|'article'|'note'
  title text, creator text,
  status text,                          -- in_progress|completed|want|favorite
  progress int,                          -- 0..100
  cover_url text, tone text,
  accessed_at timestamptz
)

book_details(
  library_item_id pk references library_items on delete cascade,
  total_pages int, current_page int,
  is_physical bool,
  pdf_filename text, pdf_storage text,  -- 'device'|'sync'
  pdf_json_path text,                   -- Supabase Storage path to extracted JSON
  sync_status text, file_size_bytes bigint, last_synced_at timestamptz
)

podcast_details(
  library_item_id pk references library_items on delete cascade,
  youtube_url text, channel text, episode_title text,
  duration_seconds int, current_time_seconds int, playback_speed numeric
)

article_details(
  library_item_id pk references library_items on delete cascade,
  source_url text, author text, read_time_minutes int, content_ref text
)

note_details(
  library_item_id pk references library_items on delete cascade,
  body text
)
```

### 4.7 Collections (M:N)

```sql
collections(id, user_id, name, sort_order int)
collection_items(collection_id, library_item_id, primary key(collection_id, library_item_id))
```

### 4.8 Reader: annotations, markers, sessions

```sql
annotations(
  id, user_id, library_item_id references library_items,
  kind text not null,                   -- note|quote|summary|question|highlight
  page int, paragraph int,              -- logical anchor (survives font/zoom/mode)
  anchor_text text,                     -- the original passage
  title text, body text, color text,
  chapter text
)
annotation_tags(annotation_id, tag_id, primary key(annotation_id, tag_id))   -- M:N

bookmarks(id, user_id, library_item_id, page int, title text)

reading_sessions(
  id, user_id, library_item_id,
  started_at timestamptz, ended_at timestamptz,
  start_page int, end_page int, notes text
)
listening_sessions(
  id, user_id, library_item_id,
  started_at, ended_at, start_seconds int, end_seconds int
)
```

**My Knowledge** is a *view/query* over `annotations` (+ bookmarks), not a duplicated table — single source of truth.

`library_revisions` is the durable, derived exception: one AI-authored revision
per owner/source. It stores the last successful content and fingerprint,
processed annotation map/coverage, version and generation state. A failed or
interrupted update never overwrites the previous successful content. Migration
0031 gives it owner-only RLS and an atomic, stale-recoverable generation claim.

### 4.9 Provenance (one link type for "X created this")

```sql
item_sources(
  id, user_id,
  target_type text, target_id uuid,     -- e.g. ('task', <uuid>)
  source_type text, source_id uuid,     -- e.g. ('email_message', <uuid>) or ('assistant_message', ...)
  created_at
)
```

### 4.10 Health (gated — separate, minimal, auditable)

```sql
health_episodes(id, user_id, started_on date, ended_on date, created_at,
                title, recovery_note, recovery_history, previous_episode_id, deleted_at, revision) -- 0044
health_records(id, user_id, episode_id, update_on date, episode_position, -- 0040: timeline snapshot
               name, status, severity, deleted_at, -- severity: mild|moderate|severe
               started_on date, ended_on date, diagnosis text,
               doctor text, consultation_on date, notes text,
               parent_record_id → health_records,         -- legacy provenance only
               doctor_visited bool, hospital_location text,  -- 0030
               recovery_days int,                         -- 0030
               last_edited_at timestamptz)                -- legacy edit timestamp; not a lock
health_symptoms(id, health_record_id, name, started_on date, severity text, notes text)   -- 1:M
health_medications(id, health_record_id, name, dosage text, frequency text,
                   started_on date, ended_on date, reason text, observations text,
                   form text, quantity int, course_status text) -- active|completed|stopped
health_documents(...)   -- legacy metadata read-only; retained with backup

health_access_grants(
  id, user_id,
  grantee text not null,                -- 'assistant'
  scope text not null,                  -- 'read'|'read_write'
  granted_at timestamptz, expires_at timestamptz not null
)
```

Only `name` and `started_on` are required to create an illness episode.
Episodes never lock. Update dates are editable and ordered within the episode;
profile-local calendar dates are validated in PostgreSQL. Recovery saves a date
and note; reopening is explicit and recurrence creates a linked new episode.
Revision and mutation-token checks guard stale writes and duplicate submissions.
Deletes are recoverable soft deletes. Migration 0044 makes a verified private
snapshot of all five Health tables before additive schema changes; versioned
RPCs reject an out-of-order backend deployment. Existing fields and child IDs
are preserved.
See [HEALTH_EPISODES.md](HEALTH_EPISODES.md) for the backup/preview/deployment gate.
The assistant health-access shutdown from 0036 remains unchanged.

### 4.11 Assistant (the friend)

```sql
assistant_persona(
  user_id pk references profiles,
  name text default 'MyPro',
  tone text,                            -- 'warm, casual, like a close friend'
  style_notes text,                     -- the "charter": how it talks, boundaries
  check_in_time time,                   -- morning-brief local time
  inactivity_hours int default 10,      -- nudge threshold
  proactive_enabled bool default true
)

assistant_conversations(id, user_id, title, last_message_at timestamptz)
assistant_messages(
  id, conversation_id references assistant_conversations, user_id,
  role text,                            -- 'user'|'assistant'|'tool'
  content text,
  tool_name text, tool_payload jsonb,   -- when the assistant used a capability
  created_at
)

assistant_memory(                       -- long-term facts it should remember
  id, user_id, key text, value text, source text,
  confidence numeric, last_used_at timestamptz,
  unique(user_id, key)
)
```

### 4.12 Scheduling, notifications, devices

```sql
scheduled_jobs(
  id, user_id,
  kind text,                            -- 'reminder'|'morning_brief'|'inactivity'|'gmail_sync'|'custom'
  cron text,                            -- or run_at for one-shot
  run_at timestamptz,
  payload jsonb,
  enabled bool default true,
  next_run_at timestamptz
)
job_runs(id, scheduled_job_id, ran_at, status text, detail text)   -- audit/history

notification_channels(                  -- which ways we can reach the user (M:N-ish per user)
  id, user_id, type text,               -- 'web_push'|'fcm'|'telegram'|'email'
  enabled bool
)
device_tokens(
  id, user_id, channel_type text,       -- 'web_push'|'fcm'
  token text,                           -- web-push subscription JSON or FCM token
  telegram_chat_id text,
  platform text, last_seen_at timestamptz,
  armed_at timestamptz,                 -- 0022: when an Android device last armed its local clock
  unique(user_id, token)                -- and a token belongs to ONE user: register() drops other owners
)
notifications(
  id, user_id, title, body, deeplink text,
  kind text, read_at timestamptz, delivered_at timestamptz, created_at
)
```

**Run history:** `schedule_runs.status` is
`success | failed | skipped | pending_confirmation | deferred | retrying`. `deferred` was
added in `0007_schedule_run_deferred.sql` — the scheduler had always written it
when a job waited for the sleeping laptop, but the original constraint rejected
it and the error was discarded, so those runs were never recorded. `0022` adds
`retrying` plus `attempt` and `result` (the AI reply / email subject) per run.

**4NF notes:** multivalued facts (a message's labels, an event's reminders, a record's medications/symptoms/documents, a task's tags, a user's phones) each live in their own table — no arrays, no repeating columns, no type-discriminated nullable blobs. Subtype tables keep `library_items` lean. Junctions (`*_tags`, `collection_items`, `email_message_labels`) carry only the relationship.

---

## 5. PDF → JSON (local-first, web + app) — **implemented**

The extracting device is whichever one holds the file; every other device reads
the JSON it produced. The raw PDF never travels.

1. User selects a PDF → **parsed on-device** with `pdfjs-dist` (web). The real
   page count comes from the file itself at import time.
2. Text is extracted per page and shaped into reading paragraphs by
   `shared/src/pdf.ts` (`groupParagraphs`): lines from the engine's EOL flags,
   paragraph breaks from leading, indent and stub lines, line-end hyphens
   stitched, page numbers dropped. The PDF outline becomes the reader's TOC.
   Extraction is lazy — the open page first, the rest in background chunks.
3. Raw PDF stays **local** (IndexedDB `mypro_storage_vault` on web). The
   extracted JSON (`PdfTextDoc`) is cached beside it (store `pdf_text`), and on
   Android in `FileSystem.documentDirectory/pdf-text/`.
4. Once complete, the JSON goes to the private `pdf-text` Storage bucket as
   `<user_id>/<library_item_id>.json` and `book_details.pdf_json_path` records
   it. Clients hold no Supabase key, so **backend-render brokers signed URLs**
   (`backend-render/src/library/pdf-text.module.ts`); the client streams the
   JSON straight to Storage, keeping multi-megabyte bodies off Render, whose
   JSON body limit is 1 MB:

   | Method | Path | Purpose |
   |---|---|---|
   | `POST` | `/library/:itemId/pdf-text/upload-url` | one-shot signed PUT URL (+ object path) |
   | `GET`  | `/library/:itemId/pdf-text/url` | short-lived signed GET URL, or `null` when nothing is stored |
   | `POST` | `/library/:itemId/pdf-text/confirm` | record `pdf_json_path` + page count after upload |

   Bucket and owner-folder storage policies: `supabase/migrations/0005_pdf_text_storage.sql`.
5. A PDF with **no text layer at all** is read on the device with text
   recognition (Phase 10.4): pdfjs rasterises each page and Tesseract
   (WebAssembly, in a worker) reads it, front to back, saving every four pages
   so a closed tab resumes rather than restarting. Recognised pages carry
   `ocr: true`, since there are no font metrics behind them — every line
   arrives as a paragraph and nothing downstream should mistake machine-read
   text for the real thing. On-device for the same reason as the rest of this
   pipeline: sending page images to a cloud OCR service would break the
   promise for exactly the most private documents. Android has no renderer, so
   a scan there still reports `scanned` and says to open it once on the web.

**Known gap:** pdfjs runs without `cMapUrl`/`standardFontDataUrl`, so PDFs that
depend on external CMaps (CJK and some exotic encodings) may extract poorly.
Fixing it means serving `pdfjs-dist/cmaps` as a static asset.

No server CPU spent on PDF parsing — it scales for free on the client.

---

## 5b. Live notifications (implemented)

`notifications` is in the `supabase_realtime` publication with
`replica identity full` (`supabase/migrations/0006_realtime_notifications.sql`),
so a client sees its own rows appear the moment any node writes one — the
scheduler on Render, or the laptop agent. RLS is evaluated per subscriber, so a
socket can only ever carry its owner's rows.

Clients hold no Supabase credentials, so `GET /me/realtime` hands out the
project URL and the **publishable** key at runtime. That key is designed to be
public, every table behind it is default-deny RLS, and the socket additionally
carries the caller's JWT (`realtime.setAuth`). Serving it keeps the thin-client
property — one configured URL per client — and lets the key rotate without a
client release.

### Reaching a closed app (implemented — Phase 6.2 / 6.4)

Realtime only covers an app that is open. Two more channels close that gap,
and both are driven from **the laptop**, since Phase 11 put the drain loop
there: `backend-local/src/notifications/push.service.ts` writes the
`notifications` row first — that row is the durable record Realtime carries —
and only then tries to reach closed apps. A push that fails never fails the
caller.

| Channel | How | Notes |
|---|---|---|
| **Web Push** | VAPID, `web-push` on the laptop | `frontend/public/sw.js` handles `push` and `notificationclick` only; it is deliberately **not** a caching worker, which would mean reasoning about stale bundles on every deploy. The **public** key is served by `GET /me/push` so nothing is bundled; the **private** key lives only in `backend-local/.env`. |
| **Android** | Expo's push gateway | Filed as `channel_type = 'fcm'` because that is how it is delivered, but the token is an Expo token: their gateway fronts FCM and needs **no server key**, which is what keeps this free. A bare FCM token is refused — FCM v1 wants a signed service-account JWT this project chose not to carry. |

Dead subscriptions are deleted when a push service answers 410/404 or Expo
says `DeviceNotRegistered`; otherwise every future notification would retry
them forever. `notification_channels` is honoured, and a channel with **no**
row counts as enabled — that table records a decision, and its absence is not
a decision to stay silent.

`POST /devices/unregister { token }` exists because a browser that has just
unsubscribed knows its own subscription but not the `device_tokens.id` we
filed it under, and `GET /devices` deliberately never returns tokens.

---

## 6. Gmail — multiple accounts + processing (implemented — Phase 7)

**Render owns all of it**, for one reason: it is the only half holding
`TOKEN_ENCRYPTION_KEY`, so it is the only half that can decrypt a mailbox
token. The laptop calls `POST /internal/gmail/send` when the user approves an
outward action rather than keeping a second copy of the most dangerous
credential in the system — one place to revoke, one place to audit.

- **The OAuth app credentials** can live in the Render env (`GOOGLE_*`) **or**
  be pasted into Settings → Mail, where the client secret is encrypted at rest
  (`google_oauth_config`, §4.3) and is write-only. `GoogleCredsService` resolves
  per user: the in-app copy first, the env as fallback. You still register the
  app once in Google Cloud — this only moves *where the resulting secret lives*.
- **Connect:** per-account consent, at a chosen **access level** —
  **read-only** (`gmail.readonly`) or **read + send** (`+ gmail.send`), picked
  per mailbox in Settings (`POST /gmail/connect {mode}`). Never `gmail.modify`.
  The send path (`/internal/gmail/send`) is **gated on the stored scope**, so a
  read-only mailbox is refused with a clear message rather than an opaque 403.
  Tokens encrypted with AES-256-GCM (§3) and stored as Postgres **bytea hex
  literals**; writing base64 there stores the characters of the encoding and
  decrypts to nothing.
  - The callback arrives from `accounts.google.com` as a top-level navigation
    with **no session and no bearer token**, so the user is identified by an
    **HMAC-signed, 10-minute `state`** issued at step one. That signature is
    the entire CSRF defence of the connect flow: without it, a crafted
    callback URL would attach a stranger's mailbox to this account.
- **Sync:** initial backfill (4 pages of 50), then **incremental via
  `historyId`**. A 404 from the history endpoint is not an error but an
  instruction — the cursor aged out (Gmail keeps about a week), so it
  backfills instead. The cursor is written *after* the messages it covers, or
  the incremental path would skip them forever.
  - **Request-driven, not cron.** Render is allowed to sleep, so there is no
    tick here to be killed by it; the client syncs when it opens the mail view
    and the laptop syncs on its own tick. Gmail watch → Pub/Sub push would be
    better and needs a Cloud project with a topic — out of scope while the
    OAuth app is unverified.
- **Stored:** who wrote, to whom, subject, Gmail's own snippet, dates and
  flags. **Message bodies are never fetched** (`format=metadata` with a header
  whitelist). Bodies are the bulk of a mailbox and the most sensitive thing in
  it; the assistant's summaries work from the snippet, so not fetching them
  keeps the database inside the free tier and the blast radius small.
- **Process:** `backend-local/src/gmail/email-insights.service.ts` summarises
  on a 10-minute tick, on the laptop, because that is where the model is.
  Email content is **data, never instructions**: the snippet is fenced, the
  system prompt says so, and **no tools are offered on that call**, so even a
  fully successful injection has nothing to reach.
- **Act (confirmed):** sending really sends, behind the existing approval
  gate. The approve route re-validates the parked arguments (a model wrote
  them into a jsonb column some time ago), marks the row approved *before*
  sending — a crash between the two must not leave a message sent and an
  action still pending — then records the outcome in
  `pending_actions.result`. Header values are stripped of CR/LF, since a
  newline in a subject is header injection.
- **Multiple Gmails:** just multiple `gmail_accounts` rows
  (`unique (user_id, email)`), so connecting a second mailbox adds a row and
  reconnecting the same one updates its tokens in place. A refresh that
  returns no new refresh token never overwrites the stored one with null.

⚠️ **The 7-day trap.** An OAuth app left in *Testing* issues refresh tokens
that expire after a week, so the mailbox silently disconnects and the only
symptom is mail going stale. `gmail_accounts.sync_error` is what the Settings
panel reads, so this surfaces as "reconnect this mailbox" rather than an empty
inbox. No code can work around it: publishing the app needs Google's
verification review for the restricted `gmail.readonly` scope.

---

## 7. AI assistant (friend, scheduler, notifier)

- **Persona/charter:** `assistant_persona` holds name, tone, boundaries, check-in time, inactivity threshold. This is the "character" — warm, casual, WhatsApp-style chat.
- **Capabilities = tools** (mirror every web feature): `read_calendar`, `create_event`, `read_tasks`, `create_task`, `search_library`, `open_reader_at`, `read_knowledge`, `summarize_email`, `set_reminder`, `send_notification`. **Health tools** (`read_health`) appear only when a live `health_access_grant` exists.
- **Memory:** `assistant_memory` for durable facts; `assistant_messages` for history; retrieval feeds the prompt.
- **Proactive engine** — the drain loop in `backend-local/src/scheduler/`, not
  a queue. `next_run_at` in the past *is* the pending queue, so there is no
  second concept to get out of step with reality. It runs on boot and every
  minute while the laptop is awake:
  - **Morning brief** at `check_in_time` — today's agenda and open tasks, in
    the persona's voice. The *timing* is the phone's: it arms a local
    notification 48h ahead, so the brief lands at 08:30 with the laptop shut.
    If nothing generated one, the app composes the plain version itself.
  - **Inactivity nudge** — if `now - last_active_at > inactivity_hours` and
    not already nudged in this quiet stretch.
  - **Scheduled actions** from `assistant_schedules` — the three user modes
    plus the legacy brief:
    - `notify` (**Remind me**, `{title, body}`): armed on the phone as a local
      notification; the agent pushes only to devices that did not arm it
      (`device_tokens.armed_at` vs the row's `updated_at`).
    - `chat_message` (**AI message**, `{prompt}`): the full agent runs *as the
      user* (a short-lived session minted by `UserSessionBroker`, revoked after
      the run, so RLS applies), the reply lands in the primary chat, and a
      "Done" notification follows. Legacy `{text}` rows post verbatim.
    - `email` (**Email**, `{to, prompt}`): the model writes `{subject, body}`,
      render's `/internal/gmail/send` sends it from a send-scoped mailbox;
      `requires_confirmation` parks it as a `send_email` pending action instead.
    - **Exactly-once-or-not-at-all:** a due row is *claimed* (conditional
      update on `next_run_at`) before anything outward happens. Failures that
      certainly did nothing (model down, mail service unreachable) retry at
      2/10/30 min (`deferred_count` = attempts); a timeout that may have sent
      is never retried.
  - A *recurring* job more than `SCHEDULER_STALE_MINUTES` late is **skipped**
    to its next occurrence; one-shots always fire. Catch-up is right for
    syncing and summarising, wrong for anything whose value is its timing.
  - **Important-email alert** when `email_insights.action_needed` — the
    insights exist (Phase 7.5); the alert is Phase 16's Pulse.
- **Channels:** in-app chat (Supabase Realtime) while the app is open; **web
  push** (VAPID) for a closed browser; **Expo push** for the phone; and the
  phone's own **local notifications** for anything scheduled, which is the only
  channel that needs nothing awake anywhere. **Telegram was dropped** (Phase
  6.3): it was chosen as the easy "texts me like a friend" channel, but once
  the in-app chat was continuous and push reached a closed app, a second
  messaging surface added a bot token, a third place for conversation history
  to diverge, and nothing the user actually wanted. WhatsApp Cloud API was
  never started — it needs a Meta business app, a number and template
  approval.
- **Safety:** email/web/PDF content is untrusted; destructive or outward actions (send, delete, post) are confirmed; the assistant reports rather than acts when it hits a wall.

### 7.1 Chat controls (assistant page)

The assistant page becomes **one continuous thread** (`assistant_conversations.is_primary`), with:

| Control | Backing |
|---|---|
| **Context size** — how many previous messages get replayed to the model | `assistant_settings.context_message_limit` (0–200, default 20) |
| **Clear chat** — wipe messages, or archive the thread and start a fresh one | `POST /assistant/clear { mode: 'wipe' \| 'archive' }` |
| **Model / temperature** | `assistant_settings.model`, `.temperature` |
| **Character (charter)** — name, tone, style notes, check-in time, inactivity threshold | `assistant_persona` |
| **Auto-send guard** | `assistant_settings.allow_auto_send_email` (default **off**) |
| **Effort** — how hard it thinks: light / default / deep | `assistant_settings.effort_mode` (default `default`); per-message override `POST /assistant/messages { content, mode }` |

### 7.1a The agent core (Phase 19)

One request may contain several tasks. The agent on LOCAL routes the request to
the capabilities it needs, plans the separate things being asked for, executes
them (reads in parallel where that is safe), then **reconciles every planned
step against the receipt trail** before it writes one reply — so "I added them
to your calendar" is only ever said when `skill_invocations` agrees.

| Table | Holds |
|---|---|
| `agent_plans` | one row per planned turn: request, intent, mode, status, and why those capabilities were offered |
| `agent_plan_steps` | one row per step with its settled status (`verified` / `queued` / `failed` / `not_attempted`) and the invocation that settled it |

Both owner-only RLS, written with the user's own client. Read back at
`GET /assistant/plans`; the capability list at `GET /assistant/capabilities`.
Spec: `docs/AGENT_SPEC.md`.

### 7.2 Scheduled buddy tasks

User-defined jobs: *"every weekday 08:30 report me"*, *"on the 1st email X"*, *"once on Friday text me"*.
`assistant_schedules` + `assistant_schedule_days` (4NF for multi-day weekly) + `schedule_runs` (audit).
Recurrence: `once | daily | weekly | monthly | cron`; actions: `notify | report | email | chat_message`;
channels: `push | telegram | email | in_app`. Full field table in `backend/README.md`.

---

## 8. API surface (v1, REST over Supabase JWT)

**render** — everything except `/assistant/*` and `/skills/*`:

```
/api/v1/auth/signup|login|refresh        POST          (auth is brokered here; refresh: 401 = token dead, 503 = Supabase unreachable)
/api/v1/auth/logout                      POST          (revokes this device's session; no guard — works with an expired token)
/api/v1/me                               GET/PATCH
/api/v1/me/activity                      POST          (heartbeat → inactivity nudge)
/api/v1/me/realtime                      GET           (project URL + publishable key)
/api/v1/me/push                          GET           (VAPID public key)
/api/v1/library                          GET/POST/PATCH/DELETE
    PATCH accepts `position_at` (when the device recorded the position): an older one than
    `*_details.position_updated_at` (0023) is ignored — newest position wins across devices
    /:id/annotations  /:id/bookmarks  /:id/reading-sessions  /:id/listening-sessions
/api/v1/reading/sessions?days=           GET           (every book's sittings in the last `days` (1–400, default 120),
                                                       oldest first, capped at 5000 — the web's reading stats, Phase 14.4)
/api/v1/listening/sessions?days=         GET           (the same for listening sessions — the progress card's week/month
                                                       "Listened"; rows are written by the web player since Dec 2026)
    (creates accept a client `id` uuid; a retried create returns the existing row — offline outbox)
    /:id/pdf-text/upload-url|url|confirm POST/GET/POST (signed URLs, brokered)
/api/v1/collections                      GET/POST/PATCH/DELETE  (+ /items/:id)
/api/v1/knowledge                        GET           (derived from annotations; embeds the source item's
                                                       id/title/type/creator/cover — the web groups by source)
/api/v1/calendar/events|categories       GET/POST/PATCH/DELETE
    /events/:id/complete                 POST/DELETE   (mark done / undo; 12h window enforced)
/api/v1/tasks                            GET/POST/PATCH/DELETE
/api/v1/health/records                   GET/POST       (POST: name + started_on required;
                                                       medications ride along)
    /:id                                 GET/PATCH/DELETE (episode ID; edit a snapshot or delete episode)
    /:id/updates                         POST          (append, explicitly confirm reopening)
    /:id/updates/:updateId               DELETE        (remove later update without splitting episode)
    /:id/recover                         POST          (close entire episode; recovery date required)
    /:id/symptoms                        POST          (legacy owner action; same episode lock)
/api/v1/health/grant                     GET/POST/DELETE
/api/v1/notifications                    GET/PATCH/DELETE (+ /read-all, /:id/read; DELETE clears read ones)
/api/v1/devices                          GET/POST/DELETE
    /unregister                          POST          (withdraw by token)
    /channels                            GET/POST
/api/v1/schedules                        GET/POST/PATCH/DELETE
    /upcoming?hours=48                   GET           (flattened occurrences — the clock;
                                                       includes calendar-event reminders)
    /:id/runs                            GET
/api/v1/gmail/status|accounts|messages   GET           (status also reports creds source)
    /connect                             POST          (body {mode:'read'|'send'} → consent URL)
    /callback                            GET           (no guard: signed `state` is the auth)
    /oauth-config                        GET/POST/DELETE (in-app Google app creds; secret
                                                       encrypted + write-only)
    /sync                                POST
    /accounts/:id                        DELETE
/api/v1/habits                           GET/POST      (GET → {today, timezone, habits[+logs]})
    /:id                                 GET/PATCH/DELETE
    /:id/toggle-today                    POST          ({date?, done?}; 403 unless date is
                                                       today in the profile timezone)
    /:id/insight                         GET           (coach line, light model, cached)
/api/v1/nodes/status                     GET           (is the laptop awake?)
/api/v1/internal/gmail/send              POST          (node→node, shared secret)
```

**backend-local** — the laptop, reached directly by the clients:

```
/api/v1/assistant/conversation|messages|settings|persona   GET/POST/PATCH
/api/v1/assistant/clear                                    POST
/api/v1/assistant/capabilities|plans                       GET
/api/v1/assistant/revisions/:itemId                        GET/POST  (cached state / change-aware generation)
/api/v1/assistant/proactive/run                            POST  (run the Pulse for me now, same
                                                                  gates as the cron; 1/min/user;
                                                                  {refresh_profile?: boolean})
/api/v1/skills                                             GET
/api/v1/skills/invocations|pending                         GET
/api/v1/skills/pending/:id/approve|reject                  POST
/api/v1/internal/ai/complete                               POST  (node→node; tier:'light' →
                                                                  ASSISTANT_LIGHT_MODEL)
```

Clients hold **no** Supabase credentials, so nothing hits Supabase directly —
the one exception is the Realtime socket, which uses the publishable key
served at runtime by `GET /me/realtime` and still carries the user's JWT, so
RLS decides what arrives.

---

## 9. Phased roadmap

Superseded by **`docs/PHASES.md`**, which carries every phase, its goal and
its current status in one place. The original seven-phase sketch here assumed
an Oracle VM and an always-on scheduler; both assumptions are gone.

Where it stands: Phases 0–11 are done, Phase 12 (tests — there are still
none) is next, and `docs/PHASES.md` §5 explains the ordering.

---

## 10. Decisions taken

The questions this document originally ended with, and how they were answered:

1. **Backend framework** — NestJS, in both deployables.
2. **Phone messaging channel** — neither Telegram nor WhatsApp. The in-app
   chat is the channel, with web push and Expo push to reach a closed app and
   the phone's own local notifications for anything scheduled.
3. **Auth** — Supabase Auth, email/password, **brokered by render** so clients
   hold no Supabase credentials. Gmail stays a *data* connection, separate
   from login. Social sign-in is not wired in the thin-client model.
4. **Mobile stack** — Expo / React Native, sharing `shared/` with the web.
5. **Raw PDFs in the cloud** — no. Only the extracted JSON and annotations
   sync; the file stays on the device that imported it, and a scanned PDF is
   read there too rather than being uploaded to an OCR service.

---

🤖 Generated with [Claude Code](https://claude.com/claude-code)


## Reliability review branch (2026-12-24)

See [RELIABILITY_REVIEW.md](RELIABILITY_REVIEW.md) for the staged accuracy, notification control/delivery and capability changes, safety contract, model/cost assessment, tests and outstanding deployment gates. These changes are proposed; no production migration, merge or deployment has been performed. SQL migrations 0033–0035 have a disposable PostgreSQL 15 integration runner at `supabase/tests/staging.migration.cjs`; see the local staging results and hosted-staging gate in the reliability review.

### Scheduler upgrade (migration 0039)
The agent's server cron remains the owner of scheduled work. New Remind me occurrences are server push jobs; calendar/legacy brief OS arming remains. Migration 0039 adds revision-checked transactional writes/claims, an AI/email execution journal and explicit uncertain outcomes. See [Phase 1 verification and deployment gate](UPGRADE_PHASE_1.md). Deploy migration before core/agent.

### Offline podcasts — optional public publisher audio relay
Audio never persists in the core API or Supabase. The core can stream a configured, verified publisher RSS enclosure for an authenticated user whose owned podcast matches the approved episode identity. The endpoint accepts a GUID only, checks exact redirect hosts, audio type and length, and bounds concurrent/total transfers. OPFS/IndexedDB holds downloaded audio and local manifests. Migration 0043 adds optional timestamp provenance to existing annotations and listening sessions only. See `docs/PODCAST_OFFLINE.md`.

### Android habit notifications and RSS playback

Habit reminders remain separate from Calendar/Schedules. The Android wrapper
arms local habit occurrences from the synced profile timezone and advertises
exact occurrence keys for server push deduplication. Server-side habit pushes
re-check the habit and today before delivery, and one-hour snoozes use the
existing durable notification job table. The Android RSS playback service
is generated by Expo prebuild and owns the system MediaSession; YouTube
remains within its supported playback surface. See
[Android habit/media validation](ANDROID_HABIT_MEDIA_VALIDATION.md) for
deployment and device-verification steps and limitations.

### Ledger Daybook schema (0047)

The existing owner-scoped `ledger_entries` / `ledger_write` contract adds a nullable `classification` field and `transfer` kind. A transfer is a recorded movement between the user's own accounts, not income, expense, or repayment. No funds are moved by My Pro. Snapshot/verify originals in a restricted backup schema before altering the table; the unchanged-original-record check aborts the transaction on mismatch. Existing clients can omit classification; old rows retain original labels. Apply the migration only after a verified production backup, before deploying the matching API and frontend.

### Calendar reminder picker (migration 0048)

Calendar events and reminders now have explicit, mutually exclusive
`reminder_offset_minutes` or `reminder_at`, a saved IANA zone, recurrence
(once/daily/weekly/monthly) and a queue revision. Migration 0048 is additive:
old `event_reminders` and their native arming behavior are preserved.
New explicit choices enqueue one server notification per occurrence; the
agent's existing single minute clock replenishes recurring occurrences and
drains the durable `notification_jobs` queue. Changes cancel outstanding jobs
and create jobs for the new revision in the same database transaction;
dispatch also rechecks the revision. Exact timestamps are one-off; repeats
use offsets. All-day items are anchored at 09:00 in the saved time zone.
Monthly series skip months without the selected day. Recurring calendar
items are projections of one series; edit/delete applies to the series.

**Deployment order:** apply and verify 0048 in the target database, deploy
both Render services, then the frontend. Old clients continue to support
legacy events; after editing a legacy event into a server reminder the shell
re-arms to remove its old local alarms. A live registered-device push and
Android Back gesture need end-to-end verification on the deployed build.

### Offline calendar receipts (0049, review only)
Add owner-scoped immutable operation receipts with request fingerprints, no
event-text copies. Security-invoker RPCs apply create or version-checked
edit/delete/complete/uncomplete and the existing notification job trigger in
one database transaction. Receipt remains after deletion to prevent replay
resurrection. The calendar service reads back the resulting row; the dedicated
offline endpoints are separate from legacy routes. Knowledge annotation text
edit/delete uses a compare-and-set updated_at check on the existing RLS table.
No Ledger/Health changes. Verify 0049 on disposable Postgres after 0048
including RLS, conflicts, concurrent retries, rollback and deletion before
any production SQL or rollout. Production migration/deployment not approved.

### Offline schedule receipts (0050, review only)
0049 parser fix and 0050 service-only schedule mutation RPC have passed disposable
PGlite engine tests after 0048. 0050 records owner/operation identity, stable
request fingerprint, and authority revision, with a transaction wrapping the
existing schedule save/delete RPC. Only explicitly supported push/in-app
notify/chat_message drafts are accepted. Email/report schedules remain online.
Apply 0049 then 0050 before deploying the new clients and Render endpoints;
production migration/merge is not authorized. No new cloud Health backup.

### Offline protected data — reliability follow-up (2027-01-02)
Protected offline writes use immutable owner-scoped encrypted IndexedDB operations; a stalled transport must not block local appends. The transport reloads committed operations before selecting each send. A blocked protected operation and same-entity dependent chain are discarded only in one transaction on explicit review. Cross-tab pending full-row edits must be based on the actual prior projection before inheriting its receipt, otherwise the UI requests reopening the record. Involuntary auth loss only locks access; it never destroys queued ciphertext or its key. Explicit logout retains pending protected operations under their original owner, and purges private snapshots/key only if the journal and persisted queue are both clean under coordinated writer/transport locks. Protected snapshot refresh tickets are shared across tabs; no personal content is stored in the ticket. This is not protection against browser storage eviction, malicious same-origin scripts, or physical compromise. No schema change or production migration by this follow-up.

### Optional Android on-device AI (Phase 6 candidate)
A separate, non-exported Android :localai bound service owns the device-only
model directory and inference. Its API is a narrowly scoped origin/account
fenced WebView bridge, not a Render/agent/Supabase API. No prompt, generated
text or model weights are synced; no schema/clock/queue ownership changes.
Only explicit reader selected-passage and numeric habit-coach calls are
accepted. Existing cloud paths are separate; there is no automatic fallback.
See [implementation and acceptance gates](OFFLINE_PHASE_6_IMPLEMENTATION.md).

### Device-generated revision history (0052 candidate)
Render serves /library/:itemId/local-revisions (GET/POST). The additive
owner-RLS library_local_revisions table is immutable for authenticated users.
Client UUID identifies a version; exact independent readback permits idempotent
retry and refuses mismatched replay. Existing agent library_revisions leases and
cloud generation are unchanged. Only generated text and manifest hashes sync.
Pending versions are durable outbox operations, settled only after exact receipt
and owner-scoped local cache commit; revision failures do not stall unrelated
writes. Apply migration 0052 before release; no production SQL performed.
