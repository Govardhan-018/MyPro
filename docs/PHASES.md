# MyPro — every phase, in one place

**This is the single source of truth for what is built and what is next.**
It replaces `ROADMAP.md` and `SUPER_APP_PHASES.md`, both removed.

Start a new chat with: *"Read `docs/PHASES.md`, then do Phase N."* Everything
needed to pick up cold is in §1–§3.

| Also read | For |
|---|---|
| `AGENTS.md` | How to work in this repo — commands, conventions, rules |
| `docs/BACKEND_PLAN.md` | The architecture contract: schema, RLS, endpoints |
| `docs/ZERO_COST_PLAN.md` | Hosting: why the clock lives on the devices |
| `docs/COMPANION_VISION.md` | What Phase 16 is reaching for |
| `docs/HANDOFF.md` | What the last session changed (volatile; this doc is not) |

---

**Database reliability follow-up (0036–0038):** code and disposable database verification complete; production migration and aggregate data review pending. See [DATABASE_AUDIT.md](DATABASE_AUDIT.md). No new automatic cleanup, production deletion or deployment before approval.

## 1. The three corners

Everything in this project belongs to exactly one of three deployables. When a
phase below names a corner, this is what it means.

| Corner | Folder | What it is | Runs on | May it sleep? |
|---|---|---|---|---|
| **WEB/APP** | `frontend/`, `android/` | What you look at and touch. React 19 + Vite on the web; Expo on Android. Both import `shared/`. | Vercel · your phone | The phone's OS is the **clock** — it fires scheduled notifications even when everything else is off |
| **RENDER** | `backend-render/` | The always-reachable API: CRUD, auth brokering, signed URLs. NestJS. | Render free tier | **Yes.** Request-driven; it wakes on the first call |
| **LOCAL** | `backend-local/` | The agent: chat, the agent core, 28 skills, the LLM. Holds the only model key. | Your laptop, via a Cloudflare quick tunnel | Yes — it drains whatever fell due when it wakes |

Plus **`supabase/`** — Postgres, Auth, Storage, Realtime. Not a corner; it is
the shared truth all three read and write.

And **`shared/`** (`@mypro/shared`) — types, API client, auth, agent
discovery, PDF text core, Realtime. Imported by web and Android so there is
never a second implementation.

### How they talk

- Web/app calls **RENDER** for everything except `/assistant/*`, which goes
  straight to **LOCAL**.
- **LOCAL**'s address changes on every start. `start-agent.bat` opens a quick
  tunnel and publishes the URL into `node_status`; Render and the web app both
  read it from there. **Never hardcode it.**
- Auth is brokered by Render. Clients hold **no** Supabase credentials — the
  one exception is the publishable key served at runtime by `GET /me/realtime`
  purely to open the notifications socket.

---

## 2. Ground rules

1. **Zero recurring cost.** Every decision must stay inside free tiers
   permanently. This is why the clock lives on the phone and the laptop
   rather than on an always-on server.
2. **Commit only when asked.** The user deploys by pushing to `main` (Vercel
   and the Android APK build auto-deploy).
3. **Secrets live in each deployable's `.env`.** `.env.example` holds
   placeholders only and is committed.
4. **Migrations are not applied by committing them.** Someone must run the SQL
   in the Supabase dashboard. Say so whenever you add one.
5. **Typecheck before claiming done:** `npx tsc --noEmit` in `frontend/`,
   `android/`, `backend-render/`, `backend-local/`. Build: `pnpm --dir
   frontend build`, then delete `frontend/dist`.
6. **A sandbox cannot test signed-in views.** Verify what you can
   (typecheck, build, pure logic in Node, components in isolation) and say
   plainly what you could not.

---

## 3. Status at a glance

| Phase | Goal | Corners | Status |
|---|---|---|---|
| 31 | Intelligent revisions for books and podcasts | web + local + Supabase | built (needs migration 0031; live AI verification pending) |
| 0 | Lock in what exists | all | ✅ done |
| 1 | Shared core | web/app | ✅ done |
| 2 | Real auth | web/app · render | ✅ done |
| 3 | Wire the web to the API | web/app | ✅ done |
| 4 | Assistant UI | web/app · local | ✅ done |
| 5 | Schedules UI | web/app | ✅ done — three modes (Remind me · AI message · Email), 2026-11 |
| 6 | Notifications that reach you | all | ✅ done (6.3 dropped) |
| 7 | Gmail | render · local | ✅ code done — needs a Google OAuth app |
| 8 | Android app | web/app | ✅ done (8.4 push deferred: no Firebase for now — closed-app AI/email alerts show on next open) |
| 9 | Companion intelligence | local | ⬜ superseded by 16 |
| 10 | PDF pipeline | web/app · render | ✅ done (OCR on the web) |
| 11 | The clock | web/app · local | ✅ done |
| 12 | Ground under the agent | local | ✅ 12.1–12.4 done (12.2 live-model scoring still manual) |
| 13 | The phone as main surface | web/app | 🟡 shell cutover built; 13.2 offline reading built (library + books + reading sync); 13.11 mobile UI overhaul built; device-proof + delete (ANDROID_UPGRADE §3) left |
| 14 | Everything you read, searchable | all | 🟡 14.1 search inside books + 14.4 stats (web reading card; week/month/overall progress, listening sessions recorded) built; 14.2 transcripts, 14.3 agent tools left |
| 15 | One operational picture | render · local | 🟡 15.1 done with Phase 7 |
| 16 | A companion that initiates | local | ✅ built (16.1–16.4); live behaviour unproven |
| 17 | The seam | all | ⬜ |
| 18 | Make it last | all | ⬜ |
| 22 | News waterfall, media, interest profile, proactive agent | local · web | ✅ built + live-tested (needs migration 0026; API-Sports account suspended at time of test) |
| 28 | Habits: binary today-only tracking, cadence-aware streaks, coach line, isolated nudges | all | ✅ built (needs migrations 0027–0029; signed-in views verified against a mocked API only) |
| 29 | Health wizard + severity cards (10-day edit lock, no uploads), calendar month swipe, Habits in the bottom bar, tab swiping | web · render | ✅ built (needs migration 0030; verified on a mocked API) |
| 30 | Notifications that look like MyPro (glyph, header label, action buttons) | web/app | 🟡 30.1–30.2 built (need a new APK); 30.3–30.4 open |
| 23 | Context-aware proactivity (briefings, feedback loop, profile UI) | local · web | ⬜ next |
| 24 | Recall: semantic memory over everything | all | ⬜ |
| 25 | Voice and vision | web/app · local | ⬜ |
| 26 | Hands: two-way connectors, under approval | render · local | ⬜ |
| 27 | Prove it: evals, quality and cost readouts | local | ⬜ |
---

## 4. The phases

### ✅ Phase 0 — Lock in what exists
**Goal:** nothing valuable lives only on one disk, and the three corners can
reach each other in production.
Committed; frontend on Vercel; the Vercel origin in `CORS_ORIGINS`; the tunnel
URL confirmed landing in `node_status.base_url`. Render stays on the free tier
— Phase 11 is the answer to what that costs.

### ✅ Phase 1 — Shared core · *the Android-critical one*
**Goal:** one implementation of types, API client, auth and agent discovery,
imported by both clients, with the platform injected rather than assumed.
`shared/` exists as a pnpm workspace package; web and Android both import it.

### ✅ Phase 2 — Real auth
**Goal:** no app shell without a real session, restored on load, with a
heartbeat the inactivity nudge can use.
Email/password, brokered by Render (`POST /auth/signup|login|refresh`). Route
guard and `/me/activity` heartbeat in place.
**Not done:** social sign-in. It does not exist in the thin-client model yet.

### ✅ Phase 3 — Wire the web to the API
**Goal:** nothing the user creates is lost on refresh.
Library, reader annotations (highlights, notes, bookmarks, sessions),
Knowledge, Calendar, Health, with loading and error states throughout. The
separate Tasks page was removed deliberately — Calendar covers it.

**Calendar event lifecycle (Nov 2026).** An event can now be marked **Done**
(`completed_at`, `0020`), not only edited or deleted. The time-rules are
enforced in backend-render (`calendar.module.ts`), not just the UI: **editable
only before it starts**, **markable done only after it starts for a 12-hour
window** (a day for all-day), delete always allowed. Completed events are struck
through across the views. See BACKEND_PLAN §4.4.

**Session durability (Nov 2026).** `shared/src/auth.ts` no longer signs you out
on a transient refresh failure (only a real 401), and the native WebView shell
client runs in a non-refreshing `follower` mode so it cannot rotate the shared
Supabase refresh token out from under the web app — the cause of the frequent
mobile logout.

### ✅ Phase 4 — Assistant UI · *the heart of the product*
**Goal:** a conversation that shows its work and refuses to pretend when the
laptop is asleep.
Continuous chat, receipt cards from `skill_invocations`, an online/offline
indicator from `/nodes/status`, persona editor, pending-approvals queue.

### ✅ Phase 5 — Schedules UI
**Goal:** see, build, pause and delete the standing instructions the agent can
already create, and read what each run did.
Exactly three modes, mobile-first (`SchedulesView.tsx`, mapping in
`buildScheduleInput` / `formFromRow`, tested): **Remind me** (notification),
**AI message** (the agent does the task and replies in chat, then notifies),
**Email** (AI writes it, sends from Gmail; only offered when a mailbox can
send). Once / daily / weekly; edit, cancel/pause, delete, per-row status from
the latest run, run history with results. Execution and retry rules:
`docs/BACKEND_PLAN.md` § scheduled actions. Migration **0022** adds run
`attempt`/`result`, `retrying`, and `device_tokens.armed_at`.
*Note:* PATCH validates a **whole** schedule, so `rowToInput()` rebuilds the
row before a one-field edit.

**Schedules and chat UI polish (Dec 24):** Phase 1 — schedule summary,
type-specific cards, upcoming countdowns, compact expandable completed and
other inactive cards, refresh and skeleton feedback. Existing schedule
operations are unchanged. Phase 2 — chat: compact header and composer effort
selector, history skeletons, date dividers, scheduled task cards, copy/jump
controls and five-line input. UI-only loading locks and request deadlines,
explicit retry, deferred background refresh during a send; no backend or
model/context changes. Both phases implemented, Android visual verification
still needed.

### ✅ Phase 6 — Notifications that actually reach you
**Goal:** when the companion has something to say, it arrives — whether or not
the app is open.
- ✅ **6.1** Supabase Realtime on `notifications` → in-app toasts, the sidebar
  bell, unread counts. Lives in `shared/src/realtime.ts` so Android reuses it.
- ✅ **6.2** Web Push (VAPID). `frontend/public/sw.js` handles `push` and
  `notificationclick` only — deliberately not a caching worker. The **public**
  key is served by `GET /me/push` so nothing is bundled; the **private** key
  lives only in `backend-local/.env`, because the laptop is the half that
  sends. `POST /devices/unregister { token }` lets a browser that has just
  unsubscribed withdraw a row whose id it never knew.
- ❌ **6.3** Telegram — **dropped**. The in-app chat is the channel.
- ✅ **6.4** Fan-out from `device_tokens` →
  `backend-local/src/notifications/push.service.ts`. Honours
  `notification_channels`, and deletes dead subscriptions when a push service
  answers 410/404 or Expo says `DeviceNotRegistered`. Android goes through
  **Expo's** gateway, which needs no server key; a raw FCM token is refused,
  since FCM v1 wants a service-account JWT this project chose not to carry.

**Done when:** a notification written while the app is closed still reaches
you. *(Code complete; never yet delivered to a real closed browser.)*

### ✅ Phase 7 — Gmail *(code complete; needs a Google OAuth app)*
**Goal:** the assistant can read what people actually asked you for, and reply
with your approval.

Render owns all of it, because it is the only half holding
`TOKEN_ENCRYPTION_KEY` — the laptop asks it to send rather than keeping a
second copy of the most dangerous credential in the system.

- ⬜ **7.1** Google Cloud OAuth app + consent screen — **yours to do.** You
  still register the app once in Google Cloud (Google issues the client
  id/secret). **Where the credentials live is now your choice (Nov 2026):**
  either set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`GOOGLE_REDIRECT_URI`
  (`…/api/v1/gmail/callback`) + `APP_URL` on render, **or** paste them into
  **Settings → Mail**, where the client secret is stored **encrypted**
  (AES-256-GCM, `google_oauth_config`, `0021`) and **write-only** —
  `GoogleCredsService` resolves the in-app copy first, the env as fallback. With
  neither set, the Mail panel shows the credentials form instead of a dead
  button. `RENDER_API_URL` on the laptop is still needed for `send_email`.
- ✅ **7.2** Connect flow in Settings → Mail, multiple accounts (the row is
  `unique (user_id, email)`, so a second mailbox is just another row). The
  callback carries an **HMAC-signed, 10-minute `state`**: it arrives from
  Google with no session, so that signature is the whole CSRF defence.
  **Per-account access level (Nov 2026):** connect takes `mode` (`read` |
  `send`); a read-only mailbox requests only `gmail.readonly`, and the send path
  is **gated** on the stored scope (`scopesGrantSend`) so it refuses clearly
  rather than failing at Google. The Settings chooser and a per-mailbox access
  tag show which is which.
- ✅ **7.3** Tokens encrypted with AES-256-GCM
  (`common/crypto.service.ts`). Stored as Postgres **bytea hex literals**;
  writing base64 there stores the characters of the encoding and decrypts to
  nothing.
- ✅ **7.4** Sync: backfill, then incremental via `historyId`. A 404 on
  history means the cursor aged out, so it backfills instead. Request-driven —
  render is allowed to sleep, so there is no cron here to be killed by it.
  **`format=metadata` only: message bodies are never stored.**
- ✅ **7.5** `email_insights` generated by the agent, on a 10-minute tick on
  the laptop where the model is. Email content is fenced and declared as data,
  and no tools are offered on that call, so a successful injection has nothing
  to reach.
- ✅ **7.6** `send_email` really sends, behind the existing approval gate. The
  laptop calls `POST /internal/gmail/send` (shared-secret guard); the approve
  route re-validates the parked arguments, marks the row approved *before*
  sending, then records the outcome in `pending_actions.result`.

⚠️ **The trap:** an OAuth app left in *Testing* issues refresh tokens that
expire after **7 days** — the mailbox silently disconnects weekly. Escaping
that needs Google's verification review for `gmail.readonly`. Free, but slow.
Start the review early; everything else is built and waiting.

**Done when:** a week passes without reconnecting anything.

### ✅ Phase 8 — Android app
**Goal:** the phone is a first-class client, not a viewer.
- ✅ **8.1** Expo SDK 52 scaffold importing `shared/`
- ✅ **8.2** Auth + session via AsyncStorage
- ✅ **8.3** Core screens — Today, Assistant, Calendar, Health (read-only),
  My Knowledge and More, behind `components/TabBar.tsx`. **No
  react-navigation:** the web app already drives its sections from one `view`
  state and this mirrors it. `CalendarScreen` keys days by the **local** date,
  not `toISOString()` — the bug that drew web events on the wrong day.
- ✅ **8.4** Expo push token → `device_tokens` (`channel_type: 'fcm'`). Needs
  `extra.eas.projectId` in `app.json` and a Firebase `google-services.json`
  for a standalone build; without them it reports a reason and the clock
  carries on regardless, because 11.2 needs none of it.
- ✅ **8.5** Reader touch interactions, using the web anchoring model
  unchanged (page + paragraph index + `anchor_text`): swipe to turn,
  long-press to highlight or note, tap a marked paragraph to see or remove it,
  star to bookmark, one `reading_sessions` row per sitting. The swipe claims
  only clearly sideways drags, so vertical scrolling still belongs to the
  page.
- ✅ **8.6** Release APK built by GitHub Actions on push (`lfs: true` — icons
  were LFS)

Continues as **Phase 13**.
### ⬜ Phase 9 — Companion intelligence
Superseded by **Phase 16**, which says the same thing with the groundwork in
front of it.

### ✅ Phase 10 — PDF pipeline
**Goal:** the reader shows the real book, and the file never leaves the device
it was added on.
- ✅ **10.1** On-device extraction with `pdfjs-dist` (lazy chunk)
- ✅ **10.2** Structured JSON → the `pdf-text` Storage bucket via
  Render-brokered signed URLs; raw PDF stays local
- ✅ **10.3** Reader renders real text, with document structure: headings,
  subheadings, captions, running heads, and the PDF's own metadata
- ✅ **10.4** Processing states (opening / extracting *n*/*N* / reading the
  scan *n*/*N* / unreadable), and **OCR for scanned PDFs**: when a full text
  pass finds nothing anywhere, the web app rasterises each page with pdfjs and
  reads it with Tesseract (WebAssembly, on the device — a scan is never
  uploaded to be read). Front to back, saving every four pages so a closed tab
  resumes. Android has no renderer, so a scan there still reports `scanned`
  and says to open it once on the web.

*Known gap:* pdfjs runs without CMaps, so CJK and exotic-encoding PDFs may
extract poorly. Fixing it means serving `pdfjs-dist/cmaps` as a static asset.

---

### ✅ Phase 11 — The clock
**Goal: the morning brief arrives at 08:30 on a morning when the laptop is
shut and Render has been asleep all night.**

The scheduler used to be an in-process cron inside RENDER, which the free tier
puts to sleep — so the one thing the product is for silently did not happen.
The work moved to the laptop and the *timing* moved to the phone.

- ✅ **11.1** The drain loop lives in `backend-local/src/scheduler/`: on boot,
  and every minute while awake, find schedules whose `next_run_at` has passed,
  run them, advance. Two deliberate changes from render's version:
  - **No deferring.** The model is in-process here, so the only reason a
    generation fails is the model itself, and that falls straight through to
    the plain brief instead of waiting ten minutes three times.
  - **A staleness rule.** Render was always awake, so `next_run_at` never fell
    far behind; the laptop may have been shut for days. A *recurring* job more
    than `SCHEDULER_STALE_MINUTES` (default 120) late is skipped to its next
    occurrence — "here is your day" at 11pm is not a morning brief. One-shots
    always fire: late beats never.
  - `backend-local/src/schedules/recurrence.ts` is a **deliberate copy** of
    render's. The backends are separate npm projects — only `shared/`,
    `frontend/` and `android/` are workspace members — so neither can import
    the other. **Change one, change both.**
- ✅ **11.2** `android/src/lib/notifications.ts` arms local notifications for
  the next 48h and re-arms on every foreground, so a schedule created this
  afternoon reaches the phone before its first occurrence. The moments come
  from `GET /schedules/upcoming?hours=48`, which render expands with
  `expandOccurrences` — the recurrence maths and luxon stay off the device.
  Occurrence ids are `<schedule id>:<instant>`, so a re-arm replaces a
  notification rather than adding a second.
- ✅ **11.3** `android/src/lib/brief.ts` composes the plain brief from the
  calendar and tasks. It looks for the generated one in **`/notifications`**,
  not the chat: the chat lives behind the laptop agent, which is exactly the
  machine that may be asleep, while notifications are on render. Today's
  screen says which version you are reading — a companion that quietly
  substitutes a lesser answer is one you stop trusting.
- ✅ **11.4** Render's `SchedulerModule` is inert unless
  `SCHEDULER_ENABLED=true` (default **false**, pinned in `render.yaml`), and
  logs which half owns the clock at boot. **Never run both** — they race for
  the same rows and double-send.
- ✅ **11.5** Phase 6.4's fan-out moved across with the loop.

- ✅ **11.6** (Nov 2026) **Calendar events are notifications too.**
  `/schedules/upcoming` now also expands calendar events — **1h before + at the
  start + any custom `event_reminders`** (all-day → at-start only) — so the same
  local-notification path reminds you of events, not just scheduled jobs. Two
  Android channels (`reminders`, `briefs`) so categories mute independently, and
  a tap opens the exact thing: the event on its day (`#calendar?event=…`), the
  brief in the assistant. The shared mapping is `shared/src/notify.ts`; push is
  reconciled onto the same channels/routes in `backend-local` push + `ShellApp`.

Keep the phone **dumb**: it displays, captures and fires notifications. It
does not become a second worker — Android throttles background work.

**Not yet proven.** Nothing here has been exercised on a real phone: no
notification armed, no brief generated by the moved loop.

### ✅ Phase 12 — Ground under the agent
**Goal: you can add a skill and know within a minute whether you broke
anything.** There are 38 skills; all four parts now have tests. The whole
backend-local suite is **314 tests green**, `tsc --noEmit` clean.

**Test runner: Vitest.** One tool across all four packages. Run per package:
`pnpm --dir shared test`, `pnpm --dir frontend test`, and `npm test` in each
of `backend-render/` and `backend-local/`; `test:watch` for the watch loop.
The backends are separate npm projects, so their configs are `.mts` and their
tests live in `test/` (outside `src/`, so they stay out of the Nest build and
`tsc --noEmit`). The shared and frontend tests sit beside their source.

- ✅ **12.1** Skill tests — `run(args, ctx)` takes an injected db, so each skill
  is directly testable. `test/skill-execution.test.ts` injects a fake query
  builder and asserts the **row actually written**: owner stamping, column
  defaults (`add_library_item` → `want`, `remember` → confidence 0.8), derived
  values (the since-removed `create_commitment`'s halfway check-in), conflict targets
  (`user_id,key`; `user_id,category,entity`), the auto-created notebook a loose
  note lands in, and the de-duplicated weekday rows a weekly schedule writes.
  The older `*-skills.test.ts` files keep covering the schemas and the tiers.
  **Bug found and fixed here:** `search_library` / `search_knowledge` /
  `search_emails` interpolated the raw query into PostgREST's comma-delimited
  `or=(…)` grammar, so a search like "that book, the one (by Cal)" silently
  split into broken fragments and matched nothing — no error, just wrong.
  Now routed through `orIlike`, which double-quotes the pattern. The same bug
  and fix live in backend-render's library list (`common/crud.ts` `orIlike`) —
  change one, change both.
- 🟡 **12.2** Routing evals — `test/routing-eval.test.ts` runs 30+ realistic
  utterances through the **real** `capability.meta.ts` vocabulary and asserts
  each reaches the capability it needs, inside the default 8-slot budget and
  without falling through to the model. This is the free, deterministic guard
  that stops a 37-skill prompt degrading when you add the 38th. **Still manual:**
  the live-model scoring the spec also calls for — it needs a key and a paid
  call, so run it by hand when changing the router prompt.
- ✅ **12.3** Skills whose backing service is unwired must decline clearly,
  not fail. `send_email` really sends now (7.6), and approving any *other*
  outward skill says so plainly rather than reporting a phantom success.
- ✅ **12.4** Unit tests for the pure logic that has already bitten (Nov 2026).
  41 tests, all green:
  - `computeNextRun` — once / daily / weekly / monthly (with the day-31 clamp)
    / cron, and timezone resolution — in **both** backends. The two copies are
    byte-identical, so the laptop suite mirrors render's exactly; this is what
    catches a change that landed in only one half ("change one, change both").
  - `expandOccurrences` (render) — window expansion and the runaway-cron cap.
  - `groupParagraphs`, `groupBlocks`, `ocrParagraphs` (shared) — paragraph
    breaks, heading/caption classification by relative size, hyphen stitching,
    page-furniture drop, OCR blank-line splitting.
  - `dateKeyOf` (frontend) — the local-vs-UTC day bug it was written to fix,
    with `TZ` pinned to `America/New_York` in `frontend/vitest.config.ts` so
    the timed case is deterministic.

### ⬜ Phase 13 — The phone as the main surface
**Goal: leave the laptop shut for a day and lose nothing but freshly generated
prose.** Finishes Phase 8.

As of Nov 2026 the phone carries the web app's design language, typeface and
logo, its reader, and every feature that is not tied to holding the PDF
itself (13.5–13.9 below). **13.2, the offline cache, is the only real work
left in this phase** — which is also the one thing standing between the app
and its own goal, since everything but the reader still needs the network.

Two differences are architecture rather than backlog, and should not be
"fixed": the phone reads reflowed text instead of the PDF, and its Pages tab
is a map of page numbers instead of thumbnails. Both follow from the file
never leaving the device that imported it.

**It still does not look exactly like the web, and four rounds of
hand-matching did not change that.** 8,936 lines of Android UI are maintained
by hand against the web's 17,796 lines of UI and CSS, with only 220 lines
genuinely native — so the two drift by default, and closing the visible gaps
only moves them. **Decided (Nov 2026): the phone becomes a thin native shell
around the web app.** `docs/ANDROID_UPGRADE.md` has the measurement, the
route, and how the shell is made to feel native from one flag and one CSS
block. Two things it calls out: web push must be disabled inside the shell or
every notification arrives twice, and the offline cache stays its own piece —
which is 13.2 below.

**Built (Nov 2026) — the shell cutover, 13.10 below.** The phone now loads the
deployed web app in `react-native-webview` by default; the native screens are
kept behind `EXPO_PUBLIC_SHELL=native` for one release. So the drift above no
longer accrues — there is no second UI to drift from — and **13.2 (offline
cache) is the only feature work left in this phase**, plus two operational
steps in `ANDROID_UPGRADE.md`: prove the shell on a real device, then delete
the native screens.

- ✅ **13.1** Today, Assistant chat, Calendar, Health, Knowledge screens on
  Android, reusing `shared/` — done as 8.3.
- ✅ **13.2 (reading)** Offline reading, Nov 2026. Download a book (row menu
  or book sheet) → its full structured text + notes are saved on the device
  (IndexedDB `offline_books` + `pdf_text`; `lib/offlineBooks.ts`). The library
  list is cached per user; the service worker precaches the whole build
  (asset manifest) so the app *opens* offline, on the web and in the Android
  WebView. Progress, notes, bookmarks and sessions go through a durable outbox
  (`lib/outbox.ts`) that syncs on reconnect / resume, de-duplicated by client
  uuids, with newest-position-wins across devices (migration **0023**).
  *Still online-only:* calendar, brief, chat, knowledge.
- ✅ **13.3** Reader touch interactions — done as 8.5.
- ✅ **13.4** Push registration into `device_tokens` — done as 8.4 (still
  needs an EAS project id to produce a token).
- ✅ **13.5** MYPRO 2.0 visual overhaul of the Android app (Nov 2026).
  New design-token system (`src/theme.tsx`: layered near-black surfaces,
  type scale, 8px spacing, optional violet Color Mode persisted on-device)
  and a shared component kit (`src/components/ui.tsx`: cards, chips, sheets,
  toasts, staggered entrance animation honouring reduce-motion). Bottom nav
  is now Today / Calendar / AI (raised centre) / Library / Health with
  Ionicons; the old More tab became a Settings overlay (appearance,
  notifications state, account) with Knowledge and the new Schedules screen
  (pause / resume / delete against `/schedules`) behind it. Calendar gained a
  month grid, day agenda and event create/edit/delete against the existing
  endpoints. The reader gained four themes (dark/dim/sepia/light), text-size
  and line-spacing controls, immersive tap-to-hide chrome, a page slider,
  and Contents / Marks / Notes sheets that jump to pages — same annotation
  anchors as the web, unchanged. One new JS-only dependency:
  `@expo/vector-icons` (already shipped inside `expo`, so the APK pipeline
  is untouched). The reader still renders synced extracted text: original
  PDF rasterisation on the phone would need the file itself, which never
  leaves the importing device by design.
- ✅ **13.6** Sign-in parity and the `/api/v1` trap (Nov 2026). The Android
  sign-in screen now mirrors the web login page — brand bar with the Color
  Mode toggle, the rolling-cubes mark (rebuilt with RN `Animated`, so no
  native Lottie module joins the APK), the welcome copy and its three
  pillars, then the account panel with Apple / Google / email, one live
  feedback line, show-password, and the sign-in ↔ create-account switch.
  Apple and Google call the same shared `signInWithOAuth` the web calls and
  report the same "not available yet" message rather than looking live.
  **The bug it shipped with:** `EXPO_PUBLIC_API_URL` set to the bare Render
  host made every call 404 with NestJS's `Cannot POST /auth/login`, because
  both backends mount under `app.setGlobalPrefix('api/v1')`. `normalizeEnv`
  in `shared/src/env.ts` now appends the prefix when it is missing (and
  leaves a complete URL alone), so the host on its own works for both
  clients. `android/.env.example` documents the app's two variables for the
- ✅ **13.7** The Android app rebuilt in the web app's own visual language,
  and a round of mobile UI bug fixes in both clients (Nov 2026).
  `android/src/theme.tsx` is now a transcription of the browser's phone
  stylesheet rather than a parallel invention: black canvas, `#111111`
  surfaces, `rgba(86,94,103,.45)` hairlines, the five white opacity tiers,
  and `#b69af5` as the one Color Mode accent. `components/ui.tsx` and the
  screens follow the same classes the web uses (`.glass-card`,
  `.page-heading`, `.mobile-agenda-event`, `.mobile-day-strip`,
  `.learning-row`, `.health-stat`, `.mobile-nav-*`), each named in the
  comment beside it. The nav is the web's `MobileNavSheet`: five tabs over a
  grabber that opens a drawer holding all seven sections plus the quick
  actions.
  **API corrections found while porting:** the library list now reads every
  type (book, podcast, article, note) instead of books alone, and uses the
  API's real status vocabulary `in_progress | completed | want | favorite` —
  the phone had been filtering on a `want_to_read` that no row ever carries,
  so "Want to Read" was always empty. Health reads the nested
  `health_symptoms`, `health_medications` and `health_documents` that
  `/health/records` has always embedded.
  **UI bugs fixed in `frontend/src/index.css` (all of them mobile-only):**
  the selected segment of Day/Week/Month was `#000` on a `#111` card and
  therefore invisible; the calendar's actions row used a bare `1fr` track,
  which floors at min-content, so "New" was pushed off the right edge, and a
  `.page-heading .primary-button` descendant rule pinned that same button to
  41px so its label was cut off inside its own pill; the week strip rendered
  seven days into a five-column grid and wrapped; the nav sheet inherited
  `align-items: center` from the older pill-bar rules, which shrank the tab
  row to 191px of a 375px screen and crushed "Calendar" under the assistant
  button; `.view-scroll` reserved 92px for a 96px nav, so the last card sat
  under it; and the three health tiles' numbers fell out of line whenever one
  label wrapped further than the others. In the reader
  (`reading-listening.css` + `MyProDarkReader.tsx`) the dock carried a zoom
  group that did not fit a phone, pushing "of N" onto its own line and the
  zoom buttons off-screen; the zoom group is now hidden there, the scrubber
  takes the room back, and the dock slides away while you read and returns
  when you pause. The Android reader got the same auto-hiding chrome.
  **Toolchain:** `nodeLinker: hoisted` was removed from `pnpm-workspace.yaml`
  — React Native needs react 18.3.1 and the web app needs react 19, and a
  flat tree can only hoist one, so react-dom 19 ended up beside react 18 and
  the web app would not start. CI still reads `node-linker=hoisted` from
  `.npmrc` for the APK. `@babel/runtime` is now an explicit dependency of the
  Android app, which is what lets Metro resolve it under either layout.

- ✅ **13.8** Reader parity, and the typeface (Nov 2026). The phone's
  reader now carries the web reader's controls value for value: both reading
  modes (continuous is a virtualised flow of page panels, paginated keeps the
  swipe), the three background themes (dark / sepia / paper), font size
  14-22, line spacing 1.5 / 1.7 / 1.9 and the three reading widths, all
  persisted; in-book search over the synced text, capped at 120 hits, each
  jumping to its page; Contents, Pages, Marks and Notes, with the five-colour
  highlight palette (`--ann-*`) and all five annotation kinds, filtered,
  sorted and searched as the browser does. Highlight colour round-trips
  through `annotations.color`, which the API has always accepted.
  Pages is a page map rather than thumbnails: there is no PDF on the phone to
  draw them from, which is the same reason the reader shows reflowed text.
  DM Sans is bundled (`@expo-google-fonts/dm-sans`) and resolved per weight
  by `src/components/Typography.tsx`, since React Native has no font
  inheritance; `expo-blur` and `expo-linear-gradient` supply the glass and
  gradients CSS gave the web. `@babel/runtime` is an explicit dependency so
  Metro resolves it under either linker layout, and `android/android/` is
  ignored as prebuild output.

- ✅ **13.9** The last web-only corners, and a fake feature made real
  (Nov 2026).
  **Collections were never real.** `/collections` and `collection_items` have
  been implemented server-side since the library landed, but the web held
  five hard-coded names in local state, so every rename, reorder and new
  shelf was gone on the next reload. Both clients now read and write the real
  rows: `useCollections` on each side, with rename, delete and a drag-reorder
  persisted as `sort_order`, and long-pressing a library row on the phone
  files it onto a shelf.
  **Health records are writable on the phone.** Add and edit cover the
  columns the API actually has — name, status, severity, started/ended,
  doctor, diagnosis, notes — with symptoms as a comma-separated list and one
  medication, each becoming its own row through `addSymptom` / `addMedication`.
  The detail sheet gained Edit and Delete, and the phone now reads the
  `diagnosis` and `consultation_on` it had been dropping.
  **Gmail** is in Settings: status, connected mailboxes with their sync
  state, connect (which opens Google's consent page in the browser, since the
  flow ends on Render where the tokens live), sync now, and disconnect.
  **Storage sync is deliberately not ported.** The web screen moves PDFs
  between device storage and the cloud; this phone holds no PDFs, so Settings
  says how many books have readable synced text and explains where that
  choice is made instead of showing a screen that could do nothing.

  first time.

- 🟡 **13.10** The thin native shell (Nov 2026) — `docs/ANDROID_UPGRADE.md`.
  `android/App.tsx` now chooses the WebView shell (`src/ShellApp.tsx`) by
  default and the legacy native screens (`src/NativeApp.tsx`) only under
  `EXPO_PUBLIC_SHELL=native`. The shell loads `EXPO_PUBLIC_WEB_URL` in
  `react-native-webview`, keeping native exactly the ~220 lines a web page
  cannot do: the Phase 11 clock and push arming (`lib/notifications.ts`), the
  Android back button, notification deep links (driving the web's URL hash),
  and sending external origins (OAuth consent) to the system browser. The
  **session bridge** is the join: the web owns sign-in and posts its session
  out through `frontend/src/lib/shell.ts` (`postToShell`), and the shell adopts
  it with the new `client.auth.setSession()`, so the native clock carries a
  live token without a second login. Presentation is one `.in-shell` CSS block
  and `viewport-fit=cover` set in the shell only (never in `index.html`, which
  documents why); web push is gated off in the shell so notifications do not
  arrive twice. **The rule holds: every shell branch lives in `lib/shell.ts`
  and changes only how it feels, never what the user can do.** Verified:
  typechecks in all four packages, the web builds, the Android JS bundles
  (`react-native-webview` resolves). **Not yet proven on a real phone — and
  until it is, the native screens are not deleted (ANDROID_UPGRADE §3, step 6)
  and 13.2 stays open.**
- ✅ **13.11** Mobile UI overhaul (Nov 2026, built for the Android phone
  width first). **Login** keeps only the mark, "Welcome to MyPro" and a
  sharper form (focus rings, larger targets). **Today** swaps the insight card
  for a **motivational quote** (`data/quotes.ts`, built to hold ~200; random
  per load, never the same one twice in a row via `sessionStorage`; ten dark
  mesh backgrounds) and reads Today's Flow from the merged agenda.
  **Calendar** is one **Month** view (`components/calendar/CalendarView.tsx`)
  — dots on busy days, the selected day's schedule beneath with lead time and
  Mark done / Delete — and **one store**: Quick Add makes a *Reminder* or an
  *Event* in `calendar_events` (`kind`, migration **`0025`**) with an
  optional *Remind before*; one-off Schedules reminders appear and can be
  edited or deleted there too (`lib/useAgenda.ts`). Render computes alert
  moments incl. 09:00 all-day reminders in the device's zone
  (`calendarReminderMoments`, `/schedules/upcoming?tz`). **Library**: search
  bar can be hidden (Settings → Profile & preferences, per device,
  `lib/preferences.ts`), typographic **book covers** for books without art
  (`BookCover.tsx`, hashed per book), **My Collections removed** from the page
  (the API stays), and the stat boxes became **concentric progress rings**
  (`ui/ConcentricRings.tsx`). **Commitments removed** from every layer — web,
  render, the agent's three skills, the Pulse signal and the register (which
  now reads tasks) — and **`0024`** drops the table.
- ✅ **13.12** Typography and the reader (Nov 2026). Fonts are **bundled**
  (`lib/fonts.ts`, Latin only, ~460 KB precached) instead of a Google Fonts
  `@import` that failed offline. Roles: Outfit body · Space Grotesk headings ·
  JetBrains Mono numbers/times/labels · Changa One display · Black Ops One hero
  numerals. **Reader:** a Typeface picker (Literata, Lora, Outfit, Atkinson
  Hyperlegible, Space Grotesk, JetBrains Mono; saved with the other display
  prefs), type up to 26px, and three settings that silently did nothing now
  work — **line spacing** (a fixed paragraph `line-height` overrode it; ruled
  lines now track it), **reading width** on a phone (every preset exceeded the
  screen; it now sets the page margins), and **zoom in paginated mode** (a
  `scale()` clipped the page on a phone; it now scales the type). The settings
  sheet is shorter with a light scrim so changes are visible as you make them.
  **App-wide roles** (follow-up): every page title in Changa One, everything
  tappable (buttons, tabs, chips, nav, menus) in Space Grotesk via `--font-ui`,
  data and kickers in JetBrains Mono, stat numbers in Changa One with Black
  Ops One kept for the large ring numeral, body/inputs in Outfit. Checked for
  overflow at 360px on every section.

- ✅ **13.13** Filters, Settings and notifications (Nov 2026). **Knowledge and
  Library** replace their stacked pill rows with one **Filter** button and a
  shop-style sheet (`ui/FilterSheet.tsx`: multi-select facets, sort, Reset
  all, "Show N results", removable chips; bottom sheet on a phone, popover on
  desktop; memoised filtering). **Settings**: sections open with a smooth
  height reveal, a real time-zone picker with "Use device time zone", switch
  rows, Mail account cards with a confirm step on Disconnect, verbose helper
  text and the VAPID block removed, clearance above the bottom nav; Storage's
  Export now really saves the PDF, and cloud moves show *soon* instead of
  failing. **Notifications**: the quick panel shows unread cards you swipe
  left/right (or tick) to mark read (`notifications/NotificationCard.tsx`,
  framer-motion drag); Settings → Notifications holds the full history with
  Mark all read and Clear read (`DELETE /notifications`, read rows only — no
  migration).
- ✅ **13.14** The reader on a laptop (Dec 2026). The phone reader felt right
  because the page *is* the screen; on a laptop the same column floated in
  black at phone type sizes with the panel thrown over the text. Everything
  is gated to ≥1024px (`MyProDarkReader.tsx` + the "Reader on a laptop" block
  at the end of `reading-listening.css`), so the phone is unchanged.
  **Look:** the stage is tinted to the theme (warm for Sepia, graphite for
  Paper), the page gets book proportions and a real shadow, and a laptop's
  first-run type size is 19px (17 on a phone; a saved size always wins).
  **Panel docks** beside the page instead of covering it, and the laptop
  remembers whether you left it open (`panelPinned`; never restored on a
  phone). **Two pages side by side** in paged mode at ≥1180px (`spread`, a
  toggle under Reading mode): pages turn a spread at a time, the right page
  only announces a chapter that starts on it and gets no drop cap.
  **Focus mode** (`F` or the toolbar): the bar, dock and panel leave; the
  pointer at the top or bottom edge brings its bar back. **Time left in the
  chapter** in the dock, from the words on the next pages at 230 wpm (book
  total in its tooltip; no estimate until text exists), and a progress
  hairline under the bar at every width. **Keyboard:** ←/→ PgUp/PgDn, `/` and
  Ctrl/⌘+F search the whole book, `T` contents, `N` notes, `B` bookmark,
  `S` settings, `F` focus, `+`/`−` type size, `?` the list, `Esc` — read
  through a ref so `B` no longer toggles against an earlier render's
  bookmarks. **Bugs fixed on the way:** Reading settings never appeared on a
  laptop (the sheet is portalled to `<body>` for phones, but its desktop rule
  was still the in-toolbar `absolute; z-index: 50` popover, so it sat behind
  the reader); the panel's tab icons were squeezed to 4.5px dots by their
  flex column (all widths); the fullscreen icon went stale when Esc left
  fullscreen.
- ✅ **13.15** The reader's Ask AI and notes export (Dec 2026). **Ask AI**
  was a toast that said "coming soon". Select text → Ask AI opens a panel
  (a bottom sheet on a phone, a card beside the page from 768px) with
  Explain · Summarize · Define · Ask a question; it calls the agent's
  `POST /assistant/reader/ask` with the passage, its paragraph, the book,
  chapter and page (`backend-local/src/assistant/reader-ask.ts`, stateless,
  the user's model setting). The answer renders as Markdown, can be copied or
  **saved as a note** on that passage (`AI · Explanation`, tagged `ai`), and a
  stale answer never lands on a newer question. Agent offline → it says so.
  **Export** in the Notes panel: every highlight, note and bookmark as
  Markdown, grouped by chapter in page order (`lib/annotationExport.ts`) —
  Copy, or a `.md` download on the web (hidden in the Android shell, where a
  download has nowhere to go).

### 🟡 Phase 14 — Everything you read, searchable
**Goal: ask "what have I read about attention?" and get an answer out of your
own books and episodes.** The extraction is done and the data sits unused.

- ✅ **14.1** Full-text search across extracted pages (Dec 2026). The
  library's search box now also searches **inside every book**: an "Inside
  your books" panel under the toolbar, results grouped by book (most matches
  first) with the chapter from the captured outline (or the page's own
  heading), the page, and a two-line excerpt in the reading face with the
  match marked. A result opens the reader **on that paragraph** (`openAt`)
  with the query left in the in-book search, its counter on the hit you
  chose. Runs on the device over the extracted text the reader already
  caches (`lib/librarySearch.ts`, pure: case, accents and curly quotes fold;
  one hit per paragraph; the folded text keeps the original's indices so the
  excerpt is the real text). A book never opened here is fetched once from
  the cloud copy another device extracted; one never opened anywhere, or only
  partly read in, is named under the results rather than silently missed.
- **14.2** Podcast transcripts, generated on **LOCAL** with a local Whisper
  build — free, no API, and only needs the laptop awake, which is exactly what
  Phase 11's drain loop is for
- **14.3** Give the agent eyes here: `search_library_text`, `summarize_book`,
  `what_did_i_learn`
- ✅ **14.4** Reading and listening stats (Dec 2026). A "Your
  reading" card under the library's progress rings — **web only** (the
  Android shell leaves it out): the streak (alive through yesterday, "read a
  little today" when it is at risk) and the longest, minutes today and this
  week, pages this week, a 14-day bar chart with a per-day tooltip and a
  screen-reader table, and per book a pace with a finish date. Pure maths in
  `shared/src/readingStats.ts` (a sitting left open is capped at 180 min, one
  under 20s ignored; pages need a start, so older sittings borrow the previous
  one's end in the same book; no pace without two reading days in the last
  14). Data from the new `GET /reading/sessions?days=`; the web reader now
  records `start_page` too, as the native reader always did.
  **Week · Month · Overall** on the progress card (Dec 2026, app and web):
  Overall is the card as it was (and the default); Week (Monday–Sunday) and
  Month (calendar) show the same four rings for that period — opened,
  finished (a sitting that reached the last page / an episode's end: the
  library keeps no finish date), pages read, time listened — each ring
  filling as you catch up with the last period, "last week N" under each
  number, active days in the middle. Pure maths in `shared/src/periodStats.ts`
  on the same sitting rules as the streak (`readingSittings`). **Listening
  sessions are now recorded:** `listening_sessions` existed from the first
  schema but nothing wrote it; the web player now logs each play → pause
  stretch through the outbox (`lib/listeningLog.ts`), read back by the new
  `GET /listening/sessions?days=`. Both stats cards share one fetch
  (`lib/useLibrarySessions.ts`).

### ⬜ Phase 15 — One operational picture
**Goal: the assistant can answer "what do I owe people this week" from real
data.**

- ✅ **15.1** Gmail — all of Phase 7, done
- **15.2** Health delete + the assistant consent-grant UI, so the database's
  consent gate has a face
- **15.3** Calendar, tasks and email answered together rather
  than screen by screen

### ✅ Phase 16 — A companion that initiates *(built; live behaviour unproven)*
**Goal: it says something useful you did not ask for, and you are glad it
did.** This is `COMPANION_VISION.md`. All four parts are now implemented and
unit-tested; what has not happened is a real run on the live stack (needs
migrations `0009`–`0011` applied and the agent rebuilt — see §6).

- ✅ **16.1 Commitments and threads.** *Commitments was **removed** in Nov
  2026 (13.11 below; `0024` drops the table) — threads remain.* `commitments` (`0009`) — a state machine
  `open|at_risk|done|slipped|abandoned` with `kind`, `due_at`/`confidence`,
  `next_checkin_at`. Render owns the always-on CRUD (`/commitments`); the agent
  has `list`/`create`/`update_commitment`; the web has a **Commitments**
  section. `next_checkin_at` is auto-armed (≈ halfway to the deadline) on
  create/update so the Pulse has something to fire. **Attention threads**
  (`attention_threads`, `0011`) carry the handful of live concerns; the agent
  opens/closes them (`open_thread`/`close_thread`) and active ones are injected
  into every prompt so it can say "about the Friday project —". *(Not built:
  `commitment_evidence` links.)*
- ✅ **16.2 Memory layers.** Semantic facts (`assistant_memory`) injected every
  prompt with **decay** (`memory/decay.ts` — facts unused past a half-life fade
  below a floor and drop out; using one resets its clock), `remember`/`forget`
  skills, the weekly **narrative** (`0010` + `narrativeRefresh`), and
  **episodic** summaries (`memory_episodes`, `0011` + `episodeRefresh`, 6-hourly,
  one sentence per stretch of conversation). All assembled in
  `AssistantService.memoryContext`.
- ✅ **16.3 The Pulse.** `PulseService` (`pulse/`, 30-min cron) gathers candidate
  signals — overdue/soon tasks, action-needed email,
  silence, plus the rhythm signals below — scores each **urgency × value ×
  novelty** (`pulse/scoring.ts`), and sends only those that clear a minimum
  score, a per-signal **cooldown**, and a **daily budget of 3**. Every
  candidate, sent or suppressed and why, is written to `interventions` (`0011`)
  — the suppressed log that answers "what did you decide not to tell me today?".
  Novelty decays from when each signal last fired, so repetition self-limits.
- ✅ **16.4 Rhythm and register.** **Register** (`assistant/register.ts`) is
  derived from the situation (health → serious, at-risk → concerned, deadline →
  focus, a win → celebratory, else casual) and injected as one prompt line.
  **Rhythm** is two Pulse signals in the user's local time: an **evening**
  close-out (19:00–22:00) and the **Sunday letter** (Sun 17:00–21:00). *(Catch-up
  collapse on wake is not special-cased beyond the drain loop's staleness rule.)*

### ✅ Phase 21 — A reply you can read *(built; needs migration 0017)*
**Goal: stop answering with a wall of prose.** Asked for cricket news, the
agent replied with one unbroken paragraph containing a team's all-time Test,
ODI and T20 records — every number of it from a tool result, flattened into
a sentence because a sentence was the only output available.

- ✅ **21.1** `agent/display-blocks.ts` builds cards from the turn's tool
  results: sources with links and dates, fixtures with teams and venues,
  forecasts. Built from what the tools returned, **never from the model's
  prose**, so a card cannot cite a source that was never fetched and a
  parse failure cannot cost the reply.
- ✅ **21.2** The model is told what the screen is already showing and to
  give the takeaway instead of repeating it — otherwise the same headlines
  appear twice, once as cards and once paraphrased above them.
- ✅ **21.3** Rendered in the web chat, and persisted on
  `assistant_messages.blocks` (`0017`) so a reload keeps them. Written
  best-effort: without the column the agent still answers.
- ✅ **21.4** Android renders all of it now — through the WebView shell
  (13.10), the phone *is* the web chat, display-blocks included. The native
  chat that would have needed its own renderer no longer exists.

### ⬜ Phase 17 — The seam
**Goal: the corners stop being tabs.** Until here they are excellent
neighbours; this is what makes it one tool.

- **17.1** One place to ask anything, answered across reading, week,
  tasks and mail in a single response
- **17.2** Cross-corner reasoning — what you read informs what it suggests for
  the week; an open task pulls the relevant email *and* the relevant
  highlight; health context changes the register, not the content
- **17.3** One search over documents, annotations, transcripts, messages and
  events

### ⬜ Phase 18 — Make it last
- 🟡 **18.1** Retention and export. **Retention done** (`0019_retention.sql`): a
  daily pg_cron job `prune_old_history()` deletes aged rows from the log/history
  tables (audit, schedule_runs, notifications, skill_invocations, interventions,
  research_usage, interest_findings, email_messages, assistant_messages) and
  sweeps expired `research_cache` — live user content is never touched. Apply by
  hand. **Still to do:** one-click export of everything.
- **18.2** **The theme tokens.** `--graphite`, `--medium`, `--soft`,
  `--accent`, `--deep` and `--secondary` are all `#ffffff`, used ~97 times.
  That single decision has already produced four separate invisible-element
  bugs (calendar events, the segmented control, every progress bar, and the
  selected Day/Week/Month segment, which was `#000` on a `#111` card). Each
  has been patched where it surfaced, and the Android app sidesteps the whole
  thing — `android/src/theme.tsx` is a graded scale, which is what this item
  asks for on the web. The cause is still here: the next one will show up the
  same way, as something that renders but cannot be seen. Replace the tokens
  with a graded monochrome scale.
- **18.3** A documented upgrade path *if* spending ever becomes an option

### ✅ Phase 19 — One request, several tasks, one honest answer *(built; live behaviour unproven)*
**Goal: say "find the fixtures, put them in my calendar and tell me whether I
can train today" and have all three happen — or be told plainly which did
not.** Spec: `docs/AGENT_SPEC.md`. Needs migration `0012` applied.

- ✅ **19.1 Capability registry.** `capabilities/` joins the 28 skills to
  routing metadata (category, request vocabulary, dependencies, version).
  The executable registry stays the source of truth; coverage is enforced by
  `capability-registry.test.ts`, so skill 29 cannot arrive unroutable.
- ✅ **19.2 Intent routing.** A free keyword pass picks the capabilities a
  request needs — 6–14 tool schemas per model call instead of all 28. An
  ambiguous request *widens* rather than guesses, and only then is one small
  model call spent narrowing it (`ASSISTANT_ROUTER_MODEL`).
- ✅ **19.3 Planning and multi-step execution.** Requests that earn it
  (`plan-trigger.ts`: multi-clause, multi-category, or mutating) get an
  agenda, persisted to `agent_plans` / `agent_plan_steps`. Read-tier tool
  calls in one step now run in parallel; a batch containing a write stays
  sequential, deliberately.
- ✅ **19.4 Verification.** Every planned step is reconciled against
  `skill_invocations` — never against the model's account of itself — and the
  verdict (`DONE / WAITING ON THEM / FAILED / NOT DONE`) is handed back before
  the reply is written. The closing round trip is spent only when something
  actually went wrong. `GET /assistant/plans` reads the trail back.
- ✅ **19.5 Effort modes.** `light | default | deep` in
  `assistant_settings.effort_mode`, overridable per message. One table
  (`agent/effort.ts`) holds every budget: tool steps, capabilities offered,
  memory depth, output tokens, tool-result size, research breadth.
- ✅ **19.6 The friend half.** Pulse check-ins now carry what it knows about
  you (decayed facts, the narrative, live threads) instead of persona alone,
  still with no tools offered. The daily budget resets on **your** day, not
  UTC's — in IST it used to roll over at 05:30.
- ✅ **19.7 The web UI.** A **character creator** (name, letter avatar, four
  starting presets, tone, charter) replaced the three unexplained persona
  fields; the chat calls the assistant by its name and shows its initial. The
  **effort dial** is in that panel, with a per-message override in the chat
  header. Each reply carries its **plan card** — the steps, and which ones the
  receipts actually support. Settings show the live **capability and provider
  readout**, read from the agent. *(Android: not done.)*

### ✅ Phase 20 — Internet intelligence *(built; live-tested)*
**Goal: it can answer things that are not already in your database.** Needs
migration `0013` applied. Contract: `docs/RESEARCH_PROVIDERS.md`.

- ✅ **20.1 The provider layer.** Five kinds (search, news, sports, extract,
  weather), eleven providers, env-ordered chains with fallback. Nothing above
  `research/providers/` knows a vendor name, so **adding a free service is one
  file plus a name in an env chain**. With no keys at all every kind still
  answers — Wikipedia, GDELT, TheSportsDB, Open-Meteo.
- ✅ **20.2 Safe fetching.** SSRF guard re-run on every redirect hop with all
  resolved addresses checked, body ceiling enforced while streaming, per-host
  serialisation and minimum gap, robots.txt honoured and cached. No browser
  automation. 39 tests on the guard and the parser alone.
- ✅ **20.3 Extraction and cache.** Cheerio article extraction with publisher
  and publication date validated rather than assumed (a date that is wrong is
  worse than none), Supabase cache keyed by content hash, every provider call
  recorded in `research_usage` for quota and reliability.
- ✅ **20.4 The capabilities.** `web_search` (search + read the top pages in
  one tool step), `news_search`, `fetch_page`, `sports_fixtures`,
  `get_weather` — routed, planned and verified like everything else, with web
  text carried as explicitly untrusted data.
- ✅ **20.5 Strava.** OAuth on **render** — the redirect URI has to be stable
  and the laptop's tunnel is not, and `TOKEN_ENCRYPTION_KEY` lives there.
  Read-only scopes (`activity:read`), tokens encrypted at rest, and the
  rotating refresh token stored on every refresh (the trap that silently
  disconnects Strava a few hours in). The laptop reads through
  `/internal/strava/activities`, as it does for mail. `list_activities`
  returns the sessions plus the totals a model should not be doing by hand.
  Needs a Strava app and three env vars on render.
- ✅ **20.6 Interest monitoring.** `interests` are first-class rows — a
  standing instruction to go and look, as distinct from a remembered fact.
  The Pulse checks the two most overdue per pass, under all its existing
  gates, and `interest_findings` dedupes by fingerprint so the same story
  cannot arrive twice. Per-interest `push | chat | none`, pause and remove,
  from the agent (`follow_interest`) or the web (render CRUD + the Watching
  panel). The importance filter is a free heuristic — no model call per
  headline.
- ✅ **20.8 Staying awake.** Render free sleeps after ~15 min idle, so
  Supabase wakes it: `0015_keepalive.sql` schedules pg_cron to POST
  `/internal/keepalive` every 10 minutes through pg_net, with the shared
  secret read from the Vault. The endpoint writes `node_status` for
  `node='render'` (so the UI can see the core too) and **does no AI work** —
  it is a ping, not a tick. Outcomes land in `service_pings`, settled
  asynchronously, pruned at 14 days. Caveat: free instance hours are finite
  (~750/month), so this keeps exactly one service awake and no more.
- ✅ **20.9 The agent can leave the laptop.** `backend-local` deploys as a
  second Render service (`mypro-agent`) from the same blueprint: health
  check, `.node-version`, a guarded `/internal/keepalive`, and `0016` to
  point the cron at it instead of the core. The trade is explicit — the
  model key and the Web Push private key leave the machine, and pooled free
  hours mean exactly one service stays awake, so the core sleeps.
  Walkthrough: `docs/DEPLOY_AGENT_TO_RENDER.md`.
- ✅ **20.7 Live-tested.** Routing, planning and verification run against the
  real model; weather, search, page extraction, fixtures and RSS news against
  real providers. Four defects found and fixed this way — see the risks below.

### ✅ Phase 22 — News waterfall, media, interest profile, proactive agent *(built; live-tested 2026-11-29; needs migration 0026)*
**Goal: it finds the news even when a provider is down, knows what you are
into without being told, and tells you something worth knowing before you
ask — in the chat and as a card, never twice.** Contract:
`docs/RESEARCH_PROVIDERS.md` § The resilient waterfall.

- ✅ **22.1 Providers.** `currents`, `newsapi`, `google-news` (keyless RSS
  search) in the news chain; `api-sports` (football live scores, by date +
  live — the free plan cannot read the current season) ahead of
  `thesportsdb`; a sixth kind, `media`, with `tmdb`. Keys env-only, sent as
  headers where the vendor allows.
- ✅ **22.2 The resilient executor.** `ResearchService.run` fails over on
  errors, timeouts (7s for APIs), rate limits **and empty answers**; queries
  are sanitised, and healed once when every tier is empty; near-duplicate
  headlines merged; in-memory L1 cache (15 min) over the Supabase cache.
- ✅ **22.3 Skills.** `search_media` (new, `media` card with poster, rating,
  where-to-watch in IN, TMDB/JustWatch credit). `news_search` reports
  `failed_over`/healing. `sports_fixtures` falls back to team news when no
  provider has fixtures. Existing skill names kept (receipts, plans and evals
  key on them).
- ✅ **22.4 Interest profile** (`profile/`, `0026`). Weighted topics with a
  21-day half-life, computed on read. Fed live by every successful lookup
  (free) and by a 3-hourly sweep of library adds/opens, notes, calendar,
  tasks and chat (one small model call per user per sweep; library titles
  alone if the model fails). Top 4–8 (by effort mode), merged with followed
  interests, injected into every system prompt as data.
- ✅ **22.5 Proactive agent** (the Pulse, upgraded). New signals
  **discovery** (fresh news on a top inferred topic — nothing found means
  nothing sent) and **morning** (07–10 local: today's events/tasks + one
  headline). **Every** unprompted message is written to the chat (flagged
  proactive via `tool_payload`, shown with a kicker) **and** as a
  notification card; only `notify: push` interests buzz a device.
  `proactive_dispatch_log` blocks the same story forever and the same topic
  for 24h, across signals. Budget `PROACTIVE_MAX_DAILY_MESSAGES` (4),
  switch `ENABLE_PROACTIVE_AGENT`, a catch-up pass 90s after boot under the
  same gates, and `POST /assistant/proactive/run` (1/min) to trigger it.
- ✅ **22.6 Security pass.** Topic injection into the system prompt refused
  at normalisation; `safeUrl` on every rendered link/image; linear feed
  splitting (no ReDoS, no entity expansion); the prune function's execute
  revoked; endpoint throttled; keys kept out of URLs and errors where the
  vendor allows. 39 adversarial tests in `security-hardening.test.ts`.
- ✅ **22.7 zod 4.** Both backends on zod 4.6 (`npm audit`: 0 vulnerabilities;
  fixes GHSA-mrhx-c7xc-m3w5). Tool schemas now come from `z.toJSONSchema`,
  verified byte-identical to the old converter's output (`tool-schemas.test.ts`).
  **Trap avoided:** zod 4 applies `.default()` inside `.partial()`, which would
  have made every PATCH reset omitted fields to their defaults — render's PATCH
  schemas use `patchOf()` (`common/zod-patch.ts`) instead. Never write
  `create.partial()` for a PATCH again.

- ✅ **22.8 First live fixes (same day).** Weather falls back to wttr.in when
  Open-Meteo is rate-limited; sports answers from sport-filtered news when
  fixtures are empty or down; films browse by language (TMDB discover); failed
  receipts read as plain sentences. See HANDOFF.

- ✅ **22.9 Efficient API use.** Per-provider circuit breaker (429 / rejected
  key / suspended skipped without a request), per-host daily quota counting
  with 30% reserved for the user, single-flight, a 10-minute negative cache,
  normalised cache keys (fixtures were never cache hits; chat, Pulse and the
  morning brief now share one news lookup), no politeness delay on keyed
  APIs, and the interest sweep skips its model call when only library titles
  changed. RESEARCH_PROVIDERS § Not making requests that cannot help.

- ✅ **22.10 Tavily.** First web-search tier, a news tier, and direct
  answers; sports answers "when do they play next?" from the web when no
  fixtures provider lists it. Needs `TAVILY_API_KEY` on the agent.

**To finish it:** apply `0026`; put the five keys in the agent's env (Render
dashboard for `mypro-agent`); check the API-Sports dashboard (the account
answered "suspended" during testing — the chain falls through to TheSportsDB
and news meanwhile); turn proactive on in the persona and call
`POST /assistant/proactive/run` twice — the second should report everything
suppressed.

---

### Phase 31 - Intelligent revision *(built 2026-12-22; needs migration 0031)*

Books and podcasts now expose **Revise** beside the existing continue action.
The agent stores one owner-scoped revision per source, fingerprints annotations,
bookmarks, reading/listening coverage and extracted-book version, and returns the
stored note without an AI call when nothing changed. Updates reuse the previous
revision plus changed annotations and newly covered pages; deletions or a changed
book extraction force a correct rebuild. Book text stops at `current_page`, while
podcasts use user notes only. Semantic chunking and recursive consolidation keep
every request below the 8K context ceiling. In-flight work is single-flight in the
agent and atomically claimed in Postgres, while the last successful note survives
failed updates.

## 4b. The next level - Phases 23-27

What exists now is a capable agent with good manners. These phases are what
turn it into the thing you open first: it prepares you for what is coming,
learns from how you react, remembers everything you have read, hears and
sees, and can act — and you can see that it is getting better. Each phase
stays inside the zero-cost rule.

### ✅ Phase 28 — Habits *(built 2026-11-30; needs migrations 0027–0029)*
**Goal: a habit is a yes/no for today, the streak respects its cadence, and
history can never be rewritten.**
- **Engine** — `shared/src/habits.ts`, pure, copied byte-for-byte into both
  backends (`src/habits/habit-engine.ts`; a test in each fails on drift).
  Interval cadences (daily = 1, every N, weekly = 7, custom N): a streak is a
  chain of completions each within N days of the last, alive while today is
  inside the window — 24th/27th/30th on every-3-days is 3. Weekday cadences
  (Mon/Wed/Fri): consecutive scheduled days done; today pending never breaks it.
  Consistency = % of windows completed (an open window never counts against).
  Weekly target (`times_per_week`, 0028: e.g. 3× a week, any days, Mon–Sun
  weeks): the streak counts weeks that hit the target; this week is pending
  until it does, and the week tracking began never counts against you.
- **The daily list** shows a habit while it is still owed and on any day it
  was ticked; once on target it steps off until due again, unless its
  **Show every day** setting is on (`show_every_day`, 0029, default off) —
  then it stays every day. A "Show all" link reveals the resting ones; the
  orb strip always has every habit. Rules in `habits/habitList.ts`. Sorted by
  what is still owed: needs doing today → done today but weekly target still
  open → on target (`summary.targetMet`), re-sorting after the swipe settles.
- **Today-only lock** — `POST /habits/:id/toggle-today` resolves "today" in the
  profile timezone on render and 403s any other `date`. It is the only write to
  `habit_logs`; the UI's calendar is read-only.
- **UI** — `#habits` (orb strip + two-way swipe bars, ±85px, axis-locked) and
  `#habits?habit=<id>` (pushed to history so back returns to the list):
  streak card, coach line, circled-day month, reminder. In the GO TO drawer.
- **Coach** — `GET /habits/:id/insight` on render → agent `internal/ai/complete`
  with `tier: 'light'` (`ASSISTANT_LIGHT_MODEL`, deployed as Groq's
  `llama-3.1-8b-instant`, → `ASSISTANT_MODEL`), cached in
  `habit_insights` by today|streak|log count. Agent asleep → rule-based line,
  not cached.
- **Nudges** — `HabitReminderService` on the agent's clock (`SCHEDULER_ENABLED`):
  once per local day at `reminder_time`, only when due and not done, claimed
  via `last_notified_date`. Writes `notifications` only — never
  `calendar_events` or `assistant_schedules`, so nothing reaches Calendar/Today.
- **Not done:** Android-native screens (the WebView shell shows the web page);
  per-habit history editing is deliberately impossible.

### ✅ Phase 29 — Health wizard, month swipe, tab swipe *(built 2026-12-01; needs migration 0030)*
**Goal: log a sickness in seconds while unwell, finish it later; move around
the phone app with your thumb.**
- **Health** (`components/health/`): severity cards (mild mint · moderate
  amber · severe rose) showing status, doctor/meds, continuation and an
  `Editable · Nd left` / `Locked` badge. A swipe-step wizard: origin
  (new / continuation) + symptom + dates → severity + doctor? → doctor details
  (only if yes) → medicines (pills/syrup/other, pill count) → recovery days +
  notes. Only symptom + start date are required; "Save now" from any step.
  10-day edit window from the last edit, enforced by render (403). All
  document/photo upload code removed (table kept, unused).
- **Calendar**: on phones the month grid is a card deck — swipe left/right for
  next/previous month (sink-and-slide, spring curve); arrows only ≥ 768px.
- **Bottom bar**: Today · Calendar · (assistant) · Library · **Habits**.
  Health stays in GO TO and the sidebar.
- **Tab swipe** (`lib/useTabSwipe.ts`): swipe between Today ↔ Calendar ↔
  Library ↔ Habits with the page following the finger. Claimed only past 14px
  and 1.6× more sideways than vertical; never from `data-no-tab-swipe` zones
  (month deck, habit strip and bars, notification cards, sheets), sideways
  scrollers, text fields or dialogs; off on a habit's page and non-tab pages.
- **Android native fallback** (`HealthScreen.tsx`) kept working against the
  new API (start date defaulted, medicines in the body, severity normalised).

### 🟡 Phase 30 — Notifications that look like MyPro *(30.1 built 2026-12-03, 30.2 built 2026-12-07; both need a new APK)*
**Goal: a notification you recognise at a glance and can act on without
opening the app.** Android draws the card itself, so design happens through
what the template exposes — glyph, accent, header, text, buttons — not a
custom layout.
- **30.1 (built)** Status-bar glyph `android/assets/notification-icon.png`
  (the logo's scribble, white on transparent — the old full-colour icon
  rendered as a blank square), violet accent for pushes too, a header label
  per kind ("MyPro · Calendar"/"Brief"/"Reminder", shared
  `notificationLabel`), and action buttons by category (shared
  `notificationCategoryFor`): reminders get **Snooze 10 min · Open**, briefs
  **Read brief**. Snoozes survive a re-arm and are cleared on sign-out.
- **30.2 (built)** The laptop's Expo pushes carry a `categoryId` + header
  label by kind (shared `pushPresentation`, mirrored in the agent's
  `push.service.ts` and pinned by `test/push-presentation.test.ts`):
  a reminder gets the event set (**Snooze 10 min · Open**, "Reminder"), a
  habit nudge the new `habit` set (**Done · Open**, "Habit"); every other
  kind arrives exactly as before. A nudge also carries `habit_id` + the local
  `date`. **Done** opens the app on `#habits?done=<id>&date=<day>` (shared
  `habitDoneHash` / `parseHabitDone`, uuid + date validated); the web logs it
  with an explicit `done: true` (never un-logs), once per link, drops the
  query so a reload cannot repeat it, and shows a short note in the habit's
  colour — "Morning Walk — done · 5-day streak", or why nothing changed
  (already done, a past day — the server refuses those anyway —, archived,
  offline). Done *opens* the app on purpose: in expo-notifications 0.29 a
  button press reaches JS only while the process is alive, and
  `expo-task-manager`'s background task covers data-only pushes, not button
  taps — so a background-only Done would be a dead button whenever Android
  has killed the app. Pushes need the agent redeployed.
- **30.3** Rich content: a picture on the brief (weather / cover art) via
  expo-notifications rich content — needs the Expo SDK upgrade.
- **30.4** Grouping: several reminders at once collapse under one summary.

### ⬜ Phase 23 — Context-aware proactivity · *next*
**Goal: the right message at the right moment, and it learns which ones you
wanted.**
- **23.1 Pre-event briefings.** 60–90 min before a calendar event, look up
  what changes it: weather at the event's `location` (Open-Meteo, keyless;
  add its air-quality endpoint too), the live score when the event is a match,
  recent news on a company or person named in the title. One card, only when
  something material turned up.
- **23.2 The feedback loop.** "Useful / Not for me / Less of this" on every
  proactive card and chat kicker. A "not for me" is a negative signal on the
  topic (the profile gains negative weights) and lowers that signal type's
  urgency; acceptance rate per signal type becomes the Pulse's `value`
  prior instead of a constant. This is what makes 22's taste learnable.
- **23.3 "What I think you're into".** A Settings panel over
  `interest_profile` (RLS already lets the owner read and delete): see the
  weights, delete, pin, or mute a topic. Inference you cannot correct is
  surveillance; inference you can is a feature.
- **23.4 Digest mode.** Low-urgency discoveries batch into one evening
  digest instead of separate messages once the day's budget is half spent.
- **23.5 Android parity** for the media card, proactive kicker and feedback
  buttons (the WebView shell gets most of it free).

### ⬜ Phase 24 — Recall: semantic memory over everything
**Goal: "what have I read about attention, and what did I say about it?"
answered from your own data.** Absorbs Phase 14.3 and 17.3.
- **24.1** `pgvector` (free on Supabase) embeddings for notes, highlights,
  extracted book pages, episodic summaries and email insights; a free
  embedding model (Gemini's free tier, or a local one on the laptop node).
- **24.2** One `recall` capability: hybrid keyword + vector search across
  every corner, results as source cards that link back into the reader.
- **24.3** The interest profile and Pulse read it too: a discovery can say
  "this connects to the chapter you highlighted on Tuesday".

### ⬜ Phase 25 — Voice and vision
**Goal: talk to it while walking; show it things.**
- **25.1** Push-to-talk in chat (Web Speech API on the web, the OS
  recogniser on Android; no paid STT), and read-aloud replies (browser TTS).
- **25.2** Image in: a photo of a book cover adds it to the library; a
  screenshot of a fixture list becomes calendar events; a whiteboard becomes
  a note. Gemini Flash Lite handles images on the free tier.
- **25.3** A spoken morning brief — the 22.5 brief, read out on request.

### ⬜ Phase 26 — Hands: two-way connectors, under approval
**Goal: it can do the errand, not just describe it.** Every outward action
stays on the existing `outward` tier — parked for approval.
- **26.1** Google Calendar two-way sync (render already holds Google OAuth).
- **26.2** Watchlist from `search_media`: "add to my watchlist", reminders
  when a followed show's new season lands (TMDB `on_the_air`).
- **26.3** Follow a team properly: when a fixture is announced, offer to add
  it to the calendar with the correct local kickoff (API-Sports / TheSportsDB
  data, `time_unknown` respected).
- **26.4** Drafted replies for action-needed email, one tap to approve.

### ⬜ Phase 27 — Prove it: evals, quality and cost
**Goal: know, not hope, that each change made it better.**
- **27.1** A replay harness: anonymised real turns re-run nightly against
  the live model; routing, tool choice and grounding scored (12.2 made
  automatic).
- **27.2** Grounding check on every reply that cites: each claimed source
  must exist in the turn's tool results (the blocks already prove which do).
- **27.3** A provider health and quota readout from `research_usage`
  (calls/day vs each free tier, failover rate per provider, empty rate) in
  Settings, with a warning before a quota runs out rather than after.
- **27.4** A proactive scorecard from `interventions` + 23.2 feedback: sent,
  suppressed and why, and the acceptance rate per signal.

---

## 5. Why this order

```
11 clock ✅ ──▶ 13 phone ──▶ 14 read ──┐
   │                                   ├──▶ 17 seam ──▶ 18 last
   └──▶ 12 agent ground ──▶ 15 run ────┤
                             16 companion ─┘
```

- **11 before everything** — a companion that cannot reach you is a database.
  Done: the clock is on the phone and the laptop now.
- **12 before 14–16** — those are mostly new skills, and untested skills
  accumulate silently. This is why 12 came before 13 and 16 even though they
  are more fun: Phase 7 added a code path that sends real email to real people.
  Now done — the skills run under test (12.1), routing is guarded against
  regression (12.2), and the pure logic has its unit tests (12.4).
- **13 before the corners** — build each on the surface you will actually use,
  or you will do the work twice.
- **17 last by necessity** — you cannot connect corners that do not exist.

---

## 6. Standing risks

- **Render free sleeps.** Phase 11 removed the dependency: the clock no longer
  needs it awake. What remains is a ~30s cold start on the first screen after
  a quiet period, and a sync that only runs when something asks for it.
- **The quick-tunnel URL is ephemeral.** Already handled by `node_status`
  discovery — read it per run, never cache across runs.
- **Free research tiers move, and only a live call finds out.** Four defects
  that typechecks and unit tests could never have caught, all found by
  actually calling things:
  1. **The reasoning-token trap.** `gpt-oss-120b` spends `max_tokens` on
     thinking, so the planner's 700-token ceiling truncated its JSON
     mid-sentence on *every* call — silently, with no error. Fixed with
     `reasoning_effort: 'low'` and wider ceilings. Suspect this first if a
     structured-output call starts returning nothing.
  2. **TheSportsDB names national teams by sport.** `searchteams?t=India`
     returns the *football* team; the cricket side is "India Cricket". Asking
     for India's fixtures returned nothing at all until the lookup retried
     with the sport appended.
  3. **Its old `3` key is permanently disabled** (403 with a message saying
     so). The public test key is now `123`.
  4. **GDELT throttles to one request per five seconds** and answers a
     violation with a 429 that takes ten seconds to arrive — which reads as a
     timeout. It is now last in the news chain behind `rss`.
- **A fixed provider still serves its old answer.** The research cache is
  keyed by the question, not the code, so after fixing a provider the stale
  result stands for up to `RESEARCH_CACHE_TTL_MINUTES` (default 3h). Set it
  to `0` while debugging.
- **Get a Guardian key.** Free, instant, ~12,000 calls/day. Without it news
  falls to RSS feeds you nominate, or to GDELT, which is unreliable.
- **Groq model availability shifts** (`llama-3.3-70b-versatile` already
  vanished once). `ASSISTANT_MODEL` is env-configurable for exactly this.
- **Groq's free tier is rate-limited.** The brief degrades to its plain form
  on any model failure, and an email summary simply waits for the next pass.
- **Gmail's 7-day Testing-mode trap.** An unverified OAuth app disconnects the
  mailbox weekly, and the only symptom is mail quietly going stale. No code
  can work around it.
- **The recurrence maths exists twice** — once per backend, because they are
  separate npm projects. Change one, change both. The habit engine is the
  same story, three copies (shared + both backends), drift-tested.
- **Database size is the only thing that grows forever.** Phase 18.1. Email
  metadata and `email_insights` now grow too, though bodies are never stored.
- **Migrations must be applied by hand** whenever they are added — a commit
  does not run them. `0005`–`0013` are the current set. Phase 19 needs
  `0012_agent_core.sql` (`agent_plans`, `agent_plan_steps`,
  `assistant_settings.effort_mode`); until it is applied the agent core still
  runs, but plans do not persist and the effort mode reads as Default. Phase 20
  needs `0013_research.sql` (`research_cache`, `research_usage`); until it is
  applied research still works, but nothing is cached and no usage is counted,
  which on free tiers is the difference between 200 requests a day being
  plenty and not. Phase 16 needs three:
  `0009_commitments.sql` (since dropped by `0024`), `0010_narrative_memory.sql` (the weekly
  narrative), and `0011_companion.sql` (episodic memory, the Pulse's
  `interventions` ledger, and attention threads). The `remember`/`forget` facts
  use `assistant_memory` from 0001, so those work even before the rest land.
- **Local dev agent connection.** The web app discovers the laptop through
  `node_status`, which is empty with no Cloudflare tunnel, so in `vite dev` a
  blank `VITE_AGENT_URL` now auto-targets `http://localhost:8787/api/v1`
  (`frontend/src/lib/client.ts`, DEV-only). Production builds are unaffected
  and still discover through render.


## Reliability review branch (2026-12-24)

See [RELIABILITY_REVIEW.md](RELIABILITY_REVIEW.md) for the staged accuracy, notification control/delivery and capability changes, safety contract, model/cost assessment, tests and outstanding deployment gates. These changes are proposed; no production migration, merge or deployment has been performed.

### MyPro three-phase mobile upgrade (Dec 2026)
- Phase 1 — scheduler: server push, validation, transactional writes, run journal and form fixes implemented; staging/hosted SQL and physical phone are separate release gates. See [verification](UPGRADE_PHASE_1.md).
- Phase 2 — player & notes: compact transport and separate Notes tab, drag-only preview/undo, protected gestures, replay, locked note timestamps, search/edit/delete/undo and saved drafts. Offline note changes use the existing outbox. Automated web tests passed; real media and phone gestures remain a release check.
- Phase 3 — mobile look and motion: [screen/state inventory, checklist, and verification](UPGRADE_PHASE_3.md). Solid surfaces, shared motion, page/nav transitions, player grip/mini expansion, list movement, counts and progress, and actual 390px browser screenshots. Physical-device performance and exhaustive nested-state coverage remain release checks.

### Health episode repair (0040)
- One card/episode, end-date lock, prefilled append workflow, confirmed reopen, ordered timeline, recovery and typo correction. No original rows or child records are discarded.
- Review preview, manually apply self-contained 0040, and verify app deployment. Optional separate backup; atomic data preservation is enforced by the migration. See [HEALTH_EPISODES.md](HEALTH_EPISODES.md).

### Offline podcasts (feature branch, awaiting device and deployment verification)
RSS publisher-only downloads stored on device; separate audio and YouTube clocks; timestamp-source metadata on annotations, one-tap capture, deliberate seek, 15s mini controls, sleep timer and wide artwork. See `docs/PODCAST_OFFLINE.md` for verified source configuration, migration and Android acceptance checklist. No audio storage in Supabase.

### Health lifecycle repair (0044)

- Replace the recovery lock with unrestricted corrections, independent episode title, backdated updates, recovery notes, explicit reopen and linked recurrences. Add recoverable deletion and durable trash, medication course metadata, searchable history, account-local dates and sheet/keyboard handling.
- Migration 0044 creates and verifies a durable private backup before additive changes. Production migration/deployment and physical Android smoke check are pending; see [HEALTH_EPISODES.md](HEALTH_EPISODES.md).

### Native notification presentation (Option C, feature branch)
- Native Expo presentation is decorated after construction, preserving delivery identifiers, queue, receipts, and taps; category accents, icons, channels, private public versions, IOU cards, real weekly habit progress, and browser fallback artwork.
- Wording is factual and concise; the IOU's stored validation body remains unchanged. Account privacy suppresses amounts before the push payload is created.
- Background scheduler snooze reuses the existing Expo alarm store. Ledger snooze is signed and idempotent; apply migration 0046 and then enable `NOTIFICATION_LEDGER_SNOOZE_ENABLED=true` on the agent. Review/settlement remains in Ledger.
- Release gates: migration verification, APK build, real phone (closed app & locked screen), and push/receipt/duplicate regression checks. No deployment or main merge yet.

### Ledger Daybook (0047)
- Implemented calendar-first history, filterable Activity, analytical Reports, Categories, receipt details and person-wise IOUs on the Ledger branch; home visuals retained. Additive transfer/classification migration with verified original-row snapshot. Production backup, migration and release remain gated; see [LEDGER.md](LEDGER.md).

### Calendar picker — custom reminder times
Implemented on the reminder-picker branch: shared themed date, clock and
reminder sheets for Calendar Quick Add and Edit; preset/relative/exact
choices, live validation, daily/weekly/monthly relative reminders, and
migration 0048 durable queue scheduling. Production deployment and real
registered-device delivery verification remain pending.

### Offline-first foundation — Phases 2–5 (review branch)
Account-scoped snapshots, transactional IndexedDB queue and crash-safe journal,
versioned calendar (0049) and schedule (0050) receipts, explicit dated habit
completion and safe metadata edits, incremental Reader saves, optional encrypted
Ledger/Health working caches, and explicit native draft alarm ownership handoff.
Real Chromium, disposable PostgreSQL-engine tests, automated suites and builds
pass. Physical Android, production migration and broader unsupported edits remain
release boundaries, not certified. See [verification handoff](OFFLINE_PHASES_2_5_PROGRESS.md).

### Offline_maker reliability follow-up (2027-01-02)
Separate offline-first roadmap: [Offline_maker](../Offline_maker.md). Re-audit and reliability fixes are on an isolated local branch; see [verification report](OFFLINE_REAUDIT_2027_01_02.md). The optional local LLM is at the [Phase 6 preflight gate](OFFLINE_PHASE_6_PREFLIGHT.md); real device benchmark and remaining offline release gates are mandatory before integration.

### Offline_maker Phase 6 — Android on-device AI (implementation candidate)
Owner authorized integrating after running Gemma 4 E2B in Gallery. Optional
model catalog/download/select/remove and restricted native Reader/Habit Coach
implemented locally; [evidence and gates](OFFLINE_PHASE_6_IMPLEMENTATION.md).
APK/runtime and physical acceptance pending, no production merge authorized.

### Offline Revise extension (owner-authorized)
Implement device-generated revision versions in the existing Revise screen,
using cached marks/pages, previous matching section outputs and word caps.
Durable outbox upload to immutable owner-scoped history (0052), exact receipt,
independent cloud version. [Details and gates](OFFLINE_REVISION_IMPLEMENTATION.md).
APK and migration execution remain pending; implementation candidate only.

**2 January 2027 follow-up:** see [offline AI and storage implementation review](OFFLINE_AI_STORAGE_2027_01_02.md) for new changes, tested browser/SQL cases, and explicit remaining release gates.

- Expanded Android model catalog and verification: [LOCAL_AI_CATALOG_2027_01_02.md](LOCAL_AI_CATALOG_2027_01_02.md).

- Settings, local AI, storage and Reader motion redesign: [review and verification](UI_MOTION_REDESIGN_2027_01_02.md).

- Offline revision reliability, contextual marks-first generation, Settings Back and glow/indicator follow-up: [implementation and physical acceptance gates](OFFLINE_REVISION_RELIABILITY_2027_01_02.md).
