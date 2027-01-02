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
 *   - reconcile each snapshot against the loaded state and durably queue changes,
 *     then record a reading session on close.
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
  /** Stable UUID for any legacy non-UUID UI id. */
  localIds:Map<string,string>;
  tagsById:Map<string,string>;
}

export interface ReaderSync {
  /** Mark a reading session started for an item (resets tracked state). */
  begin: (itemId: string) => void;
  /** Record the loaded server annotations/bookmarks for later diffing. */
  setServer: (itemId: string, annotations: AnnotationRow[], bookmarks: Record<string, unknown>[]) => void;
  /** Persist incremental changes and retain the latest snapshot. */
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
    server.current = { itemId, baselineKnown: false, annotationIds: new Set(), bookmarkIdByPage: new Map(), annotations: [], bookmarks: [], localIds:new Map(),tagsById:new Map() };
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

  /** Save the diff on each reader snapshot, not just on close. The local
   * baseline advances only for successfully journaled operations. The close
   * still records exactly one reading session. */
  const persist=useCallback((state:ServerState,latest:ReaderSnapshot)=>{
    if(!configured)return;
    const itemId=state.itemId;
    const rows=[...state.annotations];
    const bookmarkRows=[...state.bookmarks];
    const stable=(id:string)=>{if(isUuid(id)||state.annotationIds.has(id))return id;let mapped=state.localIds.get(id);if(!mapped){mapped=uuid();state.localIds.set(id,mapped);}return mapped;};
    const currentIds=new Set(latest.annotations.map(a=>stable(a.id)));
    for(const raw of latest.removedAnnotations){
      const id=state.localIds.get(raw)??raw,index=rows.findIndex(a=>a.id===id);
      if(index>=0&&!currentIds.has(id)&&outbox.push({kind:'annotation.delete',annotationId:id,itemId})!==false){rows.splice(index,1);state.tagsById.delete(id);}
    }
    for(const a of latest.annotations){
      const id=stable(a.id),index=rows.findIndex(row=>row.id===id),before=rows[index];
      const title=a.title??'',body=a.body??'',color=a.color??uiColor(before?.color,a.kind);
      const tagKey=JSON.stringify(a.tags??[]);
      if(!before){
        if(outbox.push({kind:'annotation.create',itemId,body:{...annotationToCreate(a),id}})===false)continue;
      }else{
        const tagChanged=Boolean(a.tags?.length)&&state.tagsById.get(id)!==tagKey;
        const changed=title!==(before.title??'')||body!==(before.body??'')||color!==uiColor(before.color,a.kind)||tagChanged;
        if(!changed)continue;
        if(outbox.push({kind:'annotation.update',itemId,annotationId:id,body:{body,title,color,...(tagChanged?{tags:a.tags}: {})}})===false)continue;
      }
      state.tagsById.set(id,tagKey);
      const projected=annotationToRow(itemId,a,id);
      if(index<0)rows.push(projected);else rows[index]=projected;
    }
    const currentPages=new Set(latest.bookmarks.map(b=>b.page));
    for(const [page,id]of state.bookmarkIdByPage){
      if(!currentPages.has(page)&&latest.removedBookmarks.has(page)&&outbox.push({kind:'bookmark.delete',bookmarkId:id,itemId})!==false){
        const index=bookmarkRows.findIndex(b=>b.id===id);if(index>=0)bookmarkRows.splice(index,1);
      }
    }
    for(const b of latest.bookmarks){
      if(bookmarkRows.some(r=>r.page===b.page))continue;
      const id=isUuid(b.id)?b.id:stable(b.id);
      if(outbox.push({kind:'bookmark.create',itemId,body:{id,page:b.page,...(b.title?{title:b.title}:{})}})===false)continue;
      bookmarkRows.push({id,library_item_id:itemId,page:b.page,title:b.title??null,created_at:b.createdAt||new Date().toISOString()});
    }
    state.annotations=rows;state.bookmarks=bookmarkRows;
    state.annotationIds=new Set(rows.map(a=>a.id));
    state.bookmarkIdByPage=new Map(bookmarkRows.map(b=>[typeof b.page==='number'?b.page:-1,String(b.id)]));
    if(state.baselineKnown||rows.length||bookmarkRows.length)writeReaderCache(itemId,rows,bookmarkRows);
  },[configured]);

  const snapshot = useCallback((next: ReaderSnapshot) => {
    if (startPage.current === null && next.currentPage > 0) startPage.current = next.currentPage;
    snap.current = next;
    if(server.current)persist(server.current,next);
  }, [persist]);

  const flush = useCallback((itemId:string)=>{
    const state=server.current,latest=snap.current,started=startedAt.current;
    server.current=null;snap.current=null;
    if(!configured||!state||state.itemId!==itemId||!latest)return;
    persist(state,latest);
    outbox.push({kind:'session',itemId,table:'reading',body:{
      id:uuid(),started_at:started||new Date().toISOString(),ended_at:new Date().toISOString(),
      ...(startPage.current!==null?{start_page:startPage.current}:{}),end_page:latest.currentPage,
    }});
  },[configured,persist]);

  return useMemo(
    () => ({ begin, setServer, snapshot, flush }),
    [begin, setServer, snapshot, flush],
  );
}
