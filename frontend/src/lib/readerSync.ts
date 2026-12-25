import { useCallback, useMemo, useRef } from 'react';
import type { Annotation, AnnotationColor, BookmarkItem } from '../types/library';
import type { AnnotationRow } from './api';
import { isUuid, outbox, uuid } from './outbox';
import { writeReaderCache } from './readerCache';
import { readHighlightOffset } from './highlightOffsets';

/**
 * Reader persistence. The reader works on in-memory annotation/bookmark arrays
 * and auto-saves a full snapshot on every change. Rather than round-trip server
 * ids back into the reader mid-session, we:
 *   - load the saved annotations/bookmarks when a book opens, and
 *   - reconcile the final snapshot against that loaded state when it closes
 *     (create the new ones, delete the removed ones) + record a reading session.
 * Each open reloads from the server, so ids never need to flow backwards.
 */

const UI_COLORS = new Set<AnnotationColor>(['lavender', 'cyan', 'mint', 'coral', 'yellow']);
const KIND_COLOR: Record<Annotation['kind'], AnnotationColor> = {
  note: 'lavender',
  quote: 'cyan',
  summary: 'mint',
  question: 'coral',
  highlight: 'yellow',
};

function uiColor(color: string | null | undefined, kind: Annotation['kind']): AnnotationColor {
  if (color && UI_COLORS.has(color as AnnotationColor)) return color as AnnotationColor;
  return KIND_COLOR[kind] ?? 'lavender';
}

export function annotationRowToUi(row: AnnotationRow): Annotation {
  return {
    id: row.id,
    kind: row.kind,
    page: row.page ?? 0,
    paragraph: row.paragraph ?? 0,
    anchorText: row.anchor_text ?? '',
    ...(row.kind === 'highlight' ? { anchorStart: readHighlightOffset(row.id) } : {}),
    title: row.title ?? undefined,
    body: row.body ?? undefined,
    color: uiColor(row.color, row.kind),
    chapter: row.chapter ?? undefined,
    createdAt: row.created_at,
  };
}

export function bookmarkRowToUi(row: Record<string, unknown>): BookmarkItem {
  return {
    id: String(row.id),
    page: typeof row.page === 'number' ? row.page : 0,
    title: typeof row.title === 'string' ? row.title : '',
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
  };
}

function annotationToCreate(a: Annotation) {
  return {
    kind: a.kind,
    page: a.page,
    paragraph: a.paragraph,
    anchor_text: a.anchorText || undefined,
    title: a.title || undefined,
    body: a.body || undefined,
    color: a.color || undefined,
    chapter: a.chapter || undefined,
    tags: a.tags && a.tags.length ? a.tags : undefined,
  };
}

/** The reader's annotation as the row the server would hold (for the offline cache). */
function annotationToRow(itemId: string, a: Annotation, id: string): AnnotationRow {
  return {
    id,
    library_item_id: itemId,
    kind: a.kind,
    page: a.page ?? null,
    paragraph: a.paragraph ?? null,
    anchor_text: a.anchorText || null,
    title: a.title ?? null,
    body: a.body ?? null,
    color: a.color ?? null,
    chapter: a.chapter ?? null,
    created_at: a.createdAt && !Number.isNaN(Date.parse(a.createdAt)) ? a.createdAt : new Date().toISOString(),
  };
}

export interface ReaderSnapshot {
  bookmarks: BookmarkItem[];
  annotations: Annotation[];
  currentPage: number;
  totalPages: number;
  removedAnnotations: ReadonlySet<string>;
  removedBookmarks: ReadonlySet<number>;
}

interface ServerState {
  itemId: string;
  baselineKnown: boolean;
  annotationIds: Set<string>;
  bookmarkIdByPage: Map<number, string>;
  annotations: AnnotationRow[];
  bookmarks: Record<string, unknown>[];
}

export interface ReaderSync {
  /** Mark a reading session started for an item (resets tracked state). */
  begin: (itemId: string) => void;
  /** Record the loaded server annotations/bookmarks for later diffing. */
  setServer: (itemId: string, annotations: AnnotationRow[], bookmarks: Record<string, unknown>[]) => void;
  /** Stash the reader's latest snapshot (overwrites). */
  snapshot: (snap: ReaderSnapshot) => void;
  /** Reconcile the final snapshot to the server and log the session. */
  flush: (itemId: string) => void;
}

export function useReaderSync(configured: boolean): ReaderSync {
  const server = useRef<ServerState | null>(null);
  const snap = useRef<ReaderSnapshot | null>(null);
  const startedAt = useRef<string>('');
  /** The page the session opened on — the first snapshot after `begin`. */
  const startPage = useRef<number | null>(null);

  const begin = useCallback((itemId: string) => {
    startedAt.current = new Date().toISOString();
    startPage.current = null;
    server.current = { itemId, baselineKnown: false, annotationIds: new Set(), bookmarkIdByPage: new Map(), annotations: [], bookmarks: [] };
    snap.current = null;
  }, []);

  const setServer = useCallback(
    (itemId: string, annotations: AnnotationRow[], bookmarks: Record<string, unknown>[]) => {
      if (!server.current || server.current.itemId !== itemId) return;
      server.current.baselineKnown = true;
      server.current.annotations = annotations;
      server.current.bookmarks = bookmarks;
      server.current.annotationIds = new Set(annotations.map((a) => a.id));
      server.current.bookmarkIdByPage = new Map(
        bookmarks.map((b) => [typeof b.page === 'number' ? b.page : -1, String(b.id)]),
      );
    },
    [],
  );

  const snapshot = useCallback((next: ReaderSnapshot) => {
    // Pages read in a sitting is end − start; without the start, the stats
    // had to guess from the previous session (Phase 14.4).
    if (startPage.current === null && next.currentPage > 0) startPage.current = next.currentPage;
    snap.current = next;
  }, []);

  const flush = useCallback(
    (itemId: string) => {
      const state = server.current;
      const latest = snap.current;
      const started = startedAt.current;
      server.current = null;
      snap.current = null;
      // Cancelling before a page is rendered is not a reading session.
      if (!configured || !state || state.itemId !== itemId || !latest) return;

      if (latest) {
        // Everything goes through the durable outbox (works offline, retries,
        // never duplicates); the local cache is updated to the final state so
        // the next open — online or not — starts from exactly this.
        const currentAnnotationIds = new Set(latest.annotations.map((a) => a.id));
        for (const id of state.annotationIds) {
          if (!currentAnnotationIds.has(id) && latest.removedAnnotations.has(id)) outbox.push({ kind: 'annotation.delete', annotationId: id, itemId });
        }
        // A late response can arrive just as Back closes the reader. Preserve
        // server entries that never made it into a rendered snapshot; only
        // an explicit removal is a delete, never a missing array entry.
        const rows = state.annotations.filter((a) => !currentAnnotationIds.has(a.id) && !latest.removedAnnotations.has(a.id));
        for (const a of latest.annotations) {
          // A new note gets its permanent id now — the server stores it as-is,
          // so a retried create is recognised rather than duplicated.
          const id = state.annotationIds.has(a.id) || isUuid(a.id) ? a.id : uuid();
          if (!state.annotationIds.has(a.id)) {
            outbox.push({
              kind: 'annotation.create',
              itemId,
              body: { ...annotationToCreate(a), id },
            });
          } else {
            const before = state.annotations.find(row => row.id === id);
            if (before) {
              const title = a.title ?? "", body = a.body ?? "", color = a.color ?? uiColor(before.color, a.kind);
              const changed = title !== (before.title ?? "") || body !== (before.body ?? "") || color !== uiColor(before.color, a.kind) || Boolean(a.tags?.length);
              if (changed) outbox.push({ kind: "annotation.update", itemId, annotationId: id,
                body: { body, title, color, ...(a.tags?.length ? { tags: a.tags } : {}) } });
            }
          }
          rows.push(annotationToRow(itemId, a, id));
        }

        const currentPages = new Set(latest.bookmarks.map((b) => b.page));
        for (const [page, id] of state.bookmarkIdByPage) {
          if (!currentPages.has(page) && latest.removedBookmarks.has(page)) outbox.push({ kind: 'bookmark.delete', bookmarkId: id });
        }
        const bookmarkRows = state.bookmarks.filter((b) => typeof b.page === 'number' && !currentPages.has(b.page) && !latest.removedBookmarks.has(b.page));
        for (const b of latest.bookmarks) {
          const known = state.bookmarkIdByPage.get(b.page);
          const id = known ?? (isUuid(b.id) ? b.id : uuid());
          if (!known) {
            outbox.push({
              kind: 'bookmark.create',
              itemId,
              body: { id, page: b.page, ...(b.title ? { title: b.title } : {}) },
            });
          }
          bookmarkRows.push({
            id,
            library_item_id: itemId,
            page: b.page,
            title: b.title ?? null,
            created_at: b.createdAt || new Date().toISOString(),
          });
        }
        // If notes were still loading when the reader closed, never replace
        // the durable cache with an incomplete snapshot. New notes still go
        // through the outbox above; no unknown server notes are deleted.
        if (state.baselineKnown || rows.length || bookmarkRows.length) writeReaderCache(itemId, rows, bookmarkRows);
      }

      outbox.push({
        kind: 'session',
        itemId,
        table: 'reading',
        body: {
          id: uuid(),
          started_at: started || new Date().toISOString(),
          ended_at: new Date().toISOString(),
          ...(startPage.current !== null ? { start_page: startPage.current } : {}),
          ...(latest ? { end_page: latest.currentPage } : {}),
        },
      });
    },
    [configured],
  );

  return useMemo(
    () => ({ begin, setServer, snapshot, flush }),
    [begin, setServer, snapshot, flush],
  );
}
