import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { isApiConfigured } from './env';
import { outbox, type OutboxOp } from './outbox';
import { onOfflineResume } from './offlineStore';

export type KnowledgeKind = 'Note' | 'Highlight' | 'Quote' | 'Summary' | 'Question' | 'Bookmark';

export interface KnowledgeEntry {
  id: string;
  kind: KnowledgeKind;
  text: string;
  anchorText?: string;
  heading?: string;
  bookTitle: string;
  /** A page number for a book, or a position in seconds for a podcast. */
  page: number;
  /** What the entry came from — a podcast's `page` is a timestamp. */
  sourceType?: 'book' | 'podcast' | 'article' | 'note';
  playbackSource?: 'youtube' | 'rss';
  playbackSourceId?: string;
  /** The library item it belongs to, its author/show, and cover. */
  sourceId?: string;
  creator?: string;
  cover?: string;
  date: string;
  updatedAt?: string;
  tone: string;
  tags: string[];
}

const COLOR_TONE: Record<string, string> = {
  lavender: 'lavender',
  cyan: 'cyan',
  mint: 'mint',
  coral: 'peach',
  yellow: 'lavender',
  peach: 'peach',
  monochrome: 'lavender',
};

function capitalize(value: string): KnowledgeKind {
  return (value.charAt(0).toUpperCase() + value.slice(1)) as KnowledgeKind;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
function numOr0(v: unknown): number {
  return typeof v === 'number' ? v : 0;
}

/** Supabase embeds library_items as an object (to-one) or a 1-element array. */
function sourceItem(row: Record<string, unknown>): Record<string, unknown> | undefined {
  const ref = row.library_items;
  if (!ref) return undefined;
  return (Array.isArray(ref) ? ref[0] : ref) as Record<string, unknown> | undefined;
}

function bookTitle(row: Record<string, unknown>): string {
  return str(sourceItem(row)?.title) ?? '';
}

function sourceType(row: Record<string, unknown>): KnowledgeEntry['sourceType'] {
  const raw = str(sourceItem(row)?.type);
  return raw === 'book' || raw === 'podcast' || raw === 'article' || raw === 'note'
    ? raw
    : undefined;
}

function sourceMeta(row: Record<string, unknown>) {
  const item = sourceItem(row);
  return {
    sourceId: str(row.library_item_id) ?? str(item?.id),
    creator: str(item?.creator) || undefined,
    cover: str(item?.cover_url) || undefined,
  };
}

function annotationToEntry(a: Record<string, unknown>): KnowledgeEntry {
  const kind = str(a.kind) ?? 'note';
  return {
    ...sourceMeta(a),
    id: `an-${String(a.id)}`,
    kind: capitalize(kind),
    text: str(a.body) || str(a.anchor_text) || '',
    anchorText: str(a.anchor_text),
    heading: str(a.title),
    bookTitle: bookTitle(a),
    page: numOr0(a.page),
    sourceType: sourceType(a),
    playbackSource: a.playback_source === "youtube" || a.playback_source === "rss" ? a.playback_source : undefined,
    playbackSourceId: str(a.playback_source_id),
    date: str(a.created_at) ?? '',
    updatedAt: str(a.updated_at),
    tone: COLOR_TONE[str(a.color) ?? ''] ?? 'lavender',
    tags: [kind],
  };
}

function bookmarkToEntry(b: Record<string, unknown>): KnowledgeEntry {
  const page = numOr0(b.page);
  return {
    ...sourceMeta(b),
    id: `bm-${String(b.id)}`,
    kind: 'Bookmark',
    text: str(b.title) || `Page ${page}`,
    bookTitle: bookTitle(b),
    page,
    sourceType: sourceType(b),
    date: str(b.created_at) ?? '',
    tone: 'lavender',
    tags: ['bookmark'],
  };
}

/** The real database id + kind behind a {@link KnowledgeEntry}, for deletion. */
export function entrySource(id: string): { kind: 'annotation' | 'bookmark'; id: string } | null {
  if (id.startsWith('an-')) return { kind: 'annotation', id: id.slice(3) };
  if (id.startsWith('bm-')) return { kind: 'bookmark', id: id.slice(3) };
  return null;
}

export interface KnowledgeState {
  /** Real entries from /knowledge, or null until a real response is available. */
  entries: KnowledgeEntry[] | null;
  pending: number;
  needsReview: number;
  status: 'loading' | 'loaded' | 'empty' | 'error';
  loading: boolean;
  /** True only for a quiet refresh while cached real entries remain visible. */
  refreshing: boolean;
  error: string | null;
  configured: boolean;
  retry: () => void;
}

/** Keep the last real response per signed-in user; prototype data never enters this cache. */
const cacheKey = (uid: string) => `mypro.knowledge.${uid}`;

function userId(): string | null {
  try {
    const raw = localStorage.getItem('mypro.session');
    return raw ? ((JSON.parse(raw) as { user?: { id?: string } }).user?.id ?? null) : null;
  } catch {
    return null;
  }
}

function readCache(uid: string | null): KnowledgeEntry[] | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(cacheKey(uid));
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(parsed) ? (parsed as KnowledgeEntry[]) : null;
  } catch {
    return null;
  }
}

function writeCache(uid: string | null, entries: KnowledgeEntry[]): void {
  if (!uid) return;
  try {
    localStorage.setItem(cacheKey(uid), JSON.stringify(entries));
  } catch {
    /* A full or blocked cache must never stop Knowledge from loading. */
  }
}

/** Reads /knowledge (all annotations + bookmarks across the library) server-side. */
export function projectKnowledge(entries: KnowledgeEntry[], ops: OutboxOp[]): KnowledgeEntry[] {
  let result=entries;
  for(const op of ops) {
    if(op.blocked) continue;
    if(op.kind==='knowledge.delete') result=result.filter(entry=>entry.id!==`an-${op.annotationId}`);
    if(op.kind==='knowledge.edit') result=result.map(entry=>entry.id===`an-${op.annotationId}`?{...entry,text:op.body}:entry);
  }
  return result;
}
export function useKnowledge(): KnowledgeState {
  const configured = isApiConfigured;
  const [uid] = useState(userId);
  // A cached *nonempty* response is useful immediately. A cached empty list
  // should not announce "nothing saved" before the fresh request completes.
  const [entries, setEntries] = useState<KnowledgeEntry[] | null>(() => {
    const cached = configured ? readCache(uid) : null;
    return cached?.length ? cached : null;
  });
  const latest = useRef(entries);
  const [status, setStatus] = useState<KnowledgeState['status']>(
    !configured || entries?.length ? 'loaded' : 'loading',
  );
  const [refreshing, setRefreshing] = useState(configured && Boolean(entries?.length));
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [ops,setOps]=useState(()=>outbox.pendingKnowledge());
  useEffect(()=> {
    const off=outbox.subscribe(()=>setOps(outbox.pendingKnowledge()));
    const refresh=onOfflineResume(()=>setAttempt(n=>n+1));
    const applied=outbox.onApplied((op,receipt)=>{
      if(userId()!==uid || (op.kind!=='knowledge.edit'&&op.kind!=='knowledge.delete')) return;
      const next=projectKnowledge(latest.current??[],[op]).map(entry=>entry.id===`an-${op.annotationId}`?{...entry,updatedAt:str((receipt as Record<string,unknown>).updated_at)}:entry);
      latest.current=next;setEntries(next);writeCache(uid,next);setAttempt(n=>n+1);
    });
    return()=>{off();refresh();applied();};
  },[uid]);

  useEffect(() => {
    if (!configured) return;
    let active = true;
    const hasSaved = Boolean(latest.current?.length);
    setRefreshing(hasSaved);
    if (!hasSaved) setStatus('loading');
    const run = async () => {
      setError(null);
      try {
        const data = await api.knowledge.get();
        if (!active || userId()!==uid) return;
        const mapped = [
          ...(data.annotations ?? []).map(annotationToEntry),
          ...(data.bookmarks ?? []).map(bookmarkToEntry),
        ];
        latest.current = mapped;
        setEntries(mapped);
        writeCache(uid, mapped);
        setStatus(mapped.length ? 'loaded' : 'empty');
      } catch (caught) {
        if (!active) return;
        setError(caught instanceof ApiError ? caught.message : 'Could not load your knowledge.');
        setStatus(hasSaved ? 'loaded' : 'error');
      } finally {
        if (active) setRefreshing(false);
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [configured, attempt, uid]);

  return {
    entries: entries ? projectKnowledge(entries,ops) : null,
    pending: ops.filter(op=>!op.blocked).length,
    needsReview: ops.filter(op=>op.blocked).length,
    status,
    loading: status === 'loading',
    refreshing,
    error,
    configured,
    retry: () => setAttempt((current) => current + 1),
  };
}
