import { useEffect, useRef, useState } from 'react';
import { api, ApiError, AgentOfflineError, forgetAgentBase, type RevisionResponse } from './api';

type Mode = 'auto' | 'retry' | 'force';
const POLL_MS = 1_500;
const REQUEST_DEADLINE_MS = 18_000;
const CONNECTION_RETRIES = 4;

function isConnectionError(error: unknown): boolean {
  return error instanceof TypeError || error instanceof AgentOfflineError ||
    (error instanceof Error && /TimeoutError|AbortError|revision request timed out/i.test(error.name + " " + error.message)) ||
    (error instanceof ApiError && ([0, 408, 429, 502, 503, 504].includes(error.status) ||
      /failed to fetch|fetch failed|network request failed/i.test(error.message)));
}

function revisionError(error: unknown): string {
  if (isConnectionError(error)) {
    return 'Could not connect to the note generator. Check your connection and retry. Your saved note is safe.';
  }
  return error instanceof Error ? error.message : 'The revision could not be loaded. Please retry.';
}

/** One short generation request, then sequential status checks. A lost
 * acknowledgement is not proof of failure: check the existing job before
 * allowing another request, and never regenerate automatically while polling. */
// Bound the full operation too (agent discovery/auth can wait before fetch).
function withDeadline<T>(request: Promise<T>): Promise<T> {
  let timer: number | undefined;
  return Promise.race([request, new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error('Revision request timed out')), REQUEST_DEADLINE_MS);
  })]).finally(() => { if (timer !== undefined) window.clearTimeout(timer); });
}
export function useRevision(sourceId?: string) {
  const [state, setState] = useState<RevisionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<{ mode: Mode; number: number }>({ mode: 'auto', number: 0 });
  const busy = useRef(true);
  const lastSource = useRef(sourceId);

  const run = (mode: Mode) => {
    if (!sourceId || busy.current) return;
    busy.current = true;
    setUpdating(true);
    setError(null);
    setAttempt((previous) => ({ mode, number: previous.number + 1 }));
  };

  useEffect(() => {
    const sourceChanged = lastSource.current !== sourceId;
    if (sourceChanged) {
      lastSource.current = sourceId;
      setState(null);
      setLoading(true);
    }
    if (!sourceId) {
      busy.current = false;
      setError('This source is not synced yet, so a revision cannot be saved.');
      setLoading(false);
      setUpdating(false);
      return;
    }

    const mode = sourceChanged ? 'auto' : attempt.mode;
    let active = true;
    let timer: number | undefined;
    let requested = false;
    let requestedAt = performance.now();
    let misses = 0;
    let lostAcknowledgement = false;
    let beforeVersion: number | undefined;
    busy.current = true;
    setError(null);

    const finish = (message: string | null = null) => {
      if (!active) return;
      busy.current = false;
      setLoading(false);
      setUpdating(false);
      setError(message);
    };
    const publish = (response: RevisionResponse) => {
      setState(response);
      console.debug('[revision_timing]', {
        stage: 'ui_refresh', elapsedMs: Math.round(performance.now() - requestedAt),
        generating: response.generating, progress: response.progress, version: response.revision?.version,
      });
      setLoading(false);
      setUpdating(response.generating);
    };
    const schedule = (delay: number) => {
      if (active) timer = window.setTimeout(() => void check(), delay);
    };
    const generationError = (response: RevisionResponse) =>
      response.generation_error ?? (response.revision?.status === 'failed' && !response.empty_reason
        ? 'The revision could not be completed. Retry to continue; your previous note is safe.'
        : null);

    const check = async () => {
      try {
        const cached = await withDeadline(api.assistant.revision(sourceId));
        if (!active) return;
        misses = 0;
        publish(cached);
        if (cached.generating) {
          requested = true;
          lostAcknowledgement = false;
          schedule(POLL_MS);
          return;
        }
        const jobError = generationError(cached);
        if (requested) {
          if (jobError) finish(jobError);
          else if (lostAcknowledgement && !cached.empty_reason &&
            (!cached.revision || cached.stale || (beforeVersion !== undefined && cached.revision.version === beforeVersion))) {
            finish('Could not confirm that the generator started. Retry to check and continue.');
          } else finish();
          return;
        }
        if (mode === 'auto' && (jobError || (cached.revision && !cached.stale))) {
          finish(jobError);
          return;
        }

        requested = true;
        requestedAt = performance.now();
        beforeVersion = cached.revision?.version;
        setUpdating(true);
        try {
          const generated = mode === 'force'
            ? await withDeadline(api.assistant.regenerateRevision(sourceId))
            : await withDeadline(api.assistant.generateRevision(sourceId));
          if (!active) return;
          publish(generated);
          if (generated.generating) schedule(POLL_MS);
          else finish(generationError(generated));
        } catch (caught) {
          if (!active) return;
          if (!isConnectionError(caught)) { finish(revisionError(caught)); return; }
          // The server may already have accepted the job, even if its reply
          // never reached this device. Rediscover the agent and poll, not POST.
          lostAcknowledgement = true;
          forgetAgentBase();
          schedule(POLL_MS);
        }
      } catch (caught) {
        if (!active) return;
        if (isConnectionError(caught) && misses < CONNECTION_RETRIES) {
          forgetAgentBase();
          schedule(POLL_MS * ++misses);
        } else finish(revisionError(caught));
      }
    };
    void check();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [sourceId, attempt]);

  return { state, loading, updating, error, retry: () => run('retry'), regenerate: () => run('force') };
}
