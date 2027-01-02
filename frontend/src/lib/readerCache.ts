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
    if(op.kind==='annotation.create'&&!result.some(a=>a.id===op.body.id))result=[...result,{id:op.body.id,library_item_id:op.itemId,kind:op.body.kind as AnnotationRow['kind'],page:typeof op.body.page==='number'?op.body.page:null,paragraph:typeof op.body.paragraph==='number'?op.body.paragraph:null,anchor_text:typeof op.body.anchor_text==='string'?op.body.anchor_text:null,title:typeof op.body.title==='string'?op.body.title:null,body:typeof op.body.body==='string'?op.body.body:null,color:typeof op.body.color==='string'?op.body.color:null,chapter:typeof op.body.chapter==='string'?op.body.chapter:null,created_at:op.at}];
    if(op.kind==='annotation.update')result=result.map(a=>a.id===op.annotationId?{...a,...op.body}:a);
    if(op.kind==='annotation.delete')result=result.filter(a=>a.id!==op.annotationId);
  }
  return result;
}

export function overlayReaderBookmarks(rows:Record<string,unknown>[],ops:import('./outbox').OutboxOp[]):Record<string,unknown>[] {
  let result=rows;
  for(const op of ops){if(op.blocked)continue;
    if(op.kind==='bookmark.create'&&!result.some(b=>b.id===op.body.id||b.page===op.body.page))result=[...result,{...op.body,library_item_id:op.itemId,created_at:op.at}];
    if(op.kind==='bookmark.delete')result=result.filter(b=>b.id!==op.bookmarkId);
  }
  return result;
}
