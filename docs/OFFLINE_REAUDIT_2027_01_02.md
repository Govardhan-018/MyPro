# Offline_maker phases 1–5 re-audit and Phase 6 handoff
2027-01-02 IST. Baseline current main b7d9c39f58167d870ac600d4d75cedce9845ff8e. Working branch fix/offline-phase6-audit. No production data, migrations, deployment, or main merge. This is an implementation review, not a release certification.

## Phase audit
| Phase | Evidence from current repository | Verdict |
|---|---|---|
| 1 | Audited roadmap, architecture, source, existing progress and reliability reports, current main and historical tests | Source audit checked; physical device and production migration ledger still unverified |
| 2 | Owner-scoped IDB snapshots; encrypted Health/Ledger/schedule snapshots; app shell precache; auth owner fencing; baseline test and build | Partial; fixed auth data-loss and protected cross-tab snapshot fences. Real browser restart and protected cleanup rerun required |
| 3 | Per-operation durable IDB queue, journal import, owner-bound tokens, exact server receipts/expected versions for newer domains, queue ordering | Partial; fixed local save waiting on transport, stale dependency rebase and atomic discard. Legacy reader/podcast mutable writes lack full revision/receipt coverage. Real multi-tab/DB concurrency and device verification pending |
| 4 | Calendar/Habits/Reader/Podcasts/Knowledge and standard Health/Ledger/Schedules forms wired to offline stores; existing tests | Partial. Legacy and unsupported operations in plan remain, real media/OCR/financial and health lifecycle reruns required |
| 5 | Native occurrence planning, draft alarm cancellation before server register, existing unit tests | Partial; physical locked screen, reboot, snooze, permission/timezone, device registration and no duplicate push not reproduced. Distributed handoff can have a delivery gap |
| 6 | [Device preflight](OFFLINE_PHASE_6_PREFLIGHT.md) prepared; OnePlus 12R 16 GB RAM reported by owner | Started benchmark stage only; no native runtime/model integrated before actual measurements |

## Defects found and repairs
1. **Data loss on session expiry/account switch:** useSession.apply called clearProtected and clearProtectedQueue on any owner transition, including involuntary 401. New regression failed on main (clearProtected called for Alice), then passed after removing the destructive automatic cleanup. Explicit sign-out locks access and preserves pending ciphertext/key. Only a clean queue under both writer and transport locks permits cache/key purge; absent storage/locks means no deletion. No new cloud copies.
2. **Local save blocked by network:** outbox.pushDomain waited for the transport Web Lock, which is held around network sends/readbacks. Protected writers now append in their independent IDB transaction, retaining the owner-specific domain write lock and never waiting for network. Drain obtains a fresh durable queue before each send; receipt only settles the exact ID. Regression uses a deliberately never-resolving transport lock.
3. **Causal stale edit:** enqueueDomain used the prior operation receipt even when another tab's unsynced projection was not the user's edit base. Compare the complete before/projection fields (normalized key order), including explicit health restore; reject stale edits and ask user to reopen. Ledger and Scheduler now provide the before snapshot. Tests cover stale, sequential, restore and blocked cases. This handles queued concurrent edits; stale open forms without an accurate base and legacy endpoints still need broader coverage.
4. **Discard crash window:** resolveBlocked used a separate transaction for each child after removing a parent. discardBlockedDomainChain now removes the blocked root and same-entity dependents together; failure abort retains all. Writer and transport locks coordinate review. Test simulates quota abort before successful commit.
5. **Stale private snapshot across tabs:** prior refresh tokens existed only in each tab. Shared content-free localStorage freshness tickets fence stale refreshes and transaction writes; crypto checks owner generation across async work. A double tests distinct tab ticket invalidation, not real browser.
6. **Visibility:** status indicator shows review when sync has an error even without a blocked record; explicit logout confirmation no longer promises deletion of pending data. No theme/layout redesign.

## Verification in this session
Baseline before repairs:
- frontend: ./node_modules/.bin/vitest run --maxWorkers=4 — 466 passed (60 suites).
- shared: ./node_modules/.bin/vitest run --maxWorkers=2 — 125 passed (9 suites).
- backend-render: ./node_modules/.bin/vitest run --maxWorkers=2 — 194 passed, one skipped (22 suites).
- New auth expiry regression against original implementation: failed (automatic key purge was called), then passed after repair.
- Focused regression (authentication, causal chains, atomic discard, stalled transport): 10 passed across 4 files. Includes IDB transaction double, not real engine.
- Post-repair frontend full suite: 474 passed across 64 files (before final small status/error-handling polish; rerun below).
- Frontend, Render and agent TypeScript: no diagnostics on initial post-repair checks. Android TypeScript blocked by mismatched ReactNode types (React 18/19) in reused installed dependency tree, on unchanged TabBar/ui/ReaderScreen/theme files. No Android code was modified.
- First production Vite build passed (fixture API URL; not deployment). Existing Vite configuration/dependency warnings remain.
- Browser attempt: CHROMIUM_PATH=/usr/bin/chromium python frontend/tests/offline_domains_check.py failed to launch because /usr/lib/chromium/chromium is absent. Real browser restart, private queue retention, and cross-tab storage tests must be rerun with a real executable.
- Disposable SQL attempt: node supabase/tests/offline_domains.mjs failed before SQL execution because @electric-sql/pglite is not installed. The previous handoff reports 0049–0051 tests but they are **historical evidence** only. Neither hosted Supabase nor migration ledger was accessed.
- No physical Android, production notification, or live two-device tests. Do not claim zero possible data loss.

## Remaining critical gates
- Fresh Chromium and PGlite environments: repeat all existing offline snapshot, persistence, app, domains, podcast and disposable SQL checks, and extend cross-tab/expiry timing tests for the changes above.
- Existing mutable legacy Annotation / Bookmark / Library sync paths still lack uniform CAS and immutable receipts; conflict/version and server-clock/write-race behavior requires follow-up before claiming complete multi-device safety. Cached snapshots do not replace an incremental revision cursor; native WorkManager and storage eviction gates remain.
- Verify 0049–0051 deployed migration state with owner approval. No new migration in this patch.
- Owner's Android physically: airplane mode cold start after initial sync, append/edit/delete/restart/reconnect, account expiry/relogin, local push and lock screen/reboot, media seek, concurrent browser/phone edit. Confirm one authoritative server effect per operation and exact ledger totals with disposable test records.
- Phase 6: owner reported OnePlus 12R, around 16 GB RAM; no Gallery benchmark yet. Obtain exact model/runtime and warm/cold/quality/heat measurements. Do not integrate weights into APK before the gate; offline core must remain independently stable.

### Final rerun
- Frontend full run after status/logout polish: 474/474, 64 files. Final assertion-only type correction in domainOffline.test.ts: targeted 4/4, then final frontend tsc exit 0. Final Vite production build passed in 19.33 seconds. Existing warning about Vite config/native loader and dependency eval not modified.
- Git diff --check passed. Build output removed per repo instructions. No dependency, lockfile, backend, Android source, production config, or schema changes in this branch.
- Android typecheck diagnostic follow-up: traceResolution proved Expo was picking React 19 declarations from the reused pnpm virtual-store fallback while React Native picked React 18. Temporarily pointed only that untracked fallback symlink to React 18; Android tsc exited 0. Restored original symlink immediately. This is a dependency-normalized typecheck, not a verified clean Android install or APK build.
