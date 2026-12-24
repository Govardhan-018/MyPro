# Phase 3 — screen, component and state inventory
Inventory recorded before implementation. Existing functionality, semantic status colors, artwork and reader paper modes remain.

| Screen / surface | Components and states to cover |
|---|---|
| Authentication | startup, welcome, sign-in/up, password reset, loading, invalid credentials, offline, session restoration |
| Today | header, date, quote, daily summary, agenda, habit preview, empty/loading/error, completion |
| Calendar | month deck, date selection, events, creation/edit/delete, reminder controls, loading/empty, swipe actions |
| Habits | cards, filters, habit details, progress, daily check, history, streak, reorder, sheet/edit/delete, reminders, skeleton/empty/error |
| Library | book/podcast/article cards, list/filter/search, add/edit/import, cover progress, offline download/sync, loading/empty/error |
| Reader | book-opening overlay/progress/error, reader controls, annotation/highlight/bookmark, search, reader settings, article dialog, completion |
| Podcast | mini and full player, playback/loading/error, video/audio, deliberate seek/undo, skip, replay, metadata editor, tabs, note drafts/search/edit/delete/undo |
| Knowledge | source cards, notes/highlights/bookmarks, revision, search/filter/sort, source detail, loading/empty/error, offline |
| Health | metrics, charts, rings, detail/history, wizard/log/edit, progress, no data/loading/error |
| Schedules | summary, tabs, active/history, form types/repeats/time, create/edit/delete, loading/empty/errors, running/uncertain/retry, notifications |
| Assistant | empty conversation/composer, messages, streaming, plans, tool results, approvals, watching, capabilities, history, errors |
| Settings | account, theme, integrations, device/notifications, offline/storage/sync, history, switches, disconnect/sign-out |
| Global | page navigation, drawer and indicator, header, notification panel/cards/toasts, sheets, dialogs, filter sheets, buttons/toggles, progress/skeletons/empty, reduced motion |

Motion should communicate a state change, not decorate static text. Continuous loading feedback is exempt from transition duration caps; reduced motion is static. Actual artwork/document/page content is not recolored.

## Implementation / checklist
- [x] Global solid UI surfaces, existing mono/Color Mode retained, single theme accent for primary controls; semantic severity and user-selected habit accents retained. The decorative Lottie loop and gradient logo are replaced by a wordmark and functional, solid assistant status icon. Reader paper modes and cover imagery are unchanged.
- [x] Global route transition: directional entrances and exits; existing finger-tracked horizontal navigation gesture; one sliding mobile indicator and drawer drag-click arbitration.
- [x] Today / Calendar: shared page entrance, agenda and quote presentation, existing calendar deck, event/modal feedback.
- [x] Habits: existing axis-locked completion swipe and completion feedback; list-entry and surviving-row displacement, sheet and empty/loading feedback.
- [x] Library / Knowledge: list reveals, movement when rows change, card-to-detail transform for recognized targets, knowledge note-row swipe to open edit, animated record counts, existing filters and source controls.
- [x] Reader: solid chrome and overlays; shared dialog/press/loading motion. Preserved actual PDF content and reader modes.
- [x] Player: expansion from mini bar; header-grip-only drag down to minimize; existing explicit close; transport icon change and skip rotation; tab indicator; note edit swipe, list changes and undo toast.
- [x] Health: actual ongoing/ended record counts, animated proportional status bars, details and wizard.
- [x] Schedules: summary count-up, row insert/FLIP position changes and swipe to reveal/edit, validation shake, success check, form safe viewport with sticky actions.
- [x] Assistant: functional identity instead of sparkle/glow and looping decorative animation; preserved message/streaming/approval states and existing chat motion.
- [x] Settings: theme, switch/press feedback, shared panel/dialog and navigation; all settings data unchanged.
- [x] Shared motion primitives: 150/200/280ms and 700ms reward, reduced-motion support, no animation-dependent data mutation, sheet grip-only drag, progress/ring draw and shorter confetti.

Not a claim of pixel-perfect universal coverage: older one-off CSS and some nested reader, assistant-tool and calendar states still use their previous motion. Shared-element transition is a best-effort transform for recognized card/detail targets, not a universal morph across all routes. List movement does not create a new manual reorder feature; deletion of an item moves its survivors smoothly, but not every removed item has its own exit animation. Note/knowledge swipes open edit instead of doing destructive deletes; schedule swipe reveals actions or opens edit. Actual Android frame rate, WebView behavior, keyboard safe area, and full accessibility review remain open.

## Verification
- Frontend TypeScript and production Vite build pass; 300/300 Vitest tests across 33 files (including shared duration, swipe-axis and reduced-motion tests). Existing Lottie vendor eval build warning is not a failure.
- Actual 390×844 CSS-pixel Chromium, mobile emulation, synthetic fixture (no live account, credentials, network media or DB writes). All nine top-level destinations rendered with document width 390, plus player and Notes. At the schedule footer, button y=678–724, nav begins y=747; AI message stays one line. Player controls visible in viewport; Notes pinned transport; grip drag minimized and reopen passed. The mock YouTube player produced no actual audio. Screenshots demonstrate layout, not locked-phone delivery or device performance.
- Reproduce: in frontend run Vite with `VITE_API_URL=http://127.0.0.1:8451/api/v1 PORT=8451`. In the same machine run `CHROMIUM_PATH=/path/to/chromium MYPRO_SCREENSHOTS=/tmp/mypro-shots python tests/mobile_visual_check.py` (Python Playwright). Requests outside the fixture host are blocked.
- No production deployment. Phase 1 database migration and hosted services remain release gates.
