/**
 * The annotations and bookmarks this device last knew for a book, so the
 * reader opens with them offline — and so the close-time diff in
 * `readerSync` is computed against them, not against an empty list (which
 * would re-create every note, or lose deletes).
 *
 * Kept per user in localStorage: small (text only) and synchronous, so it is
 * written before the app can be killed.
 */
import type { AnnotationRow } from '@mypro/shared';

export interface ReaderCacheEntry {
  annotations: AnnotationRow[];
  bookmarks: Record<string, unknown>[];
  savedAt: string;
}

function uid(): string | null {
  try {
    const raw = localStorage.getItem('mypro.session');
    return raw ? ((JSON.parse(raw) as { user?: { id?: string } }).user?.id ?? null) : null;
  } catch {
    return null;
  }
}

const key = (user: string, itemId: string) => `mypro.reader.${user}.${itemId}`;

export function readReaderCache(itemId: string): ReaderCacheEntry | null {
  const user = uid();
  if (!user) return null;
  try {
    const raw = localStorage.getItem(key(user, itemId));
    return raw ? (JSON.parse(raw) as ReaderCacheEntry) : null;
  } catch {
    return null;
  }
}

export function writeReaderCache(
  itemId: string,
  annotations: AnnotationRow[],
  bookmarks: Record<string, unknown>[],
): boolean {
  const user = uid();
  if (!user) return false;
  try {
    localStorage.setItem(
      key(user, itemId),
      JSON.stringify({ annotations, bookmarks, savedAt: new Date().toISOString() }),
    );
    return true;
  } catch {
    return false;
  }
}

export function clearReaderCache(itemId: string): void {
  const user = uid();
  if (!user) return;
  try {
    localStorage.removeItem(key(user, itemId));
  } catch {
    /* ignore */
  }
}


/** Same durable Knowledge projection when a note is opened in the Reader. */
export function overlayKnowledgeAnnotations(rows: AnnotationRow[], ops: import('./outbox').OutboxOp[]): AnnotationRow[] {
  let result=rows;
  for(const op of ops) {
    if(op.blocked) continue;
    if(op.kind==='knowledge.delete') result=result.filter(a=>a.id!==op.annotationId);
    if(op.kind==='knowledge.edit') result=result.map(a=>a.id===op.annotationId?{...a,body:op.body}:a);
  }
  return result;
}
