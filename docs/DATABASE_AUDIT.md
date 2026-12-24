# MyPro database health review — 2026-12-24

## Scope and verification

Reviewed the complete public schema represented by migrations 0001–0035 and the current application code. Applied it to an isolated PostgreSQL 15.20 database with synthetic users and minimal Supabase auth/storage/cron scaffolding. Catalog: **73 application tables, 73 primary keys, 73 RLS-enabled tables, 96 foreign keys, 135 indexes, 249 policies, zero exact duplicate index pairs**. There are 33 foreign keys without a matching unconditional leading index; these are review candidates, not necessarily missing indexes that should be added (partial indexes and existing workloads matter). Existing 46 integration checks passed; an additional audit-positive-control test detected deliberately inserted same-name library rows, cross-owner annotation and collection links, and a PDF-text object orphan. No real database or health records were read, changed or deleted.

## Normalization and integrity

Most of the core model is relational and well structured: separate tables for book/podcast/article/note details, collection/tag junctions, reminders, habit days/logs, schedules, notification devices/jobs/deliveries. Per-habit per-day logs and notification occurrence keys are unique. This is not a proof of universal 4NF. Some denormalization is intentional (structured AI cards, job payload snapshots, JSON checkpoint state, derived progress, cached search responses). Do not remove those blindly.

| Priority | Finding | Evidence / proposed remediation |
|---|---|---|
| P0 | Parent/child owner IDs can disagree; foreign keys prove existence but not same ownership. | 0001, 0002, 0012, 0014, 0027: compare 25 non-health relationships including annotations, messages, habit logs and junctions. Confirmed with synthetic authenticated cross-owner annotation/collection writes. Add same-owner constraints/endpoint validation in a separate migration after checking live mismatches. Do not silently reassign or delete existing rows. |
| P0 | Old chat and unread notifications are deleted by the existing policy even if not archived/read. | 0019 `prune_old_history()`: unconditional 365-day chat and 180-day notification deletion. Episode generation is best-effort, not proof each message was preserved. Change under approved retention policy to protect user content and unresolved alerts. |
| P1 | Book deletion can leave extracted text in object storage; re-upload removes the old object before a new upload is confirmed. | `backend-render/src/library/library.module.ts` remove; `pdf-text.module.ts` uploadUrl/confirm. Count orphan candidates, then validate no current item, recorded reference or pending upload before deleting using Storage API, not SQL against storage.objects. Make replacement atomic/safe in a later PR. |
| P1 | New history tables grow without a retention policy. | 0012 `agent_plans`/`agent_plan_steps`; 0034 `notification_jobs`/`notification_deliveries`; 0004 `pending_actions`. Use explicit lifecycle states, compact diagnostics and verified retention; never prune scheduled, sending, unresolved approvals or uncertain deliveries blindly. |
| P1 | Repeated request payloads increase storage. | `skills.service.ts` stores args/results, `assistant.service.ts` stores tool-message copies of args, plan request, and audit correlation. Keep the invocation as the canonical receipt, reference its ID in chat; cap/redact diagnostic payloads without losing approvals, action verification or card data. |
| P1 | Subtype/derived fields can diverge. | 0001 `library_items.progress` versus book page/podcast time; subtype tables can accept inconsistent types; API base/detail writes are separate. Preserve manually set progress when position is unknown; make synchronized updates transactional and enforce subtype correctness. |
| P2 | Case/space duplicate candidates and unreferenced tables. | 0001, 0014: case-sensitive uniqueness; titles can be genuinely distinct editions. Review candidate counts, never merge solely by title. Six non-health tables have no direct current app-source reference: email_attachments, email_labels, email_message_labels, item_sources, system_jobs, user_phone_numbers. External/legacy usage must be verified. Health tables are out of scope for cleanup decisions. |
| P2 | Index overhead and relationship performance. | No exact duplicates in the staged catalog. Evaluate 33 FK index candidates by real query plans, data size, and usage; do not add or drop all automatically. |

## Full schema inventory and retention classification

| Domain | Tables | Default disposition |
|---|---|---|
| Identity | profiles, user_activity, user_phone_numbers | Keep; review unused phone-number table without revealing contents |
| Calendar/tasks | event_categories, calendar_events, event_reminders, tasks, task_tags, tags | Keep user content, history and associations |
| Library | library_items, book_details, podcast_details, article_details, note_details, collections, collection_items, annotations, annotation_tags, bookmarks, reading_sessions, listening_sessions, library_revisions, item_sources | Keep user content, position, reading/listening history; audit derived/orphan references |
| Habits | habits, habit_days, habit_logs, habit_insights | Keep streak history; one cached insight per habit |
| Health | health_records, health_symptoms, health_medications, health_documents, health_access_grants | Excluded from row-level audit/cleanup; keep |
| Connected accounts | gmail_accounts, google_oauth_config, email_messages, email_labels, email_message_labels, email_attachments, email_insights, strava_accounts | Keep account configuration; email cache ages only after review; never touch original Gmail messages |
| Assistant | assistant_persona, assistant_settings, assistant_conversations, assistant_messages, assistant_memory, narrative_snapshots, memory_episodes, attention_threads, agent_plans, agent_plan_steps, skill_invocations, pending_actions | Preserve chat/memory/settings; bound derivative receipts/logs after approval |
| Schedules | assistant_schedules, assistant_schedule_days, schedule_runs, system_jobs | Keep user schedules; prune eligible run history only |
| Notifications | device_tokens, notification_channels, notifications, notification_preferences, notification_jobs, notification_deliveries | Keep active jobs, preferences, unread alerts, valid devices; lifecycle-aware cleanup only |
| Research/proactive | research_cache, research_usage, interest_profile, interest_profile_sweeps, proactive_dispatch_log, interests, interest_findings, interventions | Keep explicit interests; bound cache/telemetry; preserve dedupe windows |
| Operations | audit_log, node_status, service_pings | Bound diagnostics; preserve security trail |

## Historical retention proposal — superseded by conservative implementation below

Existing scheduled policies (0013, 0015/0018, 0019, 0026) include expired research cache; pings 14 days; research usage 90; proactive dispatch 60; interest signals 180; runs/findings 120; receipts/interventions/notifications 180; security audit, email metadata and conversation 365 days. Actual cron execution not verified. In particular, the existing raw chat and unread-notification rules need safe review rather than more aggressive deletion.

Proposed: terminal notification jobs and associated delivery details 180 days, with minimal idempotency tombstones retained for the required dedupe window; exclude uncertain and active jobs. Resolved plan traces 180 days (child steps cascade); expired/rejected action payloads 90 days, preserve pending and approved audits; archive older narrative snapshots before considering keeping latest 8. Keep confirmed-invalid push tokens eligible for existing removal; never drop tokens based on inactivity alone. Full tool logs should be kept long enough for diagnosis and approval, with bounded/redacted text and no redundant payload copies. Protect original content, habits, reading history, schedules, books/PDFs, annotations, chats, contacts, credentials, health and long-term memories. No hard-coded database quota assumption; use measured database and Storage usage, record a trend, then adjust policy. PostgreSQL deletes make space available for reuse after vacuum; they do not guarantee the database file immediately shrinks. Avoid VACUUM FULL or bulk destructive operations.

## Run on actual Supabase — read only

After applying 0033–0035, open the Supabase production SQL editor and run [database_health.sql](../supabase/audit/database_health.sql). It executes inside a read-only transaction and returns a single JSON report of aggregate table/index sizes, estimated row counts, candidate counts, orphan references, redundant payload bytes and dry-run retention counts. It does not return record IDs, emails, titles, message contents, credentials or health content. The optional commented cron queries inspect schedules and execution history; they do not run jobs. Object Storage's actual binary usage must separately be checked in the Supabase dashboard; table sizes do not measure the object contents.

Review the report and choose retention options before applying any cleanup. Back up first, preview affected row counts, preserve dedupe/approval records, apply in small batches only after explicit approval, and verify that the UI and assistant return the same user content. No production schema change or data deletion has been executed by this review. The implementation branch contains the following staged migrations.

## Implemented follow-up — 0036–0038 (staging only)

- **0036: database integrity.** Same-owner triggers cover 22 direct relationships and four junctions, including mailbox-level isolation; referenced owners and library types are immutable. New plan-step receipt FK (NOT VALID so old dangling references are retained for review) with a partial index. Validate the FK only after the production audit confirms or a human reconciles old references. Delivery history can retain retired device IDs; new links require a current matching owner. Legacy assistant health RPC access revoked. No data backfill or bulk delete.
- **0037: retention safeguards.** Replaces existing 0019 routine to preserve raw chats, all notifications, email metadata, receipts and security audit. Keeps existing generated cache, schedule run, research usage, intervention and interest finding windows. Creates admin-only dry-run and explicitly opt-in bounded compaction. No new cleanup scheduled or performed by the migration.
- **0038: atomic library writes.** App/agent create parent and correct subtype inside one transaction. Patch acquires a row lock before comparing offline positions; invalid patch rolls back all writes. Concurrent loose notes share a single generated notebook, with notebook and annotation committed atomically; pre-existing duplicate notebooks require a choice. Existing manual progress is preserved. PDF signed upload uses overwrite rather than deleting first; confirmation verifies path and object existence. Tool-message payload references the canonical invocation instead of copying arguments (fallback when receipt is absent). No UI/gesture changes.

### Recommended retention policy (approval still required before additional compaction)

| Data | Treatment |
|---|---|
| Personal content, reminders, messages, notes, reading/learning history, habits/streaks, calendars, health, memory and approvals | Keep; no additional age-based deletion |
| Terminal notification jobs >180 days | Compact payload and eligible delivery diagnostics, retain occurrence key, timestamp, status/reason and notification reference; never compact uncertain or active deliveries |
| Completed/failed plans >180 days | Remove technical plan traces only if no pending/queued step or pending/approved associated action; preserve raw conversation and tool receipts |
| Rejected/expired actions >90 days | Compact payload; preserve audit/description/state; do not touch pending/approved |
| Unlinked resolved read receipts >180 days | Compact inputs/results; preserve receipt metadata/status/error; leave writes, approvals and linked receipts alone |
| Duplicate-looking rows, orphan PDFs, unused tables, foreign-key index candidates | Review actual counts/usage first; do not delete or merge based on name or assumption |

The compaction keeps small audit and dedupe records; database growth is reduced but not mathematically bounded (personal content and minimum audit records can continue to grow). Object storage usage is separate. Higher retention or archival needs can be assessed against actual size trends.

### Deployment gate (important)

1. Back up production first. Run [database_health.sql](../supabase/audit/database_health.sql) in Supabase SQL Editor; share the aggregate JSON report. On mobile, use the four shorter independently runnable scripts instead: [01 schema and size](../supabase/audit/01_schema_and_size.sql), [02 ownership](../supabase/audit/02_ownership_integrity.sql), [03 duplicates/library/storage](../supabase/audit/03_duplicates_library_storage.sql), [04 retention and usage](../supabase/audit/04_retention_and_usage.sql). Copy each entire file from its first line through the final COMMIT into a fresh SQL Editor query. The split output contains the same report fields. No health content, individual IDs or secrets.
2. Apply [0036](../supabase/migrations/0036_database_integrity.sql), [0037](../supabase/migrations/0037_retention_safeguards.sql), [0038](../supabase/migrations/0038_atomic_library_writes.sql) in order, one transaction per file. **Do not merge/deploy the new app code before verifying these RPCs exist.** New library code requires 0038; old deployed library writes remain compatible with the new schema. Keep production backups and check existing owner/type inconsistencies before rollout.
3. Run the audit again and `select public.mypro_technical_retention_preview();` as DB owner, then review the counts. This is read-only. Do not run the apply mode until separately approved. Actual cleanup, deduplication, FK validation and any index decisions depend on the live results.
4. Verify app library create/update and PDF sync, notification delivery and user-facing health UI without accessing health content; confirm scheduler boots. These cloud/phone checks cannot be done in disposable staging.

### Verification

PostgreSQL 15.20 native isolated cluster (synthetic data; Supabase auth/storage/cron shims). Baseline 46/46 integration checks; after changes 85/85, including 39 new regressions for cross-account references, mailbox/receipt integrity, no health RPC access, correct subtypes, rollback on invalid patch, stale offline sync around midnight, preview-only retention, terminal job dedupe and uncertain deliveries, preservation of personal records, repeated compaction, and equivalence of the four independent audit queries. Backend agent: 595/595; core API: 123/123 (including 8 new targeted tests); both TypeScript checks passed. Post-migration catalog: 73 tables, all with PK and RLS, 97 foreign keys, 136 indexes, zero exact duplicate indexes. Live production rows, cloud cron, storage, phone and exact database size are **not verified**. No real data deleted.
