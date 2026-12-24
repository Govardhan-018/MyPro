# Phase 2 — player and notes

The original invisible range input changed playback on simple taps and while touch-scrolling; the single long player buried transport below artwork and title. It also stamped notes at save time.

- Axis-lock pointer gesture at 8px horizontal displacement (vertical motion locks out seeking); preview only until release; pointer-cancel resets. An explicit keyboard slider action or a timestamp button intentionally seeks. Undo restores the previous playback position for seven seconds.
- The player is marked as a non-page-swipe zone. Backdrop clicks never close it; controls are explicit. One mounted YouTube iframe is stowed, not destroyed, for notes, metadata editor and minimized player.
- Compact header, two-line title, smaller artwork, play/seek/±15-second controls before secondary actions; Player and Notes tabs, pinned transport in Notes.
- Explicit Replay on completed episodes and real end-state position.
- Notes lock timestamp on first typed character; draft and edit text are stored synchronously per user/episode, timestamp buttons seek, text/time search filters, edit Save/Cancel, timed Delete Undo restores the same annotation (no server delete until Undo expires or player closes). A hard OS kill during the Undo interval can leave the note on the server instead of deleting it.
- Notes create/update/delete with stable client IDs and ordered durable outbox; offline pending operations overlay server snapshots. A note edit does not overwrite episode metadata. No database migration needed for this phase.

Verification: 297 frontend tests passed, including 5 pointer gesture tests, 3 player integration tests, 2 note-model tests, existing outbox/reader/gesture suites; frontend TypeScript passed. Media APIs mocked in unit tests; actual YouTube/Android background playback, WebView touch/keyboard and audio continuity must be checked on hardware.
