# Reading-note latency and recovery

## Scope and trace

1. `frontend/src/App.tsx` (`RevisionScreen`) -> `frontend/src/lib/useRevision.ts` -> `shared/src/api.ts` (GET status and POST with optional force, agent discovery/auth).
2. `backend-local/src/assistant/assistant.controller.ts` -> `RevisionService.generate`. Reads the revision, source, annotations, bookmarks and reading position; claims one job atomically through `claim_library_revision_generation` (0031). The HTTP acknowledgement is detached from the background work.
3. `RevisionService.units/bookUnits` reads the last saved note plus new source material. The server uses synced extracted JSON from the private `pdf-text` bucket (signed URL); device OCR is not run in this pipeline. The JSON is a whole-document object, so the network fetch is still whole-file for a nonempty page delta, but only the selected pages enter prompts. No-new-page refresh skips this fetch. Replaced extraction, changed/deleted previously-used annotations/bookmarks, format mismatch or a reading rewind requires a full rebuild to avoid retaining incorrect material.
4. `revision-composer.ts` packs paragraph/sentence/word-safe parts. Every request's conservative UTF-8 token estimate plus reserve and safety allowance must be <=7,000. It writes independent essay sections with preceding source context, preserves order and checkpoints each successful section. Previous note gets a word allocation proportional to previously covered pages when separate sections are needed.
5. `llm.service.ts`, `gemini.provider.ts`: provider selected by REVISION_MODEL/REVISION_FALLBACK_MODEL (deployment defaults Cohere then Groq); note calls use bounded shared concurrency (2, configurable 1–4), 20s configurable wire timeout, no SDK automatic retries for note calls, at most two transient attempts per model, immediate fallback on rate limit/timeout, 60s cooldown for throttled models. Logs include model, attempt, elapsed, estimated input/budget, provider usage when returned, status and retry delay. Actual service quotas must be checked using production telemetry.
6. `library_revisions.generation_state` stores fingerprint, ordered section slots, phase and completed count; a 25-second lease heartbeat keeps a living worker fenced. Completed cache is keyed by complete source/prompt hash, persisted in existing `source_manifest`. No schema change. A worker lost for 120s becomes retryable through compare-and-set and the existing claim RPC. Server process restarts do not auto-resume — user Retry reclaims a compatible persisted checkpoint. Legacy algorithm checkpoints are incompatible; the old successful note is preserved.
7. Candidate is staged in pending_content, read back and hashed, then promoted with the lease/fingerprint guard and read back again. Failed promotion leaves the old note and all completed sections; retry resumes saving. UI shows real stage/count, polls at 1.5s, bounds each revision request, and never posts blindly after a lost acknowledgement. Closing the app does not cancel an acknowledged server job.

## Measurements

Timing regression fixture uses synthetic reading material, 30 ms artificial model latency and 4 ms artificial checkpoint/storage latency. These are measured local wall-clock and cumulative stage times, **not** production model latency. Baseline recorded before algorithm changes; rerun with `REVISION_BENCH_LOG=/tmp/reading-times.jsonl npm test -- --run test/revision-timing.test.ts` from backend-local.

| Synthetic pages | Before model calls | After model calls | Before elapsed ms | After elapsed ms |
|---:|---:|---:|---:|---:|
| 10 | 5 | 3 | 189 | 121 |
| 77 | 39 | 20 | 1403 | 446 |
| 300 | 149 | 75 | 5273 | 1602 |

Model/checkpoint cumulative time before: 152/24, 1189/175, 4540/662 ms. After: 104/28, 639/131, 2343/386 ms (model time overlaps). Synthetic incremental 59-to-77 coverage: 6 model calls, 134 ms wall clock, 182 ms summed model, 39 ms checkpoint, 8 ms chunking, 0 ms merge. No-change opening: zero calls (regenerate explicitly can reword the saved note).

Actual former cost: N source calls and N-1 separate transition calls, all sequential; explicit force also restarted from page 1. Retry layers could repeat provider work. The change eliminates per-join calls, uses previous note + new pages and bounds parallel operations. It preserves the essay prose prompt and request token allowance; no destructive word truncation.

## Validation and release limits

- Backend composer/service/provider/source tests cover first generation, incremental range, no new pages, failed save/resume, out-of-order checkpoint slots, same-prompt cache, 7k cap, double submission, stale job, 429 and timeout fallback, and long sources.
- Frontend hook tests cover progress, previous-note retention, reconnect, timeout, repeated tap and reopen while running.
- No production database writes/migrations were performed. Live provider credentials/Render logs and device UI were unavailable for a controlled before/after run. The under-30-second target needs live testing, especially on six-chunk updates, and qualitative review of real prose. A single active generation survives closing the app; a server restart requires Retry, and very long jobs can require retry with a fresh auth token.
- A progress banner appears immediately; confirmed progress depends on DB/network/agent availability. The provider quotas and actual response times determine whether two concurrent calls are sustainable.
