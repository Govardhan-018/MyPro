# Offline podcast player (feature branch)
- Audio, source match, downloaded-file manifests, and RSS resume positions are device-only (OPFS when available, IndexedDB otherwise). The app shell uses the existing service worker. No Supabase bucket or cloud audio table is used.
- Notes still use the existing durable outbox and Knowledge API. Migration 0043 adds only optional note/listening-session timestamp provenance; run before deploying the updated API. Old notes are not rewritten. While the schema is rolling out, Knowledge and listening-stat reads fall back to the legacy columns only for missing provenance fields, and provenance writes return a retryable 503 rather than dropping the source or a pending note.
- Player uses HTMLAudioElement for downloaded publisher audio; YouTube remains streaming only. Each playback source retains its own position.
- First online launch is necessary to cache the app. Browser storage can still be cleared by the device/user. Closing the app can interrupt an in-progress download; retry from the start.
- All downloads are manual. No automatic deletion of books or annotations. Maximum verified audio transfer 512 MiB.

## Adaptive Aura
The player follows the existing Monochrome and Color Mode toggle. Its surfaces, static artwork glow, controls and focus rings are scoped to the player, not global themes. Both mini-player variants share the same labelled back/play/forward transport. The original cover fills a 16:9 frame; missing or unreachable art uses a local icon. Capturing a new note locks the current timestamp and source, and an existing draft instead offers Continue note with its original timestamp. Reduced-motion preferences disable decorative transitions.

## Automatic RSS discovery and publisher relay
No additional environment variables or per-episode catalog are required. A user can paste a YouTube podcast link, save the episode and tap Download. My Pro uses its existing authenticated core API and saved show/creator/title/duration metadata. It searches the Apple Podcasts directory for matching public podcast listings, then reads their publisher RSS feeds (not Apple previews or YouTube media). The publisher/show must match and exactly one audio enclosure must match the episode by title, or by an explicit series episode code plus guest; known audio/video durations must be compatible. Ambiguous/unavailable results remain stream-only. Older episodes that no longer appear in the public feed may require the official RSS URL; the manual input supports direct browser downloads only.

A successful source is returned to the device, and cached in bounded server memory for 15 minutes, not persisted in any cloud database. The browser tries direct CORS download first. If CORS or redirects prevent this, the authenticated core API verifies the owned item and source GUID again before streaming the publisher audio through a bounded, non-caching relay. It accepts no client-supplied target URL, cookies or upstream credentials. Every HTTPS redirect is revalidated and DNS-pinned to a public address; YouTube, private/loopback/link-local networks and Apple preview endpoints are blocked. Explicit publisher denials are not bypassed. Directory/network failure, ambiguous identification and unsupported publishers fail closed. A relay uses Render bandwidth but no audio file is retained on the server. The only required configuration remains the app's existing core API URL and authentication.

The directory is a third-party metadata dependency and may rate-limit, omit or rename shows. No claim is made that every YouTube podcast has a matching RSS. Actual downloads and publisher access have to be checked in the deployed Android app; the automated tests use fixtures and do not download third-party media.

## Android acceptance check (physical phone)
1. Open Player while online, match RSS and download. Observe progress, cancel/retry, check storage count and downloaded label.
2. Turn on airplane mode, close and reopen My Pro; open downloaded episode; play, pause, scrub and skip. Check lock-screen controls and timer with display off.
3. Save a timestamped note while offline; relaunch and verify its RSS label and resume position; reconnect and verify one Knowledge entry with same text and source. Try YouTube note separately and ensure wrong-source seek is disabled.
4. Remove download; existing notes and both positions should remain; try again with storage full and interrupted network.
5. Confirm Today, books, reader, notes and other themes unchanged. Confirm no files appear in cloud storage.
