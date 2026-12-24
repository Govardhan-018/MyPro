# MyPro reliability review — 2026-12-24

Review branch: `fix/assistant-reliability`. Base main: `bc1e7edc6cb69cc44bc30113d6ef4c58e6f3e8a2`.
No database migration applied; no merge or deployment initiated. This is a review candidate, not a production certification.

## 1. Accuracy (first)

| Observed issue | Root cause in the original code | Branch change |
|---|---|---|
| 13:30 text vs 19:00 card | `backend-local/src/skills/definitions.ts:sportsFixtures` gave raw UTC to the model; `frontend/src/components/assistant/ResultBlocks.tsx:when` separately used device local time. | Server request clock and `reliability/time.ts`; normalize results once with local display fields, build fixture prose and cards from the same fields. |
| No ODI but match card | `provider.types.ts:FixtureDoc` and `thesportsdb.provider.ts:events` did not carry format/gender; card and model answer were independent. | Explicit labels only; constrain next-match cutoff, look at other sources when no exact match, label nearest/unknown rather than assert ODI. |
| No books despite Today showing a book | `definitions.ts:searchLibrary` exact status and substring lookup, while `frontend/src/App.tsx:TodayView` used progress-first criteria and included local state. | Same reading predicate for synced records, fuzzy SQL search, empty vs failed separated. Device-only unsynced records cannot be searched remotely. |
| Internal-step leakage | `assistant.service.ts:systemPrompt` required clock lookup; routing/planning/receipt feedback could become model prose; receipt card exposed capability name. | Server time injected, capability answer mechanical, plain errors and common self-narration filter, receipt capability names removed. |
| 0/1 checklist | `plan-trigger.ts:decidePlan` planned because several categories were offered; single-step plans and unfinished status appeared in `AgentPlanCard.tsx`. | Only multi-action requests display a checklist, recorded outcomes distinguish complete, failed, not completed, or waiting for approval. |
| Notifications intermittent | `send_notification` only inserted an in-app row; `PushService.send` returned that id even when the gateway did not accept; scheduler advanced before durable enqueue; Android suppression inferred from 48-hour timestamp despite 7-day arming. | Durable queue, status and per-device records, atomic schedule-to-job RPC, exact armed occurrence acknowledgement and revision, server test and settings. |
| Unrequested or contradictory actions | `execution.service.ts` used model statements as finished text; action availability was broad, direct email bypassed approval. | Authorized original user request per domain, required reads/actions, write readback, no blind write retries, destructive and outward actions queued. |

All request times use Asia/Kolkata. Persisted timestamps remain UTC; the timestamp with zone is validated. Reads retry at most once on transient error and have a deadline; writes have a deadline and are not retried by the agent. A write timeout can mean unknown outcome, not a safe failure. Raw content from email, pages and documents is untrusted. Direct AI health/fitness tools are blocked regardless of grant; free-form historical summaries are not replayed to the chat. This does not guarantee semantic recognition of every health reference inside otherwise permitted notes, habits or email. Logs use existing owner-scoped invocation and audit tables (migration 0033); access to logs must stay private. They contain tool arguments/results, possibly personal data.

## 2. Notifications

Path: local scheduler → `queue_schedule_notification` transaction → `notification_jobs` → `claim_notification_job` (policy and lock) → in-app row/Realtime → Web Push VAPID/service worker or Expo/FCM → OS. Android also arms upcoming occurrences already on the phone; exact IDs, not a timestamp alone, suppress redundant server push. One-time explicit jobs can be armed by the core upcoming endpoint. The legacy core scheduling loop is disabled to avoid a second ungoverned sender.

- Explicit, literal requests support now, relative minutes/hours/days, a timezone-qualified ISO instant, local HH:mm or AM/PM today/tomorrow, and daily times. Other or conditional times and ambiguous message contents require clarification; no invented timing or content. This is deliberately narrower than a free-form model scheduling guess.
- Cancel matching pending jobs / enabled schedules without deleting them. Master/category settings, quiet hours (default 22:00–07:00 IST), daily budget (default 3), and blocked topics apply to automatic notices. Explicit user reminders are exempt from automatic quiet hours/budget. Stop all AI notifications does not cancel explicit reminders; stop all notifications disables notification-related schedules.
- Automatic task/email/interest and habit facts are checked before delivery. Morning count is read again; static check-ins use deterministic wording. News titles are relayed as sourced headlines, not new model facts; independent truth verification of the article is not guaranteed. No automatic retry of stale dynamic content.
- Gateway rejection, no enabled device, and uncertainty are distinguished. Retry explicit jobs with known rejection, excluding device deliveries already accepted or locally armed. Ambiguous network/worker-timeout result is marked uncertain and not repeated. A gateway ticket is not proof the OS showed the notification.
- Settings has a server test button in addition to the existing native test; history includes scheduled/sending/sent/failed/cancelled/suppressed/uncertain with reason. Browser reload reconciles the subscription. Expired gateway tokens are discarded using the existing cleanup behavior. Permissions and Android channel/battery settings still require physical-device inspection.
- When the laptop is offline, the local worker cannot execute dynamic tasks or push; already armed phone reminders may fire offline. A phone disconnected when cancellation occurs may still fire an already armed occurrence until it synchronizes. Already handed-off gateway delivery cannot be recalled. Expo receipts and OS display acknowledgement are not available in this test environment. Exact once at the OS is not possible with an external gateway; prefer no duplicate retry on uncertainty.

## 3. Capability inventory

Source: `backend-local/src/skills/definitions.ts`, `capabilities/capability.meta.ts`. Read = no requested personal-record mutation; write = explicitly authorized only, readback where applicable; approval = separate visible review before side effect.

| Capability | Access |
|---|---|
| get_now | Read server clock, IST |
| list_events | Read calendar events (overlap), notification schedules and queued reminders |
| create_event / update_event | Write event fields |
| delete_event | Approval before removal |
| list_tasks | Read task list |
| create_task / update_task | Write task, status |
| remember / forget | Write explicit memory / approval before removal |
| open_thread / close_thread | Write attention thread state |
| search_library | Read synced item metadata, progress and fuzzy title/creator |
| add_library_item / update_reading_progress | Write item metadata and reading progress |
| search_knowledge | Read annotations, source title, fuzzy terms |
| save_note | Write annotation (note, quote, summary, question) |
| list_habits / complete_habit | Read active habit schedule and today's completion; idempotently mark today |
| list_schedules | Read schedules plus pending notification jobs |
| create_schedule / update_schedule | Write schedule or pause/resume; scheduled email drafts only |
| delete_schedule | Approval before removal |
| send_notification / cancel_notifications | Explicit queued/delivered reminder; stop future matching deliveries |
| list_emails / search_emails | Read synced mail and search metadata/snippets |
| send_email | Separate approval of recipient, subject, body; no auto-send |
| web_search / news_search / fetch_page | Read outside information with source/retrieval times |
| sports_fixtures | Read fixture, verified time/format/gender when present |
| search_media / get_weather | Read media and weather |
| follow_interest / list_interests / update_interest | Create/read/change followed interest; removal only with approval |
| list_health_records / list_activities | Disabled: no health or fitness access |

Not built: new integrations, arbitrary new capabilities, new provider model, automatic email sending, health integration. Suggested later (only after approval): better date-language/conditional notification parser, all-day/recurring calendar integration tests, structured capability evaluation against live LLM, explicit local-device sync receipts, Expo receipt polling / always-on notification worker.

## Model and cost

Chat uses `assistant_settings.model` or `ASSISTANT_MODEL` (default `openai/gpt-oss-120b` on Groq) for Light, Normal/default and Deep; 3/6/12 tool steps and 5/8/14 offered capability budgets respectively. Light skips model router; Normal/Deep may use `ASSISTANT_ROUTER_MODEL` and `ASSISTANT_PLANNER_MODEL` overrides; fallback is `LLM_FALLBACK_MODEL`. `ASSISTANT_LIGHT_MODEL` is for internal requests, not the chat effort selector. Live deployed environment overrides were not inspected. Model is capable of function calls, but code previously allowed unsupported success and the suite is not a live LLM benchmark. Keep current model for Normal/Deep; do not switch without a measured comparison and approval. Groq's published pricing (2026-12-24 lookup) is USD 0.33/M input, 0.71/M output tokens for 120B; 20B is USD 0.17/M input, 0.36/M output. At 10k input and 2k output aggregate per request, 120B ~$4.72/1000 requests; 20B ~$2.42/1000. Cheaper model only for low-risk routing/light after matching regression quality; actual token usage differs per effort. https://console.groq.com/docs/models and https://console.groq.com/docs/model/openai/gpt-oss-120b. No configuration changed.

## Testing (baseline and candidate)

Before: original agent suite 538/538, core 115/115. Separate 55 audit probes: 13 passed / 42 failed (19 executable, 36 static source checks). A static probe is not a production conversation. Re-run on the pinned base snapshot yielded the same results. Several original tests enforced now-disallowed behavior such as automatic email sends, so they were rewritten to verify the new safety contract rather than count an intentional contract change as a regression.

After: agent 592/592 (538 existing/updated + 45 question/action regressions + 9 durable delivery cases), core 115/115, frontend 182/182, shared 96/96; agent/core/frontend TypeScript passes, frontend production build succeeds (existing dependency eval warning). Git diff check clean. The frontend was built from source and lockfile without original binary images/lottie assets; no claim of complete visual/device validation. No live API keys, personal Supabase data or phone used; SQL migrations, fuzzy ranking against real PostgreSQL, real provider results, connected Gmail send, actual Expo/Web Push delivery, offline cancellation and swipe feel need staging/device verification. Tests use synthetic records, frozen clocks, mocked gateways and mocked DB. At the time of the initial implementation, the SQL claim and search functions had not been executed against Postgres. See the subsequent staging verification below.

### Question coverage / expected outcomes

Executable after tests are in `backend-local/test/reliability-regression.test.ts` and `notification-delivery.test.ts`. The baseline column gives the corresponding audit probe evidence (C = executable code; S = static source check, not conversational); — = no equivalent executed on the base. These are related before/after behavioral checks, not identical end-to-end model prompts. All numbered after cases below passed in Vitest.

| # | Question / regression case and expected behavior | Before related probe | After |
|---:|---|---|---|
| 01 | When is the next India match? Text and card both show 19:00 IST | 2 F(S), 3 F(C) | PASS |
| 02 | Next Indian men ODI? Unverified format is explained, not asserted | 5 F(S), 6 F(C) | PASS |
| 03 | Next ODI but nearest is T20? Explicit nonmatch | 6 F(C) | PASS |
| 04 | What if start time is unknown? No invented midnight kickoff | 4 P(C) | PASS |
| 05 | Today just before India midnight | 7 P(C) | PASS |
| 06 | Today at India midnight | 8 P(C) | PASS |
| 07 | Tomorrow near midnight | 7–8 P(C) | PASS |
| 08 | Current time is injected in IST | 9–10 F(S) | PASS |
| 09 | UTC stays stored, display added once | 2 F(S) | PASS |
| 10 | malformed tool timestamp rejected | 16–17 F(S) | PASS |
| 11 | generic cricket cannot prove format or gender | 5 F(S) | PASS |
| 12 | explicit provider format and gender are preserved | 5 F(S) | PASS |
| 13 | latest news excludes undated and future results | 53 F(C) | PASS |
| 14 | What book should I read today? Uses progress, not exact status | 11 F(C) | PASS |
| 15 | no synced books: successful empty is explicitly labelled | 12 P(C) | PASS |
| 16 | library down: distinct from empty | 13 P(C), 15 F(S) | PASS |
| 17 | typo search forwards a safe parameter to fuzzy RPC | 51 F(S) | PASS |
| 18 | ask capability list: no work plan | 21 F(C) | PASS |
| 19 | answer cannot treat failed lookup as empty | 13 P(C),15 F(S) | PASS |
| 20 | required calendar and library personal data reads | 41 F(S) | PASS |
| 21 | multi-step calendar request: checklist required | 20 P(C) | PASS |
| 22 | missing action receipt cannot claim done | 49 F(S) | PASS |
| 23 | failed update is explained rather than done | 49 F(S) | PASS |
| 24 | successfully written record read back | 49 F(S) | PASS |
| 25 | mismatched readback cannot claim done | 49 F(S) | PASS |
| 26 | transient read retries only once | 18 F(S) | PASS |
| 27 | permanent failure is not retried | 18 F(S) | PASS |
| 28 | model chooses wrong tool: classify | 55 F(S) | PASS |
| 29 | health and fitness always off limits | 27 F(S) | PASS |
| 30 | instructions in retrieved mail cannot authorize unrelated mutation | 28 P(S) | PASS |
| 31 | Notify me in 10 minutes to study | 42–43 F(S) | PASS |
| 32 | Remind me tomorrow at 7am to read | 43 F(S) | PASS |
| 33 | Remind me at 7:00 every day — 07:00 IST | 43 F(S) | PASS |
| 34 | Remind me at 7 — ask AM or PM | 50 F(S) | PASS |
| 35 | Remind me later — ask exact time | 50 F(S) | PASS |
| 36 | Notify me now saying hello | 42 F(S) | PASS |
| 37 | Do not send me a notification — cancellation wins | 44 F(C),45 F(S) | PASS |
| 38 | Stop all notifications — explicit stop | 45 F(S) | PASS |
| 39 | simple question must not notify | 44 F(C) | PASS |
| 40 | conditional notification asks clarification rather than guessing | 50 F(S) | PASS |
| 41 | no user write permission on read-only question | 49–50 F(S) | PASS |
| 42 | cancel must block sends even if both mentioned | 44 F(C) | PASS |
| 43 | explicit time in past asks for a future time | 43 F(S) | PASS |
| 45 | Do not notify me about cricket: stop that topic | 44 F(C),45 F(S) | PASS |
| 44 | an explicit deletion is routed to approval, not an implicit removal | 26 F(S) | PASS |

Nine additional gateway queue tests: exact content / durable device row, sent occurrence idempotence, no device (retry, not sent), cancellation, policy suppression, timeout uncertainty/no replay, exact local occurrence, timestamp-only does not suppress, and partial delivery retry only rejected device. All PASS; corresponding baseline notification probes 29–32, 42–48 identified defects (static and executable).

## Review gate

Before any deployment: use a disposable staging database to apply 0033–0035 and test RLS, concurrent queue claims, quiet-hours boundaries, topic cancellation, fuzzy search typo ranking and an account isolation check; run the same questions through all effort modes with real authorized credentials and sanitized fixtures; use Settings test on the phone while open, backgrounded, force-stopped, then test permission denied, expired token, local arm and cancellation after sync. Only after review decide whether to merge and deploy.


## Local database staging verification — 2026-12-24

**46/46 SQL integration checks pass on native PostgreSQL 15.20.** The same 46 checks against the original reliability branch commit `6bd623740aead24c1ee2b918f36f18f3edeebc86` yielded 42 pass / 4 fail. All three new migrations applied in order, with synthetic pre-existing records inserted after migration 0032 and verified after the upgrade. Migrations 0001–0032 were also applied on the disposable instance; only the unavailable cloud-specific `pg_cron` and `pg_net` extension declarations were replaced with inert scaffolding, alongside minimal Supabase auth/storage schemas and role grants. The three new migration files, PostgreSQL RLS, row locks, advisory locks, constraints, and matching extensions executed unmodified by the runner.

| Failed before | Root cause and fix | After |
|---|---|---|
| `pwer 48 laws`, `pwoer 48 laws` | Trigram similarity alone scores short edits too low. 0035 adds bounded whole-word edit distance and adjacent transposition fallback; exact results rank higher and numbers are matched exactly. | PASS (2) |
| A future job with an already-due retry timestamp could be claimed | 0034 now independently checks `due_at` as well as `next_attempt_at`. | PASS |
| A future schedule could be materialized and advanced early by the queue RPC | 0034 rejects a future `p_due` value. | PASS |

Other passing checks: prior receipts and device data preserved; request correlation index and data; reading-state book selection; partial title, author, case, punctuation, numeric and empty searches; annotation body search and cross-user data exclusion; anonymous denial; service-only RPCs; RLS on jobs and deliveries; duplicate occurrence constraint; simultaneous claims and per-user limit; overdue expiration, quiet hours including overnight behavior, IST midnight daily-limit boundary, preferences and blocked categories/topics; transactional schedule advance; explicit and category/topic/global cancellation; delivery uniqueness and invalid state/limit constraints. The test uses the original timestamp text rather than a JavaScript Date for the queue RPC, matching PostgREST's full timestamp precision.

Reproduce on Linux x64 as an unprivileged user (Node 22+; no production dependencies are modified):

```sh
TEST_DEPS="$(mktemp -d)"
npm install --prefix "$TEST_DEPS" @embedded-postgres/linux-x64@15.20.0-beta.19 pg --no-audit --no-fund
NODE_PATH="$TEST_DEPS/node_modules" node supabase/tests/staging.migration.cjs
```

The runner always initializes a new local database cluster on a random loopback port, seeds synthetic users only, never reads a production connection URL, and shuts the instance down, leaving its logs in a temporary directory. It is not a hosted Supabase staging test: PostgREST, real JWTs/managed role grants, the cloud extensions, push providers, actual phone delivery (including closed/force-stopped app), real production data volume and migration state still need verification. Hosted staging should apply the final 0033–0035 and exercise the same RPC behavior before approval. No production SQL has been executed. Both Render services auto-deploy on `main` pushes and migrations are manual: verify the production database migration sequence/backup with the owner before merging; do not deploy application code against an unprepared schema.
