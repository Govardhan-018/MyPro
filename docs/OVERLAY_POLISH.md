# Reader, Health sheet and quote restoration — 24 Dec 2026

Frontend-only follow-up to Health episodes (0040). **No new migration.** No live
account or health data was used during verification.

## Root causes observed before editing

- **Reader:** The transition had already finished (computed root opacity 1,
  transform none). The root and canvas actually used the translucent
  `--accent-soft` surface (white at alpha 0.14 in the color-mode fixture).
  Dark paper was transparent and sepia had alpha 0.92. The app header and tab
  bar remained visible, body overflow was visible, and at 390×844 the canvas
  continued to y=844 while the floating control started at y=774. This was
  not a stuck animation. The reader now lives in an opaque isolated portal,
  hides/inerts the app shell and locks/restores its scrolling. The shell is
  never faded or scaled; only the inner content fades once painted. A
  separate reserved control region protects the text. Settings stay in the
  reader modal's stacking context. Close is immediate, even during opening.
- **Health:** The original opened the complete timeline with all medication
  rows in the initial React commit, then ran the generic CSS slide and the
  global WAAPI card morph on the same dialog (two animations observed).
  A clip-path reveal added another paint-heavy effect. The replacement
  animates sheet transform and scrim opacity only, with a single owner,
  no blur, stable sheet height, interruptible slide/drag/exit and reduced
  motion. One update + medication group is committed per post-open task,
  existing groups are memoized, and offscreen medicine cards skip painting.
  The previous Health episode operations and validation are unchanged.
- **Quote:** The Phase 3 flat-surface pass replaced the earlier quote card's
  background and label with solid neutral/accent styling. Restored pink
  preset from Git commit `9f6933cbfb1cbc509d5277e6314f1a90d54a87c7`: pink
  and indigo radial layers over #0d0810, #f5a9cf label and the top texture.
  The historical source actually had a faint white border; a matching
  pink-to-indigo gradient border implements the explicit requested
  exception. Quote rotation is retained, with the pink preset fixed.

Decorative treatments outside approved surfaces are neutral/flat; allowed
active tab/chat button, logo, playing artwork/play, and reward check
accents use the current theme color. Reward glow is an opacity-only
700ms pulse. The quote retains its historical independent palette.

## 390 × 844 browser verification with 4× CPU slowdown

Playwright / mobile Chromium, DPR 1, touch emulation, locally mocked API and
an original reading sample. The stress fixture contains 18 timeline updates,
12 medicine rows per update (216 total). Five trials for each action on both
versions, 550 ms rAF sampling from the click, no screenshots during timed
runs; wait for all updates and settle before closing. The development build
includes React StrictMode overhead. Frame intervals are main-thread rAF
measurements, not device GPU/display FPS. Timings vary between runs.

| Metric | Before open | After open | Before close | After close |
|---|---:|---:|---:|---:|
| Median frame interval (ms) | 100.4 | 16.85 | 16.7 | 16.7 |
| p95 frame interval (ms) | 699.6 | 58.3 | 22.4 | 32.2 |
| Worst frame interval (ms) | 699.6 | 100.7 | 63.5 | 173.5 |
| Median click to first rAF (ms) | 453.2 | 72.4 | 48.7 | 29.4 |
| Median layout time (ms) | 76.48 | 17.16 | 0.10 | 2.57 |
| Median scripting time (ms) | 450.58 | 204.18 | 55.81 | 99.47 |
| Intervals >33.4 ms / samples | 9/16 | 19/128 | 5/164 | 7/153 |

Closing previously removed the panel immediately, rather than animating the
exit. Its new median stays ~16.7 ms; p95 and worst interval are worse in this
stress sample and the 173.5 ms outlier is not concealed. The new exit and
touch drag actually animate. At 4×, touch drag + dismiss: median 16.7 ms,
p95 50 ms, max 66.7 ms, 3/33 intervals >33.4 ms (no old drag affordance to
compare). Two additional after-only touch checks had p95 16.8 and 16.7 ms, respectively; close timings varied too. Opening first-rAF delay fell 84%, median layout 78%. The timeline
starts committing after the slide, so the visual shell is responsive even
if a very large episode takes longer to finish populating.

All three reader themes: dark/sepia/original yielded fully opaque RGB root,
canvas and page, root opacity 1, transform none, rect [0,0,390,844].
Header and bottom bar hidden; body overflow hidden. The canvas bottom
was y=768 and controls began y=776. Rapid close while opening, reopening
and scroll/chrome restoration verified. Also verified the portalled reader settings, continuous mode, monochrome and reduced motion. Existing 390px Health regression
test passed continuation, recovery, reopen confirmation, new update,
reduced motion, episode counts and maintenance retry.

Screenshots captured with the actual Health WAAPI slide paused at 100ms,
reader inner animation at 80ms, after open, mid-drag, during close, after
close, all themes and quote before/after. Timing runs are separate from
screenshots. Raw trial data and screenshots are delivered separately.

TypeScript check and all 304 frontend unit tests (33 suites) passed.
Reproduce the mobile fixture using `frontend/tests/overlay_mobile_check.py`
with `MYPRO_TEST_URL` pointing at a local Vite server and `CHROMIUM_PATH`
pointing to the installed Chromium executable. Optional `MYPRO_TEST_PHASE=before`
runs the old-version capture, without after-only assertions.

**Physical device limitation:** no physical Android/iOS handset, native
WebView or hardware GPU/display measurements, OEM gesture/nav bar, notches,
thermal throttling, low-memory behavior or live PDF retrieval tested.
