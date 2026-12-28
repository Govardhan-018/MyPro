# Library QA — 28 December 2026

**Status: partial audit and first regression fixes; not release-ready.** Base c46d5b3 (main), isolated qa/library-audit branch. No production database, user account, device storage, or existing user data was modified. Source baseline retained in Git. A real-device data backup was not possible from this environment; destructive migrations and reprocessing existing complete extractions remain blocked pending backup.

## Diagnosis before edits
Import: LibraryView (App.tsx) → local PDF vault (IndexedDB) and library metadata → usePdfText / offlineBooks → shared PdfTextSource → PDF.js text items and groupBlocks or locally rendered page + Tesseract worker → local cached paragraphs → MyProDarkReader. Text/annotation sync remains enabled as requested; the raw PDF and page images aren't sent to the backend by this route. OriginalPdfPage renders original pixels for inspection but has no selectable coordinate overlay. Current Android shell hosts the web app; legacy native reader has no renderer.

Dec 28 change 76a1bbc introduced document-wide forceOcr following sample/late scan detection, discarding prior native pages in incomplete books and redoing pages at scale 3, with region recognition and verification. ensure() returned during OCR: a jump could not reprioritize pending work. Dec 25 reader/reflow changes (044955a) are also relevant history; this does not prove all reader symptoms arise from those commits.

Actual supplied original: The 48 Laws of Power, 476 pages (~31 MB). Playwright Chromium mobile viewport 390×844, DPR 2, touch; no non-local network permitted.

| PDF page | PDF.js characters | needs OCR |
|---|---:|---|
| 1 (cover) | 0 | No by heuristic; no native blocks, so OCR fallback |
| 15 | 2874 | Yes |
| 47 | 3992 | Yes |
| 100 | 4381 | Yes |
| 468 | 2909 | Yes |

All five sampled indices in the earlier local reformatted copy (597 pages, ~2.19 MB) instead classified native and extracted in ~1.05s including open. Pagination differs, so not same-content accuracy comparison. The original has raster/hidden text and mixed layouts; presence of text does not imply trusted text. The heuristic remains conservative.

## OCR benchmark
Same five original pages, local Chromium CPU, no PDF/page/image upload. Tesseract.js 6 + English best-int model; Paddle PP-OCRv4 via @gutenye/ocr-browser 1.4.9 + ONNX Runtime Web 1.22.0 WASM, one thread, in test-only harness. Different layout pipelines; practical pipeline timings, not pure model throughput. Not phone measurements.

| Page | Tesseract pinned model (s) | Paddle memory run (s) |
|---|---:|---:|
| 1 | 5.986 | 17.660 |
| 15 | 14.277 | 58.160 |
| 47 | 23.200 | 73.235 |
| 100 | 22.264 | 102.508 |
| 468 | 16.522 | 79.047 |
| Total recognition | 82.249 | 330.610 |

Tesseract pinned run overall 85.96s; separate first local-English-data run 51.98s including open and render. Paddle overall 341.89s, setup 4.64s; initial Paddle pass recognition 217.88s. Single runs; no claim about precision on Android. Tesseract model + one core = 6,907,442 bytes (~6.91 MB), excluding worker, dictionary and common PDF.js assets. Paddle selected detection + recognition + dictionary + JSEP wasm + loader = 37,510,982 bytes (~37.51 MB), excluding JS wrapper/common PDF.js assets. Exact total transfer size (including cache/HTTP compression) not measured.

Aggregate browser-process RSS sampled every 250ms, not phone memory: Tesseract baseline 468 MiB, peak 860 MiB (delta 392 MiB); Paddle baseline 467 MiB, peak 2530 MiB (delta 2064 MiB). Summed RSS can double-count shared pages. A manually read 83-token spot check across all five page images used normalized word edit distance and matched reference snippets to the closest text span (cover labels, prose, multi-column index); Tesseract 0/83 errors, Paddle 22/83 edits. This is limited sampled recognition/order agreement, not full-page word accuracy. Recommend Tesseract for this app and device budget; no Paddle runtime shipped.

## Bugs
| Severity | Reproduction / cause | Fix / verification |
|---|---|---|
| High | Mixed scan/native PDF: sampled scan forces whole book to OCR and removes prior native pages. | Per-page inspection + fallback; regression failed before and passed after. |
| High | Open scanned book then jump: ensure returned while status OCR, queue remained sequential. | Single queue prioritizes current/neighbors; regression failed before, passed after. |
| High | Corrupted PDF import created metadata despite invalid parse. | Validate signature and PDF.js parse before metadata; actual browser reproduced before, rejection passed after. |
| High | Local-demo deletion of one item could remove all id-less rows. | Stable IDs, compare one target and wait for backend success; actual browser failed before and passed after. |
| Medium | No extraction pause/resume control. | Pause at page checkpoint; resume queue; close cancels and flushes progress. Shared test failed before and passed after. |
| Medium | Partial mixed cache omitted existing native pages during OCR checkpoint. | Retain native pages, save per page; actual force-close + reload storage test outstanding. |
| Medium | PDF vault resolved before transaction committed; quota/abort could report premature success. | Await transaction complete/abort; actual quota test outstanding. |
| Medium | Repeated taps and canceled import share stale pending ref. | Validation lock/token and clear. Browser cancel passed; double-tap stress not run. |
| Medium | OCR model and core defaulted to remote asset downloads. | Versioned same-origin model + core installed with package; production build emitted assets. Full offline setup test outstanding. |
| High | Sparse scanned page appears blank even though recognition completed; graphic-classified OCR lines excluded from body. | Actual browser reproduces; regression test failed before and passes after. Graphic lines retained as review-required if no body. |
| High | Single-page OCR download stays pending: final ready status already set, finalization did not notify listeners. | Browser timed out; regression failed before and passed after. Notify when final status remains ready; final production-build mobile test passed (download badge, recognized text and offline reopen). |
| Medium | Rename not available in current menu. | Confirmed in browser; not fixed (title-keyed legacy storage/annotations require safe migration). |
| High | Original raster page lacks exact selectable word boxes. | Code inspection; reflow selection works but coordinate alignment remaining. |
| High | Completed books cannot safely re-extract while remapping annotations. | Remaining: versioned extraction candidate and annotation migration, actual backup before switching. |
| High | Metadata can precede failing PDF vault write at low storage. | Remaining: staging/compensation and quota testing. |

## Browser matrix
Mobile browser automation, synthetic fixtures in isolated demo account. PASS means observed; unit-only cases identified.

| Case | Result | Scope |
|---|---|---|
| Small PDF | PASS | import, text opens |
| 505-page PDF | PASS | import only; full extraction/stress NOT TESTED |
| Scanned PDF | PASS | import and recognized text rendered after graphic fallback fix |
| Two-column, rotated PDF | PASS | import only; layout/rotation fidelity NOT TESTED |
| Corrupted PDF | PASS | rejected with message |
| Password-protected PDF | PASS | rejected clearly; password entry not implemented |
| Non-PDF | PASS | rejected |
| Duplicate | PASS | same filename/size/bytes rejected; renamed duplicate NOT TESTED |
| Cancel import | PASS | selected file canceled before commit |
| Covers | PASS | generated fallback; real custom cover loading NOT TESTED |
| Search | PASS | list filtering |
| Sort | PASS | title A–Z |
| Delete | PASS | selected local-demo item removed; others remain |
| Rename | FAIL | no menu action |
| Empty library | NOT TESTED | seeded demo prevented true empty-state test |
| Reader open/jump/resume | PASS | small book, page 2 retained |
| Reflow selection/highlight | PASS | programmatic selection and actual UI highlight persisted after close/reopen |
| Original PDF image | PASS | image loaded |
| Themes | PASS | The Folio applies sepia |
| Zoom | PASS | reflow font size increment; image/pinch zoom NOT TESTED |
| Rotation / physical gestures / overlapping page behind | NOT TESTED | device/browser visual and touch tests needed |
| One-page scanned PDF download | PASS | actual browser download badge after fix; long download NOT TESTED |
| Cached scanned text opens with browser offline | PASS | app already open; fresh offline launch NOT TESTED |
| Close app mid-OCR, fresh offline launch, low storage, double taps, repeat-open stress, old saved data | NOT TESTED | phone/storage test needed |
| Pause/resume and page priority | PASS (unit) | controlled shared source, not physical device |
| Existing production highlights/progress | NOT TESTED | no user data or phone access |

## Release checks
- Shared Vitest: 123/123 passed; baseline 118/118.
- Frontend full Vitest: 397/398 passed; unrelated habitWorker notification test failed (not changed; baseline of this test not independently verified).
- Production Vite build: passed, versioned OCR assets emitted.
- Frozen lockfile check: passed (pnpm 11.25.0, frontend and shared projects).
- No production deploy. No schema migration. Real backup, end-to-end offline/reprocess/annotation geometry, original long-book download and Android testing still required.

## Real phone checks before release
Export/backup books, highlights, progress and original PDFs before installing test build; do not clear app data. Test original problem PDF on a new copy, page 15 and distant jump, pause/resume/cancel, offline reading after first setup, process-kill and restart, complete download of 500+ page book, annotation geometry, zoom and rotations, rapid swipes and page-behind artifacts. Confirm other saved books and marks remain untouched. Keep extracted text sync enabled; PDF bytes and page images remain device-local.
