# MyPro — Session Handoff

What the most recent session changed. `docs/PHASES.md` is the durable plan,
`docs/BACKEND_PLAN.md` the architecture contract; this file is the volatile
"what just happened". Read `AGENTS.md` too.

## Latest session — Phase 22 and the first live fixes (2026-11-29)

**Built** (PHASES §22): the news waterfall (Currents → NewsAPI → … → Google
News RSS), API-Sports and TMDB providers, `search_media`, the inferred
interest profile (`0026`), and the upgraded Pulse (discovery + morning brief,
chat **and** notification card, dispatch log). Both backends moved to zod 4
(`npm audit` clean); render's PATCH schemas use `patchOf()` because zod 4
applies defaults inside `.partial()`.

**Fixed after the first day on the phone** (`test/live-failures.test.ts`):

| Symptom | Cause | Fix |
|---|---|---|
| "Every weather provider failed" (Jayanagar) | Open-Meteo 429 on Render's shared IP; it was the only provider | `wttr` provider as second tier; Open-Meteo geocodes cached 7 days and prefer `DEFAULT_NEWS_COUNTRY` |
| "Couldn't find" above football news cards | No fixtures (API-Sports suspended); model ignored the news; a fixtures *throw* skipped the news entirely | Skill answers from news on either path with an explicit `answer_from: 'news'` note; news is filtered to the sport (`mustMention`), and an off-topic tier fails over |
| Kannada movie answered from Wikipedia | `search_media` could not browse by language | TMDB `discover` mode (latest / popular / upcoming × language); routing vocabulary; system prompt points films at `search_media` |
| Receipt card showed model steering ("Do not retry this turn…") | One error string for two audiences | `skills/receipt-text.ts`: the model keeps the full text, the card gets one plain line and a plain title |

**Efficient API use** (RESEARCH_PROVIDERS § Not making requests that cannot
help): circuit breaker, daily quotas with a user reserve, single-flight,
negative cache, normalised cache keys, no politeness gap for keyed APIs.
Measured live: a suspended API-Sports is called once, then skipped at 0 ms;
the same news topic from chat and Pulse is one request.

**Cleanup:** removed the stale `frontend/pnpm-lock.yaml` (the workspace root
lockfile is the only one pnpm reads); README brought up to date.

**Open items for the owner**
- API-Sports answered "account suspended" during testing — check its
  dashboard. Until then football goes TheSportsDB → news.
- Web search is Wikipedia-only until a free Brave or Tavily key is set.
- `0026` must be applied (done by the owner on 2026-11-29).
