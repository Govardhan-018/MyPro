/** One extraction per book on a device. Web Locks also coordinates browser
 * tabs; the queue fallback covers older embedded WebViews in one session. */
const pending = new Map<string, Promise<void>>();
export async function withPdfExtractionLock(key: string, work: () => Promise<void>): Promise<void> {
  const name = `mypro-pdf-extraction:${key}`;
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(name, work);
  const previous = pending.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  pending.set(key, next);
  try {
    await next;
  } finally {
    if (pending.get(key) === next) pending.delete(key);
  }
}
