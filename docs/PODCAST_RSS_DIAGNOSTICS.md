# Podcast RSS reliability — 2026-12-28

## Reproduction before edits

Source: Apple's podcast directory (metadata only), publisher RSS, curl through this workspace's network proxy. No YouTube audio was requested. The other `Raj Shamani - Figuring Out` feed at Hubhopper returned HTTP 200 but had no Gio item. The Anchor feed `https://anchor.fm/s/f5347ab0/podcast/rss` contained two FO605 entries; only the Gio Valiante entry matched the guest and 1:58:49 duration.

- RSS title: The Psychology of Winning: Fear, Obsession & Mental Toughness | Gio Valiante | FO605 Raj Shamani
- GUID: `a38a37c8-bf65-4b44-9c8d-0c99c0289aac`
- Enclosure: `https://anchor.fm/s/f5347ab0/podcast/play/132137721/https%3A%2F%2Fd3ctxlq1ktw2nl.cloudfront.net%2Fstaging%2F2026-11-24%2F440420797-44100-2-d00bddc85cc55.mp3`
- Observed redirect: HTTP 302 to `https://d3ctxlq1ktw2nl.cloudfront.net/staging/2026-11-24/440420797-44100-2-d00bddc85cc55.mp3`.
- Full GET HTTP 200, `audio/mpeg`, 114076942 bytes, 11.86 seconds; ffprobe duration 7129.782857 seconds.
- Range 0-1023: HTTP 206, `Content-Range: bytes 0-1023/114076942`. Range 100000000-100001023: HTTP 206, exact requested bytes.
- With a test Origin the redirect and final range response did not contain an Access-Control-Allow-Origin header. Browser-direct downloads also explicitly rejected redirects in the old code. No HTTP downgrade or expiration was observed for this episode.
- Running the original server `fetchPublisherAudio` against that enclosure in the executor threw `Error: getaddrinfo EAI_AGAIN anchor.fm` at `node:internal/dns/promises:102:17` before receiving an HTTP response. This executor has restricted DNS; **not evidence of the deployed Render error**. The old controller mapped failures to HTTP 502 and the client discarded the reason. Production logs, the user's saved row and physical Android phone were not available. Chromium binary was missing in the executor, so there is no actual browser console trace.
- Existing player defaulted to YouTube even when RSS was cached, disabled Play until the iframe was ready and could wait indefinitely. Existing relay was download-only HTTP 200, capped at 512 MiB, 20-minute total deadline, 15-second socket idle timeout. The SW normally ignored cross-origin podcast requests, but lacked explicit media/Range/relay exclusions for same-origin requests.

## Live publisher transport results

All downloads used the published RSS enclosure and followed HTTPS redirects; downloaded test media was discarded. These are publisher transport/decoding checks, not end-to-end deployed app tests.

| Publisher | Range request | Full GET | Bytes | Local decode/seek |
|---|---|---|---:|---|
| Raj Shamani (Gio) | 206 at beginning and near end | 200 | 114076942 | ffprobe valid; upstream seek range valid |
| Huberman Lab / Megaphone | 206 | 200 | 114815975 | Decode at 80% passed |
| Lex Fridman / Blubrry | 206 | 200 | 115784705 | Decode at 80% passed |
| Diary of a CEO / Flightcast | Timed out at 35s in tracker chain | 200 after 54.64s on retry | 82270041 | Decode at 80% passed |
| TED Talks Daily / Acast | 206 | 200 | 39722888 | Decode at 80% passed |
| Tim Ferriss / ART19 | 206 | 200 | 139996515 | Decode at 80% passed |

TED's range representation advertised 35590559 bytes while full GET returned 39722888; dynamic ads can change representation length. The HTTP length, not the RSS advisory size, is used for verifying a complete full GET. Exact HTTP lengths, upper bounds, public DNS/HTTPS, user authorization and audio MIME checks remain enforced. No partial HTTP response can be committed as a completed offline file.

## Verification

- `backend-render`: `vitest run test/podcast-audio.test.ts` (15 passed), `tsc --noEmit` passed.
- `frontend`: `vitest run src/lib/podcastDownloadTransport.test.ts src/lib/podcastRss.test.ts src/lib/offlinePodcasts.test.ts src/components/library/MyProPodcastPlayer.test.tsx` (33 passed). Storage double verifies bounded chunks for 114076942 bytes, retry after interruption and rejection of partial HTTP responses. Player test verifies RSS-first and visible fallback.
- Frontend full typecheck blocked by an existing missing `nspell` installation in reused test dependencies (`src/lib/pdfOcr.ts`); no podcast type errors reported.
- Still required before release: reproduce with signed-in production item, capture deployed relay response/log, install new native Android build if needed, test real device seek, lock screen, airplane-mode playback, progress and retries. Download retry restarts the file; persistent byte-resume is not implemented. Android native compilation and phone verification not performed here.

## Follow-up: deployed HTTP 503 on download retry

Android screenshot after deployment of the first fix: `Publisher discovery unavailable (HTTP 503): Too many podcast searches. Try again in a minute.` The UI already displayed the correctly matched Gio Valiante RSS item. The previous retry path called discovery again whenever a download failed; the server unconditionally deleted the verified source on any transfer exception. A controller regression reproduced this exact 503 on the fifth temporary upstream audio failure before making changes.

The follow-up retains verified metadata after transient failures, deduplicates simultaneous searches for the same item, and issues a bounded, seven-day server-signed source approval scoped to the authenticated account, item, and stable episode identity. The client stores and reuses it even if the service restarts. DNS-pinned HTTPS, publisher verification, per-user transfer concurrency, and the actual new-search budget remain enforced. A publisher 404/410 permits one refreshed match per minute; 429 is used for a genuinely exhausted new-search budget. There are no new database fields, secret variables, or Android APK changes.

Regression: five consecutive simulated upstream failures retain the same verified match; a subsequent 114076942-byte transfer succeeds without another discovery. Approval tests cover cold cache with exhausted search budget, concurrent discovery, expiry, tamper, wrong account, item, identity, and repeated stale enclosure. Frontend tests exercise saved-match retry, relay approval propagation, single stale refresh, and the offline manifest. Live public Gio publisher GET again returned HTTP 200 with 114076942 bytes in 9.72 seconds. The *initial deployed relay failure* before the 503 remains unknown without production logs, and the signed-in phone transfer is still unverified. Do not conflate the local simulated relay success with production verification.
