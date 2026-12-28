# Podcast reliability investigation — 2026-12-28

Baseline: main 682f27723b959353e9fa7ce6b2fe120142c3db56.

## Before the fix

- In MyProPodcastPlayer.findRss(), the default path was discovery whenever the API was configured. Both Play and Download called this path even with an entered official feed. The separate Check official RSS button used browser CORS only, and a browser-resolved source did not give the relay a way to resolve that feed.
- podcast-public-http.readPublicText() collapsed upstream non-200, non-identity encoding, and oversized Content-Length into exactly "Publisher metadata unavailable". PodcastAudioController.resolve() and frontend responseReason() wrapped the error twice. The user screenshot establishes an API 502, not the publisher status. No access to the Render logs or an authenticated browser session was available.
- On the workspace network (not inside Render), the official feed https://anchor.fm/s/f5347ab0/podcast/rss returned 200, application/rss+xml; charset=utf-8, 8,295,890 bytes, 5.04 s, no publisher redirect. XML parsed with 655 items.
- Two FO605 entries: Gio Valiante 7129 seconds (GUID a38a37c8-bf65-4b44-9c8d-0c99c0289aac), Bhavesh Jain 3548 seconds (GUID 0941f7c5-875c-4602-bdc5-a8e22333b7f8). The actual Gio enclosure is a renamed title, not the saved YouTube title.
- A directory request for Raj Shamani/IN with the application's user agent returned 200, 3280 bytes, 3.74 s, text/javascript; charset=utf-8 (valid JSON). It lists the official Anchor feed and a second Hubhopper feed (200, 51004 bytes, 4.43 s). No evidence from this workspace of blocking or rate limiting, but the deployed server may behave differently.
- Actual enclosure redirects once (302) from Anchor to https://d3ctxlq1ktw2nl.cloudfront.net/staging/2026-11-24/440420797-44100-2-d00bddc85cc55.mp3. A range probe returned 206, audio/mpeg, 1024 bytes, Content-Range bytes 0-1023/114076942, 7.47 s. A request with Origin and Range bytes=57600000-57601023 returned 206, audio/mpeg, 1024 bytes, correct Content-Range, 11.16 s, and no Access-Control-Allow-Origin header on either publisher hop. This is not a media decoder/seek test.
- Deployed API https://mypro-km2k.onrender.com/api/v1/healthz returned HTTP 200, {"status":"ok"}, 3.19 s. Authenticated podcast-source route returned 401 Missing bearer token when probed without credentials; therefore a feed request originating from Render itself and its upstream error are NOT verified.
- The service worker bypasses Range requests, audio destinations and podcast-audio/source routes. No observed SW defect.

## Fix and gates

Manual RSS goes through the authenticated source endpoint with feed query parameter, never the directory. Both discovery and feed requests now report upstream diagnostics, bound compressed/decompressed metadata, retry transient failures, and cache parsed feeds. Existing DNS pinning/redirect checks remain in place. The relay receives the verified source's feed for rediscovery-free retry; stale-source refresh can use the prior verified GUID. No audio storage in the backend; client download persists only on the device, and manual retry restarts incomplete transfers safely. RSS playback uses the publisher's HTTPS audio; existing Media Session/native controls and YouTube fallback are retained.

Test using backend-render/test/podcast-audio.test.ts and podcast-retry.test.ts; optional MYPRO_TEST_RSS_FILE=/path/to/captured.xml tests the actual large RSS parser, without embedding publisher material in the repo. Frontend tests cover routing, relay, retry and 160 MiB synthetic audio storage, and media session hooks. These tests do not prove actual Android lock-screen controls, end-to-end playback, 1-hour seeking, offline playback, or 3 other live podcasts.

Before deployment: review branch, merge, confirm Render and Vercel deployments reflect the commit. While authenticated, open the saved episode, select Check official RSS, inspect the response and Render PodcastPublisher logs (HTTP status, encoding, content length, redirect count, timing), validate matching GUID, then play/seek 1:00:00, background/lock, download and retry on interrupted network, airplane-mode playback. Repeat on three different publisher feeds. Do not label those checks as passed until observed.
