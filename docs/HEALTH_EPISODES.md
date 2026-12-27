# Health episode lifecycle (0044)

## Current release: 0044

Health is user-owned. Run 0040 first if it is not already applied; 0044 is a new migration, not a rewrite of an applied file.

- Each episode has an independent editable title, ordered dated entries, recovery date/note, previous recovery notes, and an optional same-owner recurrence link. Initial titles use the first existing snapshot; all old snapshot titles remain unchanged.
- Every episode remains editable after recovery. Backdated updates can be inserted anywhere within the start/recovery range; updating the first date uses Edit episode. Duration counts inclusive calendar days in the profile timezone.
- Recover, edit recovery, reopen, and recurrence are separate operations. A recurrence creates a new episode; historical corrections do not reopen it.
- Deleting an update or episode marks it deleted without deleting its child data. Undo can restore the original IDs, including after refresh through Recently deleted. Only episode deletion can remove the initial entry from the visible history.
- Medication snapshots carry active courses, and support stable IDs when edited, dosage, frequency, start/end, completed/stopped. Removed medicine rows are an explicit edit; the migration itself never deletes any historical data.
- Revision checks prevent stale UI writes; create/add-update requests use mutation IDs to deduplicate retries. Health drafts stay in memory rather than sensitive local storage. Offline saves show errors and retain the form; reloading an unsaved form requires discarding it (browser warning support varies).

### Deployment gate

1. Take/verify a **provider backup** if available, and pause Health writes. If 0040 is not applied, follow its legacy procedure below first. Do not commit or transfer any real Health data.
2. Apply `supabase/migrations/0044_health_episode_lifecycle.sql` as database owner. Before altering schema it locks and snapshots all five Health tables in the private `mypro_health_backup.episode_0044` table, compares the payload/hash, and checks all old fields again before committing. A failure rolls back the migration. Keep the private backup; review retention separately. Documents are metadata here, not storage objects. No real account backup can be verified from this dev workspace.
3. Verify `verified_backup_hash` is returned (do not publish the hash or backup contents), then deploy the corresponding backend/frontend. The new backend uses versioned v2 RPCs and will return maintenance instead of falling back to the old delete implementation if 0044 is missing.
4. Verify the real account read-only before any production edit; ensure the existing episode/update counts and dates match. Test an explicitly synthetic episode if authorized. No migration or deployment was performed in the dev audit.

### Regression matrix (synthetic only)

| Case | Test layer |
|---|---|
| Legacy migration: graph, dates, all original fields and child IDs, consent and owner isolation | PostgreSQL 0040/0044 |
| Private snapshot, hash and no loss; title/start edits, old recovered, ongoing | PostgreSQL + mobile |
| New entry, blank name, idempotent two taps, backdate, date correction, future/pre-start | PostgreSQL + mobile + model |
| Recovery note, same-day duration, undo, reopen, link recurrence | PostgreSQL + mobile |
| Delete and restore original update/episode, after refresh, owner isolation | PostgreSQL + mobile |
| Active medicine prefill, dosage/frequency/start/end/status, 0 and 25 medicines, legacy IDs | PostgreSQL + mobile + model |
| Month/year and leap-year duration, IST midnight on UTC device | Model + mobile |
| 51+ entries, 10,000-character note, scrolling, no hidden action footer | PostgreSQL + mobile |
| Hardware Back equivalent, unsaved warning, refresh guard, failed write and same-token retry | 390px Playwright; physical device still requires testing |
| Virtual viewport 390×460 and reachable Save | Playwright; real IME/Android Back not verified |
| Legacy native screen | Typecheck; native device runtime not verified |

Commands: see below for PostgreSQL, frontend model and mobile tests. The updated mobile fixture mocks every API call and blocks external traffic. Set `BASELINE=1` to probe missing behaviours on the original frontend; current frontend should run without BASELINE.

### Design research

- [Migraine Buddy: edit logged attacks](https://migrainebuddy.com/help-center/category/using-migraine-buddy/) — edit historical episodes and dates.
- [Bearable: track symptoms over time](https://bearable.app/support/howto/how-to-use-bearable-to-monitor-your-symptoms-over-time/) — quick symptom observations and medication details.
- [Apple Health: log medications](https://support.apple.com/en-in/105064) — distinguish medication schedule/history from a status log.

## Historical 0040 release (superseded by 0044)

## Root causes and fix
- The old API used the last edit timestamp as a 10-day expiry even for ongoing records. This prevented recovery and corrections. End date now controls the window, and ongoing episodes have no deadline. The tenth calendar day after the end date is still editable; the next midnight is the exclusive deadline, calculated in the profile timezone.
- Continuations used the new-sickness wizard and stored a parent ID. They now select an editable episode, prefill the latest symptom, severity, doctor and medicines, default to today's update date and save a new snapshot. An ended editable episode requires explicit reopening confirmation. Original start stays unchanged.
- The database stored separate rows without episode identity; UI counted raw rows and deletion could split a chain. A separate episode table provides stable identity, and position/date order preserves the history. Root IDs are reused. Original record fields, IDs, timestamps and child tables are preserved. If legacy links branch, they become one ordered episode; equal dates are ordered by depth, creation time and ID. The latest snapshot's end date is the migration's proposed episode end date. Cycles, cross-owner links, missing starts, backwards or future dates abort the migration.
- All episode mutations use an owner-scoped, transactionally serialized database RPC. Stale updates conflict instead of silently overwriting. Assistant health access remains disabled as in 0036.

## Safe deployment procedure (manual)
1. Run `supabase/health/0040_preview.sql` in the live Supabase SQL editor. Review the before/after groups, problems and counts. No updates happen. Keep results private; never commit health titles, IDs or backup payloads to GitHub.
2. Stop Health edits during the release. An optional durable snapshot of the four original health tables may be created by running `supabase/health/0040_backup.sql` separately. A provider backup is recommended for independent disaster recovery but is not required by 0040. If using the optional snapshot, compare its hash to the exact preview hash and review again if data changed.
3. Run `supabase/migrations/0040_health_episodes.sql` once, unchanged, in the live Supabase SQL editor as database owner. No placeholder or hash substitution is necessary. It locks the original tables, rejects invalid dates/links, compares all original rows and child fields against the transaction-local snapshot, and rolls back on any discrepancy. Temporary data is dropped at commit; no durable copy is retained unless the optional snapshot was explicitly run.
4. Confirm the returned `migration_result` has `original_fields_preserved: true` and the expected episode/update counts. Deploy the matching backend and frontend. A short Health-only maintenance window is possible: the old backend cannot write after 0040 and the new backend reports a retryable maintenance error until 0040 is applied, rather than treating unavailable data as empty. Other app functionality does not need a schema change.
5. Confirm real-account Health view lists the expected episodes, ongoing ones remain editable, and the timeline matches previous entries. The migration is atomic, but it is not a substitute for a provider backup when restoring after subsequent edits. Never drop the new tables blindly after use. If an optional durable backup was created, do not delete it without an explicit retention decision; it includes sensitive data, including any subsequently deleted entries.

## Reproduce verification
- Backend: in backend-render, `npm test -- test/health-records.test.ts`.
- Frontend: in frontend, `pnpm exec vitest run src/components/health/healthModel.test.ts`.
- PostgreSQL: install PGlite in an isolated temporary directory and run `MYPRO_PGLITE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node supabase/tests/health.episodes.mjs`. It creates only a disposable database and runs the actual migration without a durable backup, including transaction rollback and synthetic owner/consent, invalid link, date, atomicity, reopen, boundary and data-preservation cases.
- Mobile: run Vite with `VITE_API_URL=http://127.0.0.1:8453/api/v1`, then `CHROMIUM_PATH=/path/to/chromium MYPRO_SCREENSHOTS=/tmp/health-shots python frontend/tests/health_mobile_check.py`. The 390 × 844 test uses entirely synthetic data, intercepts all API requests, and blocks external requests. It exercises continuation, timeline animation, recovery, confirmed reopening, reduced motion and episode counts.

### Recorded verification (0044)
- Original frontend at 6cf1569: 11 targeted mobile regression probes failed (search, recovered edits, title edit, footer, overflow, date edit, dirty refresh, IST default, backdate minimum, dose field, recovery note).
- Updated frontend: 28/28 mobile regression checks, 12/12 Health model tests; TypeScript and Vite production build passed.
- Database: 29/29 PostgreSQL integration checks (19 historical 0040 checks, 10 new lifecycle checks).
- Backend: 12/12 Health tests; TypeScript and Nest production build passed.
- Native fallback: TypeScript passed using `--module esnext` (default configuration encounters an existing unrelated notify.test.ts error). APK/device and real IME tests were not run.
- Production data, live backup and migration, full network disconnect and device-level Android behavior were not verified. All fixtures are synthetic.
