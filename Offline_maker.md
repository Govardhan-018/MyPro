# Offline_maker — MyPro Offline-First Development Contract

**Owner-approved scope:** offline-first core, reliable cloud synchronization, optional on-device AI for Reader and Habit Coach, then Reader AI improvements.
**Status as of 2027-01-02 (Asia/Kolkata):** Phase 1 source audit complete; Phases 2–5 partial implementation on feature branch. Physical-device and production gates pending; not a release candidate.
**Repository:** https://github.com/Govardhan-018/MyPro
**Default branch:** main. This document is a handoff and implementation contract, not evidence that work has been completed.

## 0. Instructions for the next AI/session

1. Read this file, AGENTS.md, docs/PHASES.md, docs/BACKEND_PLAN.md, and relevant current implementation/docs. Inspect the current main HEAD, open work branches, migration ledger and recent commits. Do not assume older README or handoff statements reflect production.
2. Check the progress ledger at the end of this document. Verify any claimed completion against code, test evidence, migration status and actual release state. Resume the first incomplete stage; do not redo finished work or overwrite unrelated changes.
3. Start with the read-only Phase 1 audit. Report concrete findings with file/function names and evidence before modifying implementation. Present scope, migration impact, risks and proposed release gates. Do not start later phases until their prerequisites are verified.
4. Work on small, isolated branches and commits. The owner normally approves merging to main; this document does not authorize future merges, deployments, production SQL, destructive operations, external messages or paid services. A push to main triggers deployments; production SQL is separately applied. Follow AGENTS.md and ask for missing approvals, including tests if required by repository instructions. Document test results, not just claimed passes.
5. Keep docs/PHASES.md and the architecture contract current when applicable. Update the progress ledger in this file at every completed or interrupted stage: branch/commit, actual changes, tests, limitations, migration/deployment state, next exact task. Never mark something released based only on a code change or a mocked test.
6. If you have no access to the repository, device, production service or database, say precisely what you cannot verify. Continue safe work where possible; never fabricate results or credentials. No web/LLM call should be needed for ordinary offline operations.

## 1. Product goals and non-negotiable constraints

- Single-user personal operating system, primarily Android (existing Expo/React Native WebView APK), also browser/laptop.
- Existing free infrastructure: Vercel web frontend, Render core and agent free instances, Supabase Postgres/Auth/Storage, free-tier LLM providers. Aim for near-zero recurring cost; no paid services without explicit approval. Never make core functionality dependent on an LLM or always-awake server.
- Make normal daily operations usable without the network, including when Render is asleep. Persist local changes immediately and reconcile with cloud when connectivity returns.
- Cloud remains the canonical durable record across devices; local database is the UI's immediate read source, including pending changes. Clearly distinguish pending, synced, conflicted, failed and offline/stale states.
- Preserve the current Today screen (no daily goal), navigation, themes, fonts, colours, layout, Pocket Tickets Ledger, Adaptive Aura podcast player, reader themes, existing functionality. No complete redesign or unrelated features. Motion polishing is a later separate task; don't alter existing interactions merely to implement offline functionality.
- Protect user content, existing notes, highlights, progress, history and financial records. No destructive migrations, broad cleanup, account resets or silently discarded writes. Health privacy rules remain intact; no new health backup without owner's explicit consent. Existing canonical health records may sync normally as authorized; health is excluded from local AI.
- Keep large downloaded audio/model files device-only. Do not create cloud storage costs for them. Don't duplicate raw user content merely for caching. Bounded history/logs/cache retention without deleting required records.
- Use UTC for stored instants; use the profile/account timezone (normally Asia/Kolkata) to derive local day/recurrence. Convert exactly once. Do not depend on server host timezone.
- One scheduling authority per occurrence. Preserve existing notification jobs, delivery controls, quiet hours, daily limits, cancellation, dedupe and accurate receipts. No misleading success claims.

## 2. Current known architecture (verify before acting)

- frontend/: React + Vite + Tailwind, web UI; android/: Expo WebView shell/native bridge; backend-render/: NestJS core CRUD/auth broker/connectors; backend-local/: NestJS agent/LLM/scheduler; shared/: typed API/auth/domain helpers; supabase/: migrations, RLS, storage and scheduled jobs.
- Existing offline mechanisms include frontend/src/lib/outbox.ts (library patch, annotations, bookmarks and reading/listening sessions; localStorage per user, UUID idempotency and position timestamp checks in previously inspected source), reader cache, offline book storage and frontend/public/sw.js app shell caching. Reuse and migrate carefully; check latest code. The current outbox is not assumed to support every module.
- Existing podcast offline implementation uses publisher-authorized RSS audio, local OPFS/IndexedDB when supported, separate timestamp provenance for YouTube/RSS. Preserve notes and source positions; don't download YouTube media or bypass publisher restrictions. Previous Android download/playback regressions require device proof.
- Existing reader has OCR/extraction/cache/versioning and Intelligent Revision. Scanned PDFs with bad OCR layers and long first-open waits were reported; preserve anchors and raw-page access. Inspect current fixes before adding anything.
- Calendar, habits, health and Ledger already have validation, notification and lifecycle rules. Reuse the established mutation services/RPCs, not parallel duplicate business logic.
- Prior owner history: intermittent notifications, UTC/local mismatch, contradictory AI text/card, library status mismatch, internal-step leakage, stuck checklist; use these as regression cases. Don't assume they are currently unfixed.

## 3. Scope and offline behavior

| Module | Offline read | Offline changes | Notes / online boundaries |
|---|---|---|---|
| Today | Cached agenda and local state | Underlying supported actions | Preserve original screen; show stale indicators only when useful |
| Calendar | Cached events/reminders | Create, edit, delete, complete per rules | Local validation and device alarm reconciliation; shared recurrence rules |
| Habits | History, cadence, streaks, stats | Log completion, edit permitted fields | Explicit done state, account-local date; delayed sync must not become illicit historical edits |
| Library/Reader | Downloaded books/extracted pages | Notes, highlights, bookmarks, progress | New remote sources require connectivity; OCR local if supported |
| Podcasts | Downloaded authorized audio and metadata | Resume position, timestamped notes, sessions | New streaming/downloading requires network; source-specific clocks |
| Knowledge | Cached notes and search | Create/edit/delete within existing APIs | Local keyword search; no mandatory semantic cloud retrieval |
| Ledger | Cached records/reports, pending entries | Draft/create/edit/delete/repayment where safe | Pending financial changes provisional until authoritative validated commit; never double-count; preserve integer paise and IOU invariants |
| Health | Protected cached episode data | Permitted episode/medication updates | No new backups or AI access; protect local data and preserve chronology |
| Settings | Local preferences/status | Local preferences, pending permitted cloud settings | Account-sensitive changes require online authorization |
| Local reminders | Known cached occurrences | Create/snooze/cancel where supported | OS permission/device limits apply |
| AI schedules | Cached history/rules | Queue supported schedule edits for sync | Execution and server-generated output online; offline edit may not reach another device until sync |
| Assistant | Cached conversation history if permitted | No new general offline chat in initial scope | Existing online assistant retained |
| Gmail | Optional already-cached permitted metadata | Online | Never claim actual send from an offline draft |
| News/weather/sports | Last known information with freshness label | Online | No invented live results |
| Authentication | Existing locally authenticated device with explicit offline access policy | No new login/signup/refresh offline | After logout or verified revocation block private access; transient network failure isn't logout |

Airplane-mode use requires initial authenticated sync and downloaded media. Do not promise offline access to content never saved on device. If an offline calendar/schedule edit cannot cancel a server reminder until sync, disclose that limitation and reconcile safely.

## 4. Phases and gates (sequential)

### Phase 1 — Read-only infrastructure audit (estimated 1–2 days)

- Inventory every module's hooks, APIs, reads, writes, client caches, exact local storage keys, ownership and data classification.
- Trace local storage and service-worker behavior on web and Android; inspect WebView capabilities/permissions, native bridge, auth refresh, lifecycle and connectivity handling.
- Trace existing outbox semantics and error handling; inspect Supabase schema, migrations, RLS, row versions, idempotency, reconciliation and notification mechanisms. Check deployed migration state only with owner-authorized access.
- Identify read-only cache vs writable local store, cold-start dependencies, conflicts, privacy boundaries, unbounded growth, destructive paths and technical risks.
- Record baseline: offline launch/read/write, warm/cold loading, storage footprint and current phone behavior where measurable. Identify where a real phone is needed.
- Deliver a feature matrix with existing/partial/missing status, concrete files/functions, risk, migration proposal, test plan and implementation order. No code changes in audit. Owner reviews the findings before Phase 2.

### Phase 2 — Local data layer and instant reads (3–5 days)

- Prefer IndexedDB for structured data and durable mutation queue in web/WebView, native private files for large media/model. Validate platform capabilities before choosing; keep existing reliable caches. Device-private encrypted/protected storage for sensitive records; do not assume IndexedDB is encrypted. If safe offline health storage can't be established, defer health offline and explain.
- Account-scoped database, versioned schemas, crash-safe migration from existing outbox, explicit ownership, local access policy, quota/low storage handling and safe cleanup. Don't duplicate pending operations.
- Cache first after authenticated initial sync; hydrate UI from local store immediately, revalidate incrementally in background, show stale/pending status. Offline/Render wake-up must not blank the page or block ordinary actions.
- Keep session handling safe: first login online, no fabricated refresh, distinguish transient failure from verified expiry/revocation; owner-approved local access/session policy. On logout, protect/purge private caches as designed, warn about pending unsynced changes, never expose them to another account.
- Gate: initial sync -> offline reopen after app kill and restart -> current data visible -> reconnect updates; no cross-account leak and no lost existing outbox/annotations.

### Phase 3 — Durable synchronization engine (4–7 days)

Design before implementation:
- A single transactional local write + queue operation, durable UUID idempotency key, owner/entity ID, operation type, payload, base version, timestamp, dependencies and retry state. Store pending changes before rendering saved status.
- Incremental pull with stable server cursor/revision (ordered with tie-breaker), pagination, revisions/tombstones or full bounded reconciliation where necessary. Never rely solely on skewed client wall-clock timestamps for conflict resolution.
- At-least-once transport, idempotent effects; deterministic operation ordering and dependency-aware replay (e.g. create IOU then linked repayment). Coalesce only safe updates. Preserve pending deletes until confirmed.
- On reconnect, app resume, periodic foreground and platform-permitted native background work: drain queue with bounded exponential backoff and single-flight locking. WorkManager is a possible Android phase extension, not an exact timer or force-stop guarantee.
- Confirm writes with authoritative readback/receipt before removing queue items; classify transient, permanent validation, auth, conflict and unknown result. Unknown results require idempotency/readback, not blind retries. Visible recoverable failures; never silently drop.
- Conflict rules:
  - Reader position: last valid position using existing provenance/timestamp checks; RSS and YouTube positions separate.
  - Notes: use revision checks; preserve conflicting versions until owner chooses/merges.
  - Habits: explicit done/undone, original authorized local date, no toggle replay; offline previous-day sync requires a narrow server contract that preserves existing historical-edit rule, not blanket bypass.
  - Calendar: version checks, safe timezone/recurrence logic, delete conflicts and reminder changes coordinated.
  - Ledger: existing transactional mutation gateway, duplicate and paise arithmetic checks; no impossible IOU state, overpayment or double-count. Pending amounts marked provisional; rejected writes preserved for correction, authoritative totals reconciled.
  - Health: preserve episode timeline and edits; no silent overwrite or exposure to AI.
- Gate: duplicate/retry, interrupted transmission, server restarts, concurrent device edits, deletion, timeout after server commit, clock offset, RLS, quota full; no lost or double-applied user data.

### Phase 4 — Extend offline support module by module (7–14 days)

Order: (1) Today + Calendar, (2) Habits, (3) Library/Reader, (4) Podcasts, (5) Knowledge, (6) Ledger, (7) Health, (8) Settings. One module/branch or independently reviewable slice. Reuse existing UI/services; show pending/failure state without redesign. Each module must pass the full offline -> restart -> sync test before moving on. Preserve all existing data and behavior. For reader, handle cold import progressively, persist extraction checkpoints if needed, preserve anchors and provenance on any re-extraction. For podcast, verify actual Android airplane-mode play/seek/lock-screen and source-specific notes; if WebView lifecycle fails, propose native Media3 after diagnosing root cause.

### Phase 5 — Offline reminders and notification reconciliation (2–4 days)

- Use existing native alarm bridge where available for explicit reminders/known occurrences; check Android permissions, exact-alarm restrictions, battery settings and reboot rearming. Keep browser fallback correctly labeled.
- Create/update/cancel local alarms atomically with local mutation where feasible. Recompute on reconnect, timezone change, completion or settlement.
- Reconcile exact occurrence IDs, revisions, armed-device state and server jobs to avoid duplicate pushes. Respect existing user notification preferences and current explicit vs automatic policy.
- Offline actions due to server-scheduled AI do not execute cloud AI. Never say cloud tasks succeeded based on cached state.
- Gate: locked-screen and closed-app real Android tests, airplane mode, snooze, reboot, time change, settlement, no duplicate local+push. Record unavoidable force-stop/OEM behavior limitations honestly; push acceptance is not proof of display.

### Phase 6 — Optional native on-device 1B LLM (4–7 days)

Initial candidate: Gemma 3 1B instruction-tuned Q4_K_M GGUF (~806 MB model file); alternative Qwen3 0.6B Q4 (~484 MB) or Gemma 3 270M (~304 MB native Q8 package). File size is not total RAM. Use a compatible runtime/model pairing: llama.cpp for GGUF, or LiteRT-LM for supported .litertlm format (verify specific package availability, size, license, APK compatibility). Android native bridge, not a mandatory WebView/WebGPU dependency. Device specs and thermal performance are not yet verified; owner thinks 1B is feasible.

- First benchmark externally using Google AI Edge Gallery or equivalent native model test; confirm exact phone model/RAM/SoC, storage, load time, tokens/sec, quality, battery, heat and responsiveness. Do not integrate unless useful. Research official docs and verify current model licensing/redistribution requirements.
- Optional explicit Wi-Fi/model download from trusted source; progress, cancel, checksum/hash/size verification, safe partial file, free-space preflight, remove/re-download. Do not bundle model into APK or upload to Render/Supabase.
- Native API through restricted bridge, lazy load only on request, stream tokens, cancel, short context/output budgets (start with 1–2K context and 128–256 generated tokens; tune after device measurements), one inference session at a time, unload on inactivity/memory pressure/background as appropriate. Keep UI thread free; avoid simultaneous OCR/media workloads.
- Scope strictly limited to Reader (selected text explanation, short summary, contextual definitions, basic questions) and Habit Coach (small deterministic stats input -> optional coaching text). No general offline assistant, tool execution, record writes, email, health/finance access, passive background inference, long-book ingestion, or network searches.
- User-visible local/cloud distinction. Do not silently send selected material online or auto-fallback to cloud; online action only via explicit choice/existing permissions. Offline AI failure simply shows deterministic habit insight or unavailable/retry state. Cache useful outputs keyed by input hash/model/version/parameters; invalidate on changes.
- Targets for warm model: first token <=3 seconds, >=8 tokens/second, smooth UI, no crashes/unbounded memory, tolerable battery/temperature, zero inference API/network calls. These are proposed acceptance targets, not measurements. If quality or device performance fails, test smaller model once; defer/abandon if still poor. Offline core must ship independently of AI.

### Phase 7 — Offline & Storage settings (2–3 days)

- Add a small section consistent with existing UI. Show device storage by data type, model download/remove, media management, last successful sync, pending/failed/conflicted changes, retry and sync controls.
- Cache cleanup never clears unsynced records or required personal data. Preserve downloadable media notes and positions on removal. No new health backup; respect protected record policy. Bound research cache and logs; do not log personal text unnecessarily.
- Show storage full/failure and unsupported model state without breaking other modules.
- Gate: values reflect actual device usage and status; deleting rebuildable caches preserves pending edits and canonical synced content.

### Phase 8 — Reader AI extension (5–10 days)

Only after offline foundation is stable and Phase 6 is either accepted or explicitly deferred. Expand existing revision rather than creating duplicate summary systems.
- Contextual selected-passage explanations, definitions, simplification, short summaries, reading-comprehension questions and recall cards; optional teach-back and spaced review.
- Link AI output to source/page/annotation with provenance; never overwrite original source. Clearly distinguish model-generated commentary. Respect the existing reading boundary; don't reveal unread content unless requested.
- Use small local model for short tasks only. Whole-book or complex revision remains existing online AI on request, with incremental generation/caching and no unnecessary API calls. Preserve Intelligent Revision's fingerprinting and last successful note on failure.
- Add no extra Reader themes or changes to existing layout without owner approval. Keep original page mode, OCR corrections, annotations, bookmarks, search, selection and safe-area interactions intact.
- Gate: source-linked output, offline only local paths, no unauthorized cloud fallback, cached answers not regenerated unnecessarily, existing notes and reader functions unaffected.

### Phase 9 — Integrated verification and release (3–5 days)

- Run repository-approved focused tests/typecheck/build and relevant end-to-end suites; test all changed modules. Follow AGENTS.md on when tests may run. Record exact commands/results.
- Use disposable data and fake clocks for critical scheduler, financial and destructive test cases; never use real records for risky tests. Verify migration compatibility, idempotency, RLS and rollback on a disposable environment before requesting production migration approval.
- Physical Android evidence: airplane-mode launch; offline create/edit/delete; app kill/reopen and restart; reconnection; low storage; battery saver; permissions; keyboard; 360/390/412px; downloaded audio play/seek; current APK behavior and actual OS notifications. Browser/laptop cross-device reconciliation.
- Test mocked network and live deployment separately, including Render cold start, timeout, 401 transient refresh failure, no network, partial responses, rate limits, interrupted sync, unknown outcome after server commit. No fake device certification.
- Regression: Today unchanged, reader modes and swipes, existing themes, podcast mini-player/notes, habit streaks, timezones, scheduler, notifications including user stop policy, Ledger amounts & IOUs, health privacy, assistant text/card consistency.
- Deploy only after owner approval, migration order verified and rollback plan documented. Confirm production via read-only/reversible smoke test; record device/commit/migration evidence. If no physical access, mark gates pending and furnish an exact owner test checklist.

## 5. Acceptance checklist (all initially unchecked)

- [ ] Initial authenticated sync, then airplane-mode cold launch.
- [ ] Read and change offline core records; app process kill/reboot retains data and queue.
- [ ] Reconnect and sync all eligible changes exactly once in effect; authoritative readback.
- [ ] Interrupted sync, server asleep, 401 transient, quota and unknown result recover without silent loss.
- [ ] Concurrent laptop/phone updates, deletes, conflicts, clock offset and local midnight.
- [ ] No cross-user leakage; secure offline access and logout behavior.
- [ ] Accurate offline calendar/habit calculations; delayed habit sync preserves policy.
- [ ] Ledger reports/repayments exact and no duplicate/overpayment; pending results distinguishable.
- [ ] Health episode chain intact; no new unauthorized backups or AI reads.
- [ ] Downloaded books open, annotations and progress persist; OCR/re-extraction preserves anchors.
- [ ] Downloaded podcast plays and seeks in airplane mode on physical Android; notes remain source-linked.
- [ ] Offline local reminders on actual Android with permission, snooze, cancel, reboot and no duplicate push.
- [ ] Model optional; download/remove, load/unload, cancellation, no crash, no inference API traffic.
- [ ] Local model meets device benchmarks or is explicitly deferred without blocking offline core.
- [ ] Reader AI source attribution, cached result reuse, no unwanted cloud fallback.
- [ ] Existing Today/interface/themes preserved; no unintended UI regressions.
- [ ] Migrations reviewed, release gates passed, owner approved deployment.
- [ ] Docs and progress ledger updated with evidence and next steps.

## 6. References for re-verification

- Repo: https://github.com/Govardhan-018/MyPro ; AGENTS.md, docs/PHASES.md, docs/BACKEND_PLAN.md, docs/RELIABILITY_REVIEW.md, docs/PODCAST_OFFLINE.md, docs/LEDGER.md, docs/HEALTH_EPISODES.md.
- Android offline-first: https://developer.android.com/topic/architecture/data-layer/offline-first
- Android persistent background work: https://developer.android.com/develop/background-work/background-tasks/persistent
- Android Media3 offline audio: https://developer.android.com/media/media3/exoplayer/downloading-media ; background playback: https://developer.android.com/media/media3/session/background-playback
- LiteRT-LM: https://github.com/google-ai-edge/LiteRT-LM
- llama.cpp Android: https://github.com/ggml-org/llama.cpp/blob/master/docs/android.md
- Model examples (verify hashes, licenses, specific runtime support): https://huggingface.co/ggml-org/gemma-3-1b-it-GGUF/tree/main ; https://huggingface.co/litert-community/gemma-3-270m-it/tree/main
- Real-device model trial: https://github.com/google-ai-edge/gallery
- Estimates are planning ranges, not deadlines: all phases together roughly 28–50 engineering days if undertaken sequentially; hardware and migration gates may extend that. Prioritize reliability over feature count.

## 7. Progress ledger — update on every handoff

| Phase | State | Evidence/next gate |
|---|---|---|
| 1 Audit | SOURCE AUDIT COMPLETE — REVIEW PENDING | [Evidence and gates](docs/OFFLINE_PHASE_1_AUDIT.md); phone and production migration baseline not verified |
| 2 Local data layer | PARTIAL — GATES PENDING | Owner-scoped snapshots plus session stats; real IDB/browser, retention and auth policy gates outstanding |
| 3 Sync engine | PARTIAL — GATES PENDING | Independent durable ops, retained failures, version/receipt paths; full transactional IDB migration and integration tests outstanding |
| 4 Module offline support | PARTIAL — GATES PENDING | One-time Calendar, dated Habit logs, Knowledge mutations, existing Reader/Podcast paths, session snapshots; protected Ledger/Health and remaining edits deferred |
| 5 Local reminders | PARTIAL — GATES PENDING | Native occurrence reconciliation; no draft-local alarm ownership handoff or physical-device proof yet |
| 6 Local LLM | IMPLEMENTATION CANDIDATE — APK/DEVICE GATES PENDING | E2B/E4B download and selection, isolated runtime; see [implementation](docs/OFFLINE_PHASE_6_IMPLEMENTATION.md) |
| 7 Storage settings | NOT STARTED | Safe cache/queue behavior |
| 8 Reader AI | NOT STARTED | Offline foundation ready; Phase 6 decision |
| 9 Release | NOT STARTED | Full acceptance and owner approval |

**Resume point (historical; see latest session below):** Review branch feature/offline-phases-2-5. The browser, database, and supported offline implementation slices now pass the automated checks documented in [implementation and exact evidence](docs/OFFLINE_PHASES_2_5_PROGRESS.md). Physical Android and live deployment gates remain, along with the explicitly bounded unsupported operations. Do not deploy or start Phase 6 without owner approval. No main merge or production SQL.

### Session log template

- Date/time (Asia/Kolkata):
- Phase/module and status:
- Base HEAD / branch / commits:
- Files/functions changed:
- Migration required? Applied where? (verified or pending):
- Tests run, command, result and evidence:
- Physical-device checks and remaining limits:
- Unresolved defects / conflicts / owner decisions:
- Next exact action:
- Merge/deployment approval and status:


### Session — 2027-01-02

- Phase 1 source audit complete; review pending; physical device and production read-only baselines outstanding.
- Base main `ebab0fed93f59d579b8a6c65e1cf4b6b7aa84c94`; branch `audit/offline-maker-phase-1`; docs-only commit containing this update.
- Delivered [OFFLINE_PHASE_1_AUDIT.md](docs/OFFLINE_PHASE_1_AUDIT.md) with module/storage inventory, RLS/migration/alarms trace, risks, baseline limits, implementation and test plan. No application code changed.
- No migration applied or requested. No tests/build/typecheck run under AGENTS read-only audit; historical evidence labeled. Direct clone failed TLS; pinned GitHub connector source read successful. Actual phone and production DB inaccessible.
- Key blockers: native cold launch verification, outbox coalescing/drop/storage failures, ownership isolation, local session policy, Health protected storage. No new health backup.
- Next: obtain owner review of audit and permission for Phase 2; implement account-scoped transactional cache and safe legacy queue migration; no broad writes until Phase 3. Main merge/deployment not authorized.

### Session — 2027-01-02 — Phase 2 first slice

- Owner approved implementation and tests for Phases 2–5, explicitly sequential gates. Phase 2 started; not certified; Phase 3–5 not started.
- Branch `feature/offline-phases-2-5`, parent Phase 1 audit `29baee09f9fd472fd41356ca9d1fd9c6e26295f4` on main base `ebab0fe`.
- Add owner-scoped IndexedDB confirmed snapshots, cache-first Calendar/Today/Habits/Schedules/profile, signed-out cache lock, stale indicators, SW public-cache boundary. No new offline writes or health cache, no legacy deletion/migration, no backend SQL.
- Focused 73/73; shared 124/124; full frontend 427 passed/1 failed and one suite not loadable (nspell); typecheck missing nspell; baseline notification test confirmed pre-existing failure. Real Chromium missing executable, actual restart gate blocked. See [progress](docs/OFFLINE_PHASE_2_PROGRESS.md) for exact commands/limitations.
- Next: restore dependencies/browser, complete real app/IDB verification and remaining Phase 2 owner/cache migration gates before Phase 3. Main unchanged; no deployment approval or production SQL.


### Session — 2027-01-02 — Phases 2–5 implementation slices

- Parent feature commit 43ba263b6c7c4c92e3115084953e706e71a4d4e1. Owner explicitly requested continuation; developed reviewable slices of Phases 2–5 without certifying unavailable device/production tests.
- Independent operation persistence and receipt/readback, explicit dated habit completion, idempotent/version-checked one-time calendar actions, revision-checked Knowledge edits/deletes, session snapshots, Android native-owned alarm plan and registration reconciliation. Existing design and health privacy retained.
- Additive 0049 receipt migration required for offline calendar sync; not executed in a database or production.
- Focused frontend 89/89, shared 125/125, Render full 190 pass/1 skip and last RPC-focused 4/4. Full frontend still blocked by baseline worker badge mismatch plus missing nspell. Render/Android typecheck pass; frontend missing nspell. See [progress report](docs/OFFLINE_PHASES_2_5_PROGRESS.md).
- Remaining: transactional IndexedDB write migration and full conflict/dependency/retry/retention validation, unfinished offline modules, native draft-local ownership handoff and actual device/cloud/DB gates. No new health backup, main merge or deployment. Next test disposable migration and Android network/restart/notification lifecycle before Phase 6.

### Session — 2027-01-02 — transactional queue and Ledger follow-up
- Implemented transactional owner-scoped IDB queue migration with synchronous crash-safe journal compatibility, exact receipts, owner-fenced hydration and visible storage failures.
- Added opt-in encrypted Ledger confirmed snapshot and offline quick-entry/repayment drafts, owner-bound sync and exact readback. No provisional totals, no health backup/cache, no changes to existing server-owned alarm ownership.
- Full frontend tests: 444 passed, one suite could not load (missing OCR dictionary). Build/typecheck blocked by missing OCR dependencies. No actual browser, Android or disposable Postgres verification. See the follow-up in [progress report](docs/OFFLINE_PHASES_2_5_PROGRESS.md). Remaining gates are not waived; do not merge/deploy or claim completion.


### Session — 2027-01-02 — implementation and real-engine verification
- Parent feature commit 834383ce5415d349c0601f5a6d4f1f1252d7b5a7. Restored actual OCR dependencies; no lockfile changes or new paid dependencies.
- Phase 2: real Chromium IndexedDB restart, owner isolation, offline fetch, transaction abort; production-build airplane-mode cold-start verified at mobile width.
- Phase 3: real two-tab queue persistence, interrupted migration, lost-response replay; fixed a SQL parse defect in 0049, added revision and receipt-protected schedules in 0050. Both migrations applied in a disposable PGlite PostgreSQL engine, not production.
- Phase 4: offline habit metadata; safe non-email schedule create/edit/pause/delete; incremental reader annotation/bookmark persistence and pending overlays; existing offline podcast tested with a 115 MB synthetic clip; private, optional passphrase-encrypted Health cache and episode/continuation drafts, no AI access, no new Health backup. Ledger remains opt-in encrypted.
- Phase 5: explicit one-time local calendar draft alarms only on supported updated Android bridge; native cancellation/readback before cloud ownership transfer. Near-due/elapsed ambiguity fails closed. Existing confirmed server alarm ownership unchanged.
- Automated results and exact limits: see progress report. Real APK/phone, production reconciliation, complete cross-device legacy note conflicts, and broader unsafe unsupported edits remain outside verified scope. No phase 6, production SQL, or merge to main.

### 2027-01-02: offline reliability repair
See [Offline reliability repair](docs/OFFLINE_RELIABILITY_FIX.md). It supersedes the earlier opt-in passphrase cache and read-only assumptions for normal Health, Ledger and Scheduler forms. Migration 0051 is required before deploying the new client and API; real Android verification remains a release gate.

### Session — 2027-01-02 — Phase 1–5 re-audit / Phase 6 preflight
- Current main inspected at b7d9c39f58167d870ac600d4d75cedce9845ff8e. Isolated local branch fix/offline-phase6-audit.
- See [re-audit and test evidence](docs/OFFLINE_REAUDIT_2027_01_02.md). Corrected involuntary session-expiry deletion, protected local append blocked by network, stale cross-tab pending edit dependency, non-atomic conflict discard and cross-tab private snapshot freshness. Explicit logout retains pending encrypted operations for the original owner; clean private caches may be purged only after durable queue verification.
- Baseline frontend 466/466, shared 125/125, Render 194 pass/1 skip. New auth regression failed before repair then passed. Post-repair frontend 474/474 (64 suites), final frontend typecheck and production build passed. No production SQL or migration required for these client repairs; prior 0049–0051 still require deployment-state verification. See report for final rerun and environment limitations.
- Phases 1–5 are **not release-certified**. Chromium executable and PGlite package not present on this executor; physical APK and hosted verification outstanding, legacy Reader/Podcast conflict and broader offline gates not waived.
- Phase 6 **started, benchmark gated**: [preflight plan](docs/OFFLINE_PHASE_6_PREFLIGHT.md). Owner reports OnePlus 12R with around 16 GB RAM and no model trial yet. Actual native runtime integration remains pending successful phone benchmark. No model downloaded, bundled or cloud data sent.
- Next: complete actual browser/SQL/Android checks; owner tests Gemma 3 1B in Google AI Edge Gallery and supplies performance; only then select compatible native runtime and implement Phase 6. No commit, merge or deployment authorized in this turn.

### Session — 2027-01-02 — Phase 6 implementation candidate
- Owner confirmed OnePlus 12R ~16 GB RAM successfully ran Gemma-4-E2B-it in Gallery and explicitly authorized implementing Phase 6 with model downloading/selection. Performance not measured.
- Implemented pinned E2B/E4B local model catalog, private verified downloads, selection/removal, isolated native LiteRT-LM service, bounded text-only reader/habit functions, cancellation, owner fencing and ephemeral cache. See [implementation and remaining gates](docs/OFFLINE_PHASE_6_IMPLEMENTATION.md).
- Focused tests 16/16; full frontend 479/479, final frontend typecheck pass, Expo introspection and plugin fixture pass. Android build and physical runtime/download/thermal/airplane-mode checks pending. Phase 6 is not release-certified; previously reported Phase 1–5 gates are unchanged. No deployment or production SQL authorized.

### Session — 2027-01-02 — Offline Revise extension
- Owner extended Phase 6 to offline generation and subsequent cloud sync. See [offline revision implementation](docs/OFFLINE_REVISION_IMPLEMENTATION.md).
- Local Reader/Habit AI plus on-device revision generation, incremental section reuse, local-only source input, bounded word allowance, durable outbox, immutable cloud history and exact receipt readback. Additive migration 0052 required; native shell 1.5 required. Existing cloud revision and other pending records are not overwritten.
- Actual APK, physical inference and migration/hosted cross-device acceptance remain release gates. No production change or merge authorized.

### Phase 6 quality follow-up
System-role task-specific prompts, grounded source labels and bounded context for reader/habit/revision/synthesis, format 2 invalidation without losing old notes, structural rejection of incomplete drafts. Focused regression suite 21/21 passed; physical model quality and full sync gates remain pending. See docs/OFFLINE_REVISION_IMPLEMENTATION.md.
