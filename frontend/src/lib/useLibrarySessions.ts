/**
 * Reading and listening sessions for the Library's stats, fetched once and
 * shared: the web's reading-stats card and the progress card's week/month view
 * read the same rows, and both refresh when a session reaches the server.
 */
import { useEffect, useState } from "react";
import type { ListeningSessionRow, ReadingSessionRow } from "@mypro/shared";
import { api } from "./api";
import { isApiConfigured } from "./env";
import { outbox } from "./outbox";

/** Covers last month in full on the last day of this one, with room to spare. */
export const SESSIONS_WINDOW_DAYS = 120;

export interface LibrarySessions {
  reading: ReadingSessionRow[] | null;
  listening: ListeningSessionRow[] | null;
  /** The reading read failed and nothing was loaded before it. */
  failed: boolean;
}

let state: LibrarySessions = { reading: null, listening: null, failed: false };
let inflight: Promise<void> | null = null;
let stale = true;
let loadedAt = 0;
/** A Library visit after this long reads again even if nothing synced. */
const MAX_AGE_MS = 5 * 60_000;
const listeners = new Set<(s: LibrarySessions) => void>();
let unsubscribeOutbox: (() => void) | null = null;

function publish(next: LibrarySessions) {
  state = next;
  listeners.forEach((l) => l(state));
}

function load(): Promise<void> {
  if (inflight) return inflight;
  stale = false;
  inflight = Promise.allSettled([
    api.reader.recentSessions(SESSIONS_WINDOW_DAYS),
    api.reader.recentListening(SESSIONS_WINDOW_DAYS),
  ])
    .then(([reading, listening]) => {
      publish({
        reading: reading.status === "fulfilled" ? reading.value : state.reading,
        // Listening is newer than reading; a server without it is "none yet".
        listening: listening.status === "fulfilled" ? listening.value : (state.listening ?? []),
        failed: reading.status === "rejected" && state.reading === null,
      });
    })
    .finally(() => {
      inflight = null;
      loadedAt = Date.now();
      // A session landed while this read was in flight: read again.
      if (stale && listeners.size) void load();
    });
  return inflight;
}

/** Sessions for the stats; `enabled: false` reads nothing (and costs nothing). */
export function useLibrarySessions(enabled = true): LibrarySessions {
  const [snapshot, setSnapshot] = useState(state);

  useEffect(() => {
    if (!enabled || !isApiConfigured) return;
    listeners.add(setSnapshot);
    if (!unsubscribeOutbox) {
      unsubscribeOutbox = outbox.onApplied((op) => {
        if (op.kind !== "session") return;
        stale = true;
        if (listeners.size) void load();
      });
    }
    setSnapshot(state);
    if (stale || state.reading === null || Date.now() - loadedAt > MAX_AGE_MS) void load();
    return () => {
      listeners.delete(setSnapshot);
    };
  }, [enabled]);

  return snapshot;
}

/** Tests only: forget everything. */
export function resetLibrarySessions() {
  state = { reading: null, listening: null, failed: false };
  inflight = null;
  stale = true;
  loadedAt = 0;
}
