/**
 * Listening sessions (Phase 14.4, the listening half).
 *
 * `listening_sessions` existed from the first schema but nothing wrote to it,
 * so "listened this week" had nothing to count. A session is one stretch of
 * actual playback — play to pause, the end, closing the player, or the app
 * going to the background — so time spent paused never counts.
 *
 * Written through the outbox like every reading change: offline is fine, and
 * signed out or unconfigured is a no-op (the outbox drops it).
 */
import { useEffect, useRef } from "react";
import { isUuid, outbox, uuid } from "./outbox";

/** Shorter than this is a tap on play to check where you were. */
export const LISTEN_MIN_SECONDS = 20;

interface Segment {
  startedAt: number;
  startSeconds: number;
  playbackSource?: "youtube" | "rss";
  playbackSourceId?: string;
}

/** The body for one stretch of playback, or null when it is too short to count. */
export function listeningSessionBody(
  segment: Segment,
  endedAt: number,
  endSeconds: number,
  id: string = uuid(),
): Record<string, unknown> & { id: string } | null {
  const seconds = (endedAt - segment.startedAt) / 1000;
  if (!(seconds >= LISTEN_MIN_SECONDS)) return null;
  return {
    id,
    started_at: new Date(segment.startedAt).toISOString(),
    ended_at: new Date(endedAt).toISOString(),
    start_seconds: Math.max(0, Math.round(segment.startSeconds)),
    end_seconds: Math.max(0, Math.round(endSeconds)),
    ...(segment.playbackSource?{playback_source:segment.playbackSource}:{}),
    ...(segment.playbackSourceId?{playback_source_id:segment.playbackSourceId}:{}),
  };
}

export function useListeningLog(
  itemId: string | undefined,
  playing: boolean,
  position: number,
  playbackSource?: "youtube" | "rss",
  playbackSourceId?: string,
): void {
  const segment = useRef<Segment | null>(null);
  const sourceRef=useRef({playbackSource,playbackSourceId});sourceRef.current={playbackSource,playbackSourceId};
  const positionRef = useRef(position);
  positionRef.current = position;
  const itemRef = useRef(itemId);
  itemRef.current = itemId;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  const close = useRef(() => {
    const open = segment.current;
    segment.current = null;
    const item = itemRef.current;
    // Only rows the server knows: an episode not saved yet has no session to own.
    if (!open || !item || !isUuid(item)) return;
    const body = listeningSessionBody(open, Date.now(), positionRef.current);
    if (body) outbox.push({ kind: "session", itemId: item, table: "listening", body });
  });

  useEffect(() => {
    if (playing && !segment.current) {
      segment.current = { startedAt: Date.now(), startSeconds: positionRef.current,...sourceRef.current };
    } else if (!playing && segment.current) {
      close.current();
    }
  }, [playing]);

  // Leaving the app may be the last thing that happens to it, so write the
  // stretch now; if playback carries on, the next one starts on return.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") close.current();
      else if (playingRef.current && !segment.current) {
        segment.current = { startedAt: Date.now(), startSeconds: positionRef.current,...sourceRef.current };
      }
    };
    const onPageHide = () => close.current();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      close.current();
    };
  }, []);
}
