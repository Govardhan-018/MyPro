/**
 * Real playback for the podcast player.
 *
 * The transport controls used to drive a `setInterval` that merely counted
 * seconds — the position moved, but nothing was playing. This hook puts the
 * YouTube player behind the same controls, so play, seek, speed and the clock
 * all describe actual audio.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { loadYouTubeApi, type YouTubePlayer } from "./youtube";

export interface YouTubePlayback {
  /** Attach to the element the player should replace. */
  containerRef: (node: HTMLDivElement | null) => void;
  ready: boolean;
  ended: boolean;
  playing: boolean;
  /** Seconds, from the player while it plays. */
  currentTime: number;
  /** The real length, once YouTube reports it. */
  duration: number;
  error: string | null;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seekTo: (seconds: number) => void;
  skip: (deltaSeconds: number) => void;
  setRate: (rate: number) => void;
  setVolume: (volume: number, muted: boolean) => void;
}

export function useYouTubePlayer({
  videoId,
  startAt = 0,
  rate = 1,
  onEnded,
}: {
  videoId: string | null;
  startAt?: number;
  rate?: number;
  onEnded?: () => void;
}): YouTubePlayback {
  const [ready, setReady] = useState(false);
  const [ended, setEnded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(startAt);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const playerRef = useRef<YouTubePlayer | null>(null);
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const tickRef = useRef<number | null>(null);
  // Kept in refs so re-renders never rebuild the player.
  const startRef = useRef(startAt);
  const rateRef = useRef(rate);
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  startRef.current = startAt;
  rateRef.current = rate;

  const containerRef = useCallback((node: HTMLDivElement | null) => {
    nodeRef.current = node;
  }, []);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setPlaying(false);
    setEnded(false);
    setDuration(0);
    setCurrentTime(startRef.current);
    setError(null);
    if (!videoId || !nodeRef.current) return;

    const timer = window.setTimeout(() => { if (!cancelled) setError("YouTube player did not become ready (timeout)."); }, 20000);
    void loadYouTubeApi()
      .then((api) => {
        if (cancelled || !nodeRef.current) return;
        // The API replaces the node, so give it one of its own to consume.
        const host = document.createElement("div");
        nodeRef.current.innerHTML = "";
        nodeRef.current.appendChild(host);

        playerRef.current = new api.Player(host, {
          videoId,
          playerVars: {
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            start: Math.floor(startRef.current),
          },
          events: {
            onReady: ({ target }) => {
              if (cancelled) return;
              window.clearTimeout(timer);
              setError(null);
              playerRef.current = target;
              target.setPlaybackRate(rateRef.current);
              setDuration(Math.floor(target.getDuration()) || 0);
              setReady(true);
            },
            onStateChange: ({ data }) => {
              if (cancelled) return;
              setPlaying(data === api.PlayerState.PLAYING);
              if(data===api.PlayerState.PLAYING)setError(null);
              if (data === api.PlayerState.ENDED) {
                setEnded(true);
                const end=playerRef.current?.getDuration();
                if(end) setCurrentTime(end);
                endedRef.current?.();
              } else if(data===api.PlayerState.PLAYING) setEnded(false);
              // Duration is 0 until the media is actually loaded.
              const player = playerRef.current;
              if (player) {
                const total = Math.floor(player.getDuration()) || 0;
                if (total) setDuration(total);
              }
            },
            onAutoplayBlocked: () => { if(!cancelled)setError("YouTube blocked automatic playback. Tap Play again or use the embedded player."); },
            onError: ({data}) => {
              window.clearTimeout(timer);
              if (!cancelled) { setPlaying(false); setError(`YouTube player error ${data}: ${data===101||data===150?"embedding is disabled by the publisher":data===100?"video unavailable":data===153?"player identity or referrer missing":"playback unavailable"}.`); }
            },
          },
        });
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Could not load the player");
        }
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      try {
        playerRef.current?.destroy();
      } catch {
        /* the iframe may already be gone */
      }
      playerRef.current = null;
    };
  }, [videoId]);

  // Follow the real position while it plays.
  useEffect(() => {
    if (!playing) {
      if (tickRef.current) window.clearInterval(tickRef.current);
      tickRef.current = null;
      return;
    }
    tickRef.current = window.setInterval(() => {
      const player = playerRef.current;
      if (!player) return;
      setCurrentTime(player.getCurrentTime());
    }, 500);
    return () => {
      if (tickRef.current) window.clearInterval(tickRef.current);
      tickRef.current = null;
    };
  }, [playing]);

  const play = useCallback(() => playerRef.current?.playVideo(), []);
  const pause = useCallback(() => playerRef.current?.pauseVideo(), []);
  const toggle = useCallback(() => {
    if (playing) playerRef.current?.pauseVideo();
    else playerRef.current?.playVideo();
  }, [playing]);

  const seekTo = useCallback((seconds: number) => {
    const player=playerRef.current;
    if(!player) return;
    const length=player.getDuration();
    const target = Math.max(0, length ? Math.min(length,seconds) : seconds);
    setEnded(false);
    playerRef.current?.seekTo(target, true);
    setCurrentTime(target);
  }, []);

  const skip = useCallback(
    (delta: number) => {
      const player = playerRef.current;
      if (!player) return;
      seekTo(player.getCurrentTime() + delta);
    },
    [seekTo],
  );

  const setRate = useCallback((next: number) => playerRef.current?.setPlaybackRate(next), []);

  const setVolume = useCallback((volume: number, muted: boolean) => {
    const player = playerRef.current;
    if (!player) return;
    player.setVolume(volume);
    if (muted) player.mute();
    else player.unMute();
  }, []);

  // `currentTime` ticks while playing, so this object changes identity several
  // times a second. Callers must therefore depend on the individual callbacks
  // (which are stable) rather than on the whole object.
  return {
    containerRef,
    ready,
    ended,
    playing,
    currentTime,
    duration,
    error,
    play,
    pause,
    toggle,
    seekTo,
    skip,
    setRate,
    setVolume,
  };
}
