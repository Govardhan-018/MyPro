# 2 January 2027 — offline AI, reliability and storage review

**Status: implementation branch; not a release or device certification.** Base
revision `9b2aec3748c030e8a7434965646562763279e3d9`. No production data, origin,
credentials, migrations or main-branch deployment were changed.

## Architecture traced before editing

The Expo Android shell (`android/src/ShellApp.tsx`) loads the existing frontend
origin in react-native-webview. The React/Vite frontend uses shared auth/API
clients, browser IndexedDB, its PDF vault, a service worker for the app shell,
and an outbox. Native messages connect the web UI to the React Native Java
package and isolated LiteRT-LM service (Expo config plugin, model catalog).
Account handoff associates allowed requests with the signed-in owner.
Render serves authenticated CRUD; Supabase supplies Auth, Postgres/RLS and
extracted-text storage; the independently discoverable laptop agent owns the
cloud model credentials and `/assistant/*`. Native reminder scheduling and
local notifications use the phone OS. PDF binaries and model weights are not
uploaded by this work.

## Root causes (line numbers in the base revision)

| Evidence | Code trace and conclusion |
|---|---|
| Model disappears/17% with wrong state | `android/src/ShellApp.tsx:142,171–172,199,414–417`: owner starts null, is cleared on every top-level load, and the gate rejects before the web handoff. `LocalAiService.java:55,73,94`: model storage already was persistent and selection already used SharedPreferences. `:60,127,154` deletes partials on startup, retries and failures; `:152` deletes a renamed file on preference-write failure. The screenshots do not establish actual final-file deletion. These are independently plausible failure paths, confirmed by source, not a reproduction on the user's device. |
| Reader/Habit AI offline | `MyProDarkReader.tsx:1228` directly calls the agent; the native action is separate. `HabitDetail.tsx:88–90,171–209` separates coach and native coach. |
| Cold start | `main.tsx:33` delayed SW registration; `public/sw.js:86–106` network-first navigation with no deadline. The old web code already has an offline SW; it was not proven broken inside this physical WebView. |
| False storage values and copy | `StorageSyncView.tsx:75,188,211,217,248,328,437` fabricated size defaults, fictitious 50 MB limit/minimum bars, cloud-upload claims despite no file-upload route. Screenshot shows narrow pill and long filename overflow. |
| Partial quote | `MyProDarkReader.tsx:667–689,1201–1228` takes RAF-batched native range offsets; a partial glyph selection can be truncated. Regression fixture reproduced the missing word edge, not the user's exact device selection. |
| Incomplete domain CRUD | `useHabits.ts:239,269` and `useLibrary.ts:223,234` still call server for create/delete. A new durable receipt protocol for those operations is needed before claiming they are offline-first. |

## Changes made

- Native persistent model files, revision-specific resumable parts, strict Range
  validation, HTTPS redirect allowlist, fsync, byte-count + SHA-256 verification,
  atomic same-directory rename, selected model retained; retry verification
  without deleting an existing file. Explicit confirmed removal only.
- Native available/total bytes, all model files including parts, 1 GiB safety
  reserve checked before and during writes. No automatic user-file eviction.
  Paused download reopens from saved offset on the AI page; if the server ignores
  Range, restart safely. Historical old-style partials are left untouched.
- Cached shell auth handoff and owner/generation guards; same-origin reload is
  not sign-out. Definitive online session revocation still locks access; models
  themselves are nonsensitive device-wide public weight files.
- Auto / On-device / Cloud routing shared by Reader and Habit coach. Explicit
  device mode never calls the cloud inference endpoint. Native token chunks,
  stop, GPU then CPU, actual backend logging, model/RAM/thermal errors. Native
  engine on dedicated worker. Cloud endpoint still returns one final response;
  cloud Stop suppresses late display but does not abort its server computation.
- Reader half/full sheet with drag and tap, six actions, history, follow-ups,
  copy, retry, anchored note, chapter-end recall toggle. Preserve exact
  annotation offsets and expand only the selection offered to AI.
- Grouped Settings, separate model page with state/progress/test/remove, compact
  storage rows sorted by title/size, actual per-file Blob sizes, local PDF export
  and explicit removal retaining the library record. No cloud PDF upload.
- Storage accounting distinguishes native physical capacity/free space from
  browser-estimated quota and web app usage. Estimates are labelled; includes
  unrelated device/reserved space and retained model partials. Browser storage
  persistence request is optional and subject to platform policy.
- Existing origin and IndexedDB schema retained. New PDFs tagged with owner;
  legacy UUID-keyed PDFs are accessible by account library item ID. Legacy
  unowned title-only blobs are preserved but not exposed to an arbitrary
  signed-in account; explicit ownership recovery/reattach may be needed.
- Faster SW registration/network timeout and guarded library cache writes.
  Existing domain outbox, encrypted snapshots, and reminder paths retained.

## Conflict and data handling

| Table/domain | Existing contract and current limit |
|---|---|
| Health episodes / updates | Client UUIDs, exact operation receipt, revision check; reject stale edits and cross-user access; do not overwrite conflicting data. |
| Ledger entries / IOUs / repayments | Client operation ID and receipt + expected version; linked repayment constraints and stale rejection; explicit undo, no duplicates on retry. |
| Scheduler | Client operation receipts + expected version. Past-due AI/email needs review instead of an unexpected send. |
| Calendar | Pending client identity + expected updated_at; review stale conflicts. |
| Habits | Today-only log intent; stale dates reviewed/refused; metadata CAS for supported fields. Full create/delete and schedule/cadence edits remain incomplete offline. |
| Library | Reading position timestamp precedence; queue and local snapshots for metadata, reader notes and highlights. Full offline create/delete and uniform content conflict/receipt contract remain incomplete. |

Migration 0002 has the expiring assistant health-consent gate; migration 0036
revokes AI health access outright. The current owner's ordinary CRUD still
uses ownership RLS. No new time-limited gate for all owner/offline health writes
was implemented; the product semantics and a tested migration would be needed
before altering this. Do not interpret offline caching as permission for AI
to receive health data.

## Official implementation references

- Android user-initiated data transfer jobs:
  https://developer.android.com/develop/background-work/background-tasks/uidt
- Android 15 dataSync foreground-service limits:
  https://developer.android.com/develop/background-work/services/fgs/timeout
- LiteRT-LM pinned v0.16.0 (GPU/CPU constructors and engine lifecycle):
  https://github.com/google-ai-edge/LiteRT-LM/tree/v0.16.0
- React Native WebView reference (Android early-injection reliability):
  https://github.com/react-native-webview/react-native-webview/blob/master/docs/Reference.md
- StorageManager estimate and persist:
  https://developer.mozilla.org/en-US/docs/Web/API/StorageManager

A UIDT job is appropriate to investigate for long user-initiated Android
14+ downloads, rather than relying on a 6-hour Android 15 dataSync foreground
service allowance. This pass is still a bound service with persistent recovery;
it does not implement UIDT/background reboot rescheduling.

## Verification

- Before modifications: 19 targeted baseline tests; selection regression
  demonstrated missing edge completion.
- After changes: frontend TypeScript and production Vite build passed; Vitest
  502 tests / 69 files passed; Expo Android config plugin test passed.
- Production app in real headless Chromium: online install followed by
  process restart with networking disabled, cached signed-in habits rendered.
- Production app at offline domain fixture: Health/Ledger/Scheduler add/edit,
  delete/settlement/cancel, restart persistence, encrypted/nonextractable key,
  10 routes offline, exact receipt lost-response retry, missed-email review,
  logout key cleanup. Twelve checks passed.
- Disposable PGlite database: ten tests, including actual existing SQL receipt
  RPCs and stale/cross-owner/replay rejection. Not hosted Supabase.
- Android typecheck blocked by pre-existing React 18/19 type incompatibilities;
  Android SDK, ADB, physical phone and native LiteRT runtime unavailable here.
  Do not claim the device acceptance checklist passed.
- Real phone acceptance remains: cold start in WebView; actual 2.59 GB model
  download/resume, checksum, select, kill/reboot, GPU fallback, streamed
  inference/stop and low-RAM handling; reminders in airplane mode; production
  sync exactly once; actual second-account separation; native PDF export,
  large-font/touch target and bottom insets. Before screenshots are supplied by
  the user; generated after screenshots are browser fixtures, not device proof.

- Browser UI fixture `frontend/tests/offline_ai_mobile_check.py`: passed
  after a production build: 360 px settings/model/storage screens, two unequal
  real IndexedDB PDF blob sizes, 125% root font, offline cached reader selection,
  correct on-device routing, simulated native streamed chunks, persisted history,
  half/full-height sheet with scroll. The native transport and inference were
  mocked, not LiteRT execution.
- Final re-run: 502/502 frontend tests, 69/69 files, frontend TypeScript,
  Vite build, mobile fixture, Android config plugin test and `git diff --check`
  passed. Backend typechecks were attempted but their local TypeScript
  binaries were not installed (exit 127); neither backend was edited.
