# Offline podcast player (feature branch)
- Audio, source match, downloaded-file manifests, and RSS resume positions are device-only (OPFS when available, IndexedDB otherwise). The app shell uses the existing service worker. No Supabase bucket or cloud audio table is used.
- Notes still use the existing durable outbox and Knowledge API. Migration 0043 adds only optional note/listening-session timestamp provenance; run before deploying the updated API. Old notes are not rewritten. While the schema is rolling out, Knowledge and listening-stat reads fall back to the legacy columns only for missing provenance fields, and provenance writes return a retryable 503 rather than dropping the source or a pending note.
- Player uses HTMLAudioElement for downloaded publisher audio; YouTube remains streaming only. Each playback source retains its own position.
- First online launch is necessary to cache the app. Browser storage can still be cleared by the device/user. Closing the app can interrupt an in-progress download; retry from the start.
- All downloads are manual. No automatic deletion of books or annotations. Maximum verified audio transfer 512 MiB.

## Adaptive Aura
The player follows the existing Monochrome and Color Mode toggle. Its surfaces, static artwork glow, controls and focus rings are scoped to the player, not global themes. Both mini-player variants share the same labelled back/play/forward transport. The original cover fills a 16:9 frame; missing or unreachable art uses a local icon. Capturing a new note locks the current timestamp and source, and an existing draft instead offers Continue note with its original timestamp. Reduced-motion preferences disable decorative transitions.

## RSS discovery and publisher relay
The player accepts a public publisher RSS URL, remembers it by show locally, matches exact titles or an unambiguous FO episode number AND guest, and rejects YouTube enclosures. For automatic matching, configure approved public publisher feeds in the frontend build environment. Use the actual show name and public RSS URL.
```dotenv
VITE_PODCAST_FEEDS={"Show name":"https://publisher.example/podcast/rss"}
VITE_PODCAST_RELAY_ENABLED=true
```
Without these values, paste the RSS URL in the Player's RSS source panel; direct browser downloads work only when the publisher supports CORS. The optional relay below is disabled without an approved server catalog.

Verify the publisher enclosure by following its redirects, checking the audio content type and expected size, and testing CORS with the app origin. Use only publisher-provided RSS audio. The relay catalog must contain exactly the verified episode GUID, existing YouTube identity, enclosure, expected byte count, and allowed redirect hosts. Do not catalog user-supplied arbitrary URLs.

Optional Render core service variable (JSON, example values only):
```dotenv
PODCAST_RELAY_EPISODES={"publisher-guid":{"videoId":"example-video-id","enclosure":"https://publisher.example/episode.mp3","bytes":12345678,"redirectHosts":["publisher.example"]}}
```
The relay is authenticated, verifies the owner and the episode's existing YouTube identity (identity only), accepts a catalog GUID rather than a URL, only follows exact approved publisher hosts, checks content type and expected size, has one active transfer per account and an upper time/size bound. It never requests YouTube, extracts media, or caches or stores audio on the server. A changed/blocked upstream file fails closed. Disabled/unknown sources remain stream-only. This uses Render bandwidth; no full audio file is retained in Render or Supabase.

## Android acceptance check (physical phone)
1. Open Player while online, match RSS and download. Observe progress, cancel/retry, check storage count and downloaded label.
2. Turn on airplane mode, close and reopen My Pro; open downloaded episode; play, pause, scrub and skip. Check lock-screen controls and timer with display off.
3. Save a timestamped note while offline; relaunch and verify its RSS label and resume position; reconnect and verify one Knowledge entry with same text and source. Try YouTube note separately and ensure wrong-source seek is disabled.
4. Remove download; existing notes and both positions should remain; try again with storage full and interrupted network.
5. Confirm Today, books, reader, notes and other themes unchanged. Confirm no files appear in cloud storage.
