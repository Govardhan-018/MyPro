/**
 * The offline outbox — every reading/listening change goes through here.
 *
 * Writes used to be fire-and-forget (`.catch(() => {})`): progress, notes and
 * bookmarks made offline, or while Render was waking up, were silently lost.
 * Now each change is appended to a durable queue (localStorage, scoped to the
 * signed-in user — it survives refresh, app kill and the Android WebView being
 * reclaimed) and drained in order when there is a connection.
 *
 *  - **Only the change** is queued, never the book; new operations are
 *    independently stored so receipts cannot erase concurrent appends.
 *  - **At-least-once:** an op leaves the queue only after
 *    the server accepted it, and creates carry a client uuid the server
 *    de-duplicates on (`insertOnce` / bookmark upsert). A sync interrupted
 *    mid-way simply resumes.
 *  - **Conflicts:** progress carries `position_at` (when it was recorded);
 *    render keeps the newest across devices (`isStalePosition`).
 *
 * The queue logic (`enqueue`, `drain`, `classify`) is pure and unit-tested.
 */
import { ApiError } from './api';
import { createApi, matchesLocalRevision, type LocalRevisionInput } from '@mypro/shared';
import { putLocalRevisionReceipt } from './localRevisionCache';
import { client,observedFetch } from './client';
import {connectionStatus} from './networkStatus';
import {unseal,putProtected,clearProtected,type ProtectedDomain,type Cipher} from './protectedOffline';
import {requestShellRearm as requestScheduleRearm} from './shell';
import type {DomainChange} from './domainOffline';
import { isApiConfigured } from './env';
import { readReaderCache, writeReaderCache, overlayKnowledgeAnnotations } from './readerCache';
import { importQueue, settleQueue, discardBlockedDomainChain } from './outboxDb';
import {releaseDraftAlarm,finishDraftAlarm,DraftAlarmElapsed} from './draftAlarm';
import { applyCalendarReceipt, offlineOwner, putSnapshot } from './offlineStore';

export type OutboxOp = (
  | {id:string;kind:'revision.save';itemId:string;body:LocalRevisionInput;at:string}
  | { id:string;kind:'domain.change';domain:ProtectedDomain;entityId:string;cipher:Cipher;at:string }
  | { id: string; kind: 'knowledge.edit'; itemId: string; annotationId: string; expected: string; body: string; at: string }
  | { id: string; kind: 'knowledge.delete'; itemId: string; annotationId: string; expected: string; at: string }
  | { id:string; kind:'calendar.change'; eventId:string; expected:string; action:'edit'|'delete'|'complete'|'uncomplete'; body?:Record<string,unknown>; base:import('./useCalendar').CalEvent; at:string }
  | { id: string; kind: 'calendar.create'; body: Record<string, unknown> & { id: string }; at: string }
  | { id:string; kind:'schedule.change'; scheduleId:string; action:'create'|'edit'|'delete'; expected?:string; input?:Record<string,unknown>; name:string; at:string }
  | { id:string; kind:'habit.metadata'; habitId:string; expected:string; patch:Partial<Pick<import('@mypro/shared').HabitInput,'title'|'icon'|'accent_color'>>; at:string }
  | { id: string; kind: 'habit.day'; habitId: string; date: string; done: boolean; before: boolean; at: string }
  | { id: string; kind: 'library.patch'; itemId: string; body: Record<string, unknown>; at: string }
  | { id: string; kind: 'annotation.create'; itemId: string; body: Record<string, unknown> & { id: string }; at: string }
  | { id: string; kind: 'annotation.update'; itemId: string; annotationId: string; body: { body: string; title?: string; color?: string; tags?: string[] }; at: string }
  | { id: string; kind: 'annotation.delete'; annotationId: string; itemId?: string; at: string }
  | { id: string; kind: 'bookmark.create'; itemId: string; body: { id: string; page: number; title?: string }; at: string }
  | { id: string; kind: 'bookmark.delete'; bookmarkId: string; itemId?:string; at: string }
  | {
      id: string;
      kind: 'session';
      itemId: string;
      table: 'reading' | 'listening';
      body: Record<string, unknown> & { id: string };
      at: string;
    }) & { blocked?: boolean; sequence?: number };

/** Distributes Omit over the union, so each variant keeps its own fields. */
export type NewOutboxOp = OutboxOp extends infer O ? (O extends OutboxOp ? Omit<O, 'id' | 'at'> : never) : never;

/** A uuid, from the platform when it has one. */
export function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // RFC 4122 v4 from getRandomValues (older WebViews).
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);

function mergePatch(older: Record<string, unknown>, newer: Record<string, unknown>) {
  const a = (older.details ?? {}) as Record<string, unknown>;
  const b = (newer.details ?? {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...older, ...newer };
  if (older.details || newer.details) merged.details = { ...a, ...b };
  // The position's timestamp is the newest one that carried a position.
  merged.position_at = newer.position_at ?? older.position_at;
  if (merged.position_at === undefined) delete merged.position_at;
  return merged;
}

/**
 * Add an op, collapsing what no longer needs sending. Pure.
 *  - Successive patches of one item merge into one (latest values win).
 *  - Deleting something still waiting to be created cancels both.
 */
export function enqueue(queue: OutboxOp[], op: OutboxOp): OutboxOp[] {
  if (op.kind === 'library.patch') {
    const i = queue.findIndex((q) => q.kind === 'library.patch' && q.itemId === op.itemId);
    if (i !== -1) {
      const prev = queue[i] as Extract<OutboxOp, { kind: 'library.patch' }>;
      const next = [...queue];
      next[i] = { ...prev, id: op.id, body: mergePatch(prev.body, op.body), at: op.at };
      return next;
    }
  }
  if (op.kind === 'annotation.delete' && !op.itemId) {
    const i = queue.findIndex((q) => q.kind === 'annotation.create' && q.body.id === op.annotationId);
    if (i !== -1) return queue.filter((_, n) => n !== i);
  }
  if (op.kind === 'bookmark.delete') {
    const i = queue.findIndex((q) => q.kind === 'bookmark.create' && q.body.id === op.bookmarkId);
    if (i !== -1) return queue.filter((_, n) => n !== i);
  }
  return [...queue, op];
}

/** What a failed send means for the queue. */
export type Verdict = 'retry' | 'drop' | 'done';

/**
 * Network trouble, a waking server, rate limits and an auth hiccup are worth
 * retrying; a rejected request is retained and blocked for review in runtime. A
 * delete of something already gone is simply done.
 */
export function classify(op: OutboxOp, error: unknown): Verdict {
  if (!(error instanceof ApiError)) return 'retry'; // fetch failed / offline
  const s = error.status;
  if (s === 404 && (op.kind === 'annotation.delete' || op.kind === 'bookmark.delete')) return 'done';
  if (s === 0 || s === 401 || s === 408 || s === 425 || s === 429 || s >= 500) return 'retry';
  return 'drop';
}

export interface DrainResult {
  sent: number;
  dropped: { op: OutboxOp; reason: string }[];
  /** Set when draining stopped early on a retryable failure. */
  stoppedOn: string | null;
}

/**
 * Send queued ops in order. The queue is re-read and re-written around every
 * op (`load`/`save`), so ops added meanwhile are kept and a crash mid-drain
 * loses nothing. Stops at the first retryable failure to preserve order.
 */
export async function drain(
  load: () => OutboxOp[] | Promise<OutboxOp[]>,
  save: (ops: OutboxOp[]) => void,
  send: (op: OutboxOp) => Promise<unknown>,
  onSent?: (op: OutboxOp, result: unknown) => void,
  preserveRejected = true,
  settle?: (op: OutboxOp, blocked: boolean) => void | Promise<void>,
): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, dropped: [], stoppedOn: null };
  const deferredRevisions=new Set<string>();
  for (;;) {
    const queue=await load();
    // If one protected domain conflicts, preserve its causal chain but allow
    // unrelated domains to sync. Legacy queue ordering remains strict.
    const blocked=queue.filter((q):q is Extract<OutboxOp,{kind:'domain.change'}>=>!!q.blocked&&q.kind==='domain.change');
    const op=queue.find(q=>!(q.kind==='revision.save'&&(q.blocked||deferredRevisions.has(q.id)))&&(q.kind!=='domain.change'||!blocked.some(b=>b.domain===q.domain&&(q.domain==='ledger'||b.entityId===q.entityId))));
    if (!op) {if(queue.length&&!result.stoppedOn)result.stoppedOn='A saved change needs review';return result;}
    if (op.blocked) { result.stoppedOn = 'A saved change needs review'; return result; }
    let verdict: Verdict = 'done';
    let outcome: unknown;
    try {
      outcome = await send(op);
    } catch (error) {
      verdict = classify(op, error);
      if (verdict === 'retry') {
        result.stoppedOn = error instanceof Error ? error.message : String(error);
        // Immutable revision uploads have no causal dependency on calendar,
        // habits or reader writes. A missing migration must not stall them.
        if(op.kind==='revision.save'){deferredRevisions.add(op.id);continue;}
        return result;
      }
      if (verdict === 'drop') {
        result.dropped.push({ op, reason: error instanceof Error ? error.message : String(error) });
        if (preserveRejected) {
          if (settle) await settle(op, true); else save((await load()).map(q => q.id === op.id ? { ...q, blocked: true } : q));
          result.stoppedOn = 'A saved change needs review';
          if(op.kind==='domain.change'||op.kind==='revision.save')continue;
          return result;
        }
      }
    }
    // Remove exactly this op (by id) — not "the first", which may have changed.
    if (settle) await settle(op, false); else save((await load()).filter((q) => q.id !== op.id));
    if (verdict === 'done') {
      result.sent += 1;
      onSent?.(op, outcome);
    }
  }
}

/* ------------------------------------------------------------------ */
/* runtime: one outbox per signed-in user                               */
/* ------------------------------------------------------------------ */

export interface OutboxStatus {
  pending: number;
  syncing: boolean;
  online: boolean;
  lastError: string | null;
  lastSyncedAt: string | null;
  /** Changes the server refused (retained until explicit review). */
  rejected: number;
}

const SESSION_KEY = 'mypro.session';

/** The signed-in user's id, read synchronously from the stored session. */
function currentUserId(): string | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? ((JSON.parse(raw) as { user?: { id?: string } }).user?.id ?? null) : null;
  } catch {
    return null;
  }
}

const keyFor = (uid: string) => `mypro.outbox.${uid}`;

function readQueue(uid: string | null): OutboxOp[] {
  if (!uid || offlineOwner() !== uid) return [];
  try {
    return readQueueStrict(uid);
  } catch {
    return [];
  }
}

const opPrefix = (uid: string) => `mypro.outbox.${uid}.op.`;
const opKey = (uid: string, id: string) => opPrefix(uid) + id;
function validateQueue(parsed: unknown): OutboxOp[] {
  if (!Array.isArray(parsed) || parsed.some(q => !q || typeof q.id !== 'string' || typeof q.kind !== 'string')) throw new Error('Saved sync queue needs recovery');
  return parsed as OutboxOp[];
}
function readLegacy(uid: string): OutboxOp[] {
  const raw = localStorage.getItem(keyFor(uid));
  return validateQueue(raw ? JSON.parse(raw) : []);
}
/** New ops are independent persistent records. Two tabs cannot overwrite each
 * other's appended ops, and receipt removal never rewrites unrelated ops.
 * The legacy array is drained in place before new ops; no copy or dual drain. */
function readSpool(uid: string): OutboxOp[] {
  const legacy = readLegacy(uid);
  const ops = new Map<string,OutboxOp>();
  const prefix = opPrefix(uid);
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    const [op] = validateQueue([JSON.parse(raw)]);
    if (key !== opKey(uid,op.id)) throw new Error('Saved sync queue needs recovery');
    ops.set(op.id,op);
  }
  for (const op of legacy) ops.delete(op.id);
  return [...legacy,...[...ops.values()].sort((a,b)=>(a.sequence??0)-(b.sequence??0)||a.id.localeCompare(b.id))];
}
// An in-memory view is only a projection. During startup or a power loss the
// immutable localStorage journal is still authoritative until its IDB commit.
let mirrorOwner:string|null=null;
let mirror:OutboxOp[]=[];
const migrationMarker=(uid:string)=>`mypro.outbox.migrated.${uid}`;
function signalQueueChange(uid:string){try{localStorage.setItem(`mypro.outbox.changed.${uid}`,uuid());}catch{/* already committed */}}
const transportLock=(_uid:string)=>'mypro-outbox';
function queueLocks():LockManager|undefined{return typeof navigator==='undefined'?undefined:navigator.locks;}
function owned(uid:string){return currentUserId()===uid&&offlineOwner()===uid;}
function readQueueStrict(uid:string):OutboxOp[]{
  const spool=readSpool(uid), persisted=mirrorOwner===uid?mirror:[];
  const ids=new Set(persisted.map(op=>op.id));
  return [...persisted,...spool.filter(op=>!ids.has(op.id))];
}
async function importSpool(uid:string):Promise<void>{
  if(!owned(uid))throw new Error('Account changed');
  // Capture the precise journal version. Do not remove newly appended or
  // changed records after the asynchronous transaction commits.
  const old=localStorage.getItem(keyFor(uid));
  const raw=new Map<string,string>();
  for(const k of Object.keys(localStorage))if(k.startsWith(opPrefix(uid))){
    const value=localStorage.getItem(k);if(value!==null)raw.set(k,value);
  }
  const spool=readSpool(uid);
  // Mark before the first transaction: a crash immediately after IDB commits
  // must not allow a subsequent startup to fall back to the partial spool.
  localStorage.setItem(migrationMarker(uid),'1');
  const saved=await importQueue(uid,spool);
  if(!owned(uid))throw new Error('Account changed');
  mirrorOwner=uid;mirror=saved;
  if(old!==null&&localStorage.getItem(keyFor(uid))===old)localStorage.removeItem(keyFor(uid));
  for(const [k,value]of raw)if(localStorage.getItem(k)===value)localStorage.removeItem(k);
  // Never transport while any migrated journal item is still present.
  const persisted=new Set(saved.map(op=>op.id));
  if(readSpool(uid).some(op=>persisted.has(op.id)))throw new Error('Sync journal cleanup incomplete');
}
async function refreshDurableQueue():Promise<void>{
  const uid=currentUserId();if(!uid||!owned(uid))return;
  const locks=queueLocks();
  if(!locks||!globalThis.indexedDB){
    if(localStorage.getItem(migrationMarker(uid)))publish({lastError:'Sync storage unavailable; saved changes retained'});
    return;
  }
  try{await locks.request(transportLock(uid),()=>importSpool(uid));if(owned(uid))publish({});}
  catch{if(owned(uid))publish({lastError:'Sync storage unavailable; saved changes retained'});}
}

function settleRuntime(uid: string, op: OutboxOp, blocked: boolean) {
  if (currentUserId() !== uid || offlineOwner() !== uid) throw new Error('Account changed');
  const key = opKey(uid,op.id), raw = localStorage.getItem(key);
  if (raw !== null) {
    if (blocked) localStorage.setItem(key,JSON.stringify({...op,blocked:true}));
    else localStorage.removeItem(key);
    return;
  }
  const legacy = readLegacy(uid);
  const updated = blocked ? legacy.map(q=>q.id===op.id?{...q,blocked:true}:q) : legacy.filter(q=>q.id!==op.id);
  if (!writeQueue(uid,updated)) throw new Error('Could not save sync receipt');
}

function writeQueue(uid: string | null, ops: OutboxOp[]): boolean {
  if (!uid) return false;
  try {
    if (ops.length) localStorage.setItem(keyFor(uid), JSON.stringify(ops));
    else localStorage.removeItem(keyFor(uid));
    return true;
  } catch {
    return false;
  }
}

async function sendOp(op: OutboxOp, uid: string): Promise<unknown> {
  const assertOwner = () => { if (currentUserId() !== uid || offlineOwner() !== uid) throw new Error('Account changed'); };
  assertOwner();
  // Bind every token acquisition/retry to the owner, not whichever account
  // happens to be signed in when a delayed refresh finishes.
  const { api } = createApi(client.env, {
    async getAccessToken() {
      assertOwner();
      const token = await client.auth.getAccessToken();
      assertOwner();
      if ((await client.auth.getSession())?.user.id !== uid) throw new Error('Account changed');
      assertOwner();
      return token;
    },
    async handleUnauthorized(token) {
      assertOwner();
      const renewed=await client.auth.handleUnauthorized(token);
      assertOwner();
      if((await client.auth.getSession())?.user.id!==uid) throw new Error('Account changed');
      return renewed;
    },
    async getSession(){assertOwner();const session=await client.auth.getSession();assertOwner();return session?.user.id===uid?session:null;},
  },observedFetch);
  switch (op.kind) {
    case 'revision.save': {
      const row=await api.reader.saveLocalRevision(op.itemId,op.body);
      assertOwner();
      if(!matchesLocalRevision(row,op.itemId,op.body))throw new ApiError('Revision receipt mismatch; device note retained',409);
      // Commit the exact confirmed note locally before removing its queue item.
      // If the app dies here, the UUID makes replay harmless.
      await putLocalRevisionReceipt(uid,row);
      assertOwner();
      return row;
    }
    case 'domain.change': {
      const change=await unseal<DomainChange>(uid,'operation:'+op.id,op.cipher);
      assertOwner();
      const base={operation:op.id,expected:change.expected,previous:change.previous};
      let result:{id:string};let rows:unknown[];
      if(op.domain==='health'){
        result=await api.health.offlineChange(op.entityId,{...base,action:change.action,payload:change.payload,update:change.update});
        assertOwner();rows=await api.health.records();
      }else if(op.domain==='ledger'){
        result=await api.ledger.offlineChange(op.entityId,{...base,action:change.action,payload:change.payload});
        assertOwner();rows=await api.ledger.list();
      }else{
        result=await api.schedules.offlineChange(op.entityId,{...base,action:change.action as 'create'|'edit'|'delete',input:change.action==='delete'?undefined:change.payload,queued_at:op.at});
        assertOwner();rows=await api.schedules.list();
        requestScheduleRearm();
      }
      assertOwner();
      if(result.id!==op.entityId)throw new ApiError('Mutation receipt mismatch',409);
      if(!await putProtected(uid,op.domain,rows))throw new Error('Device receipt storage raced; retry');
      return result;
    }
    case 'knowledge.edit':
    case 'knowledge.delete': {
      const receipt=await api.reader.mutateOfflineAnnotation(op.annotationId,op.kind==='knowledge.edit'
        ? {action:'edit',expected:op.expected,body:op.body}
        : {action:'delete',expected:op.expected});
      assertOwner();
      if (receipt.id!==op.annotationId || (op.kind==='knowledge.edit' ? receipt.body!==op.body : receipt.deleted!==true))
        throw new Error('Annotation receipt not confirmed');
      const cached=readReaderCache(op.itemId);
      if(cached && !writeReaderCache(op.itemId,overlayKnowledgeAnnotations(cached.annotations,[op]),cached.bookmarks)) throw new Error('Could not persist annotation receipt');
      const key=`mypro.knowledge.${uid}`;
      const raw=localStorage.getItem(key);
      if(raw){
        const rows:unknown=JSON.parse(raw);
        if(Array.isArray(rows)){
          const updated=op.kind==='knowledge.delete'?rows.filter(e=>e.id!==`an-${op.annotationId}`):
            rows.map(e=>e.id===`an-${op.annotationId}`?{...e,text:op.body,updatedAt:receipt.updated_at}:e);
          localStorage.setItem(key,JSON.stringify(updated));
        }
      }
      return receipt;
    }
    case 'calendar.change': {
      const row=await api.calendar.changeOfflineEvent(op.eventId,{operation:op.id,expected:op.expected,action:op.action,patch:op.body});
      assertOwner();
      if(row.id!==op.eventId || (op.action==='delete' && row.deleted!==true)) throw new Error('Calendar mutation receipt not confirmed');
      await applyCalendarReceipt(row);
      return row;
    }
    case 'calendar.create': {
      try{await releaseDraftAlarm(uid,op.body.id);}catch(e){if(e instanceof DraftAlarmElapsed)throw new ApiError(e.message,409);throw e;}
      assertOwner();
      const row = await api.calendar.createOfflineEvent(op.body);
      assertOwner();
      if (row.id !== op.body.id) throw new Error('Calendar draft receipt did not match');
      await applyCalendarReceipt(row);
      finishDraftAlarm(uid,op.body.id);
      return row;
    }
    case 'schedule.change': {
      const result=await api.schedules.offlineChange(op.scheduleId,{operation:op.id,action:op.action,expected:op.expected,input:op.input,legacy_queued_at:op.at});
      assertOwner();
      if(result.id!==op.scheduleId||op.action==='delete'&&(!('deleted' in result)||!result.deleted))throw new ApiError('Schedule receipt not confirmed',409);
      const list=await api.schedules.list();assertOwner();
      if(op.action==='delete'?list.some(s=>s.id===op.scheduleId):!list.some(s=>s.id===op.scheduleId))throw new ApiError('Schedule changed during sync',409);
      if(!await putProtected(uid,'schedules',list))throw new Error('Could not persist schedule receipt');
      return result;
    }
    case 'habit.metadata': {
      const receipt=await api.habits.editOfflineMetadata(op.habitId,{expected:op.expected,patch:op.patch});
      assertOwner();
      const matches=(h:import('@mypro/shared').HabitRow)=>h.id===op.habitId&&!h.archived&&Object.entries(op.patch).every(([k,v])=>h[k as keyof typeof h]===v);
      if(!matches(receipt.habit))throw new ApiError('Habit edit not confirmed',409);
      const list=await api.habits.list();assertOwner();
      if(!list.habits.some(matches))throw new ApiError('Habit changed during sync',409);
      if(!await putSnapshot('habits',list))throw new Error('Could not persist habit receipt');
      return receipt;
    }
    case 'habit.day': {
      const current = await api.habits.get(op.habitId);
      assertOwner();
      if (current.habit.logs.includes(op.date) === op.done) {
        const list = await api.habits.list();
        assertOwner();
        if (!list.habits.some(h => h.id === op.habitId && h.logs.includes(op.date) === op.done)) throw new ApiError('Habit changed during sync',409);
        if (!await putSnapshot('habits',list)) throw new Error('Could not persist habit receipt');
        return current;
      }
      if (current.today !== op.date || current.habit.logs.includes(op.date) !== op.before)
        throw new ApiError('Habit date or state changed — review the saved change', 409);
      const receipt = await api.habits.toggleToday(op.habitId, { date: op.date, done: op.done });
      assertOwner();
      if (receipt.habit.logs.includes(op.date) !== op.done) throw new Error('Habit receipt did not confirm the change');
      const list = await api.habits.list();
      assertOwner();
      if (!list.habits.some(h => h.id === op.habitId && h.logs.includes(op.date) === op.done)) throw new ApiError('Habit changed during sync',409);
      if (!await putSnapshot('habits',list)) throw new Error('Could not persist habit receipt');
      return receipt;
    }
    case 'library.patch':
      return api.library.update(op.itemId, op.body);
    case 'annotation.create':
      return api.reader.createAnnotation(op.itemId, op.body as never);
    case 'annotation.update':
      return api.reader.updateAnnotation(op.annotationId,op.body);
    case 'annotation.delete':
      return api.reader.deleteAnnotation(op.annotationId);
    case 'bookmark.create':
      return api.reader.createBookmark(op.itemId, op.body);
    case 'bookmark.delete':
      return api.reader.deleteBookmark(op.bookmarkId);
    case 'session':
      return op.table === 'listening'
        ? api.reader.listeningSession(op.itemId, op.body)
        : api.reader.readingSession(op.itemId, op.body);
  }
}

type Listener = (status: OutboxStatus) => void;
type AppliedListener = (op: OutboxOp, result: unknown) => void;

const listeners = new Set<Listener>();
const appliedListeners = new Set<AppliedListener>();
let status: OutboxStatus = {
  pending: 0,
  syncing: false,
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  lastError: null,
  lastSyncedAt: null,
  rejected: 0,
};
let running: Promise<void> | null = null;
let again = false;
let timer: number | undefined;
let retryTimer: number | undefined;
let retryDelay = 5_000;

function publish(patch: Partial<OutboxStatus>) {
  const queue = readQueue(currentUserId());
  status = { ...status, ...patch, pending: queue.length, rejected: queue.filter(q => q.blocked).length };
  connectionStatus.syncing(status.pending>status.rejected);
  for (const l of listeners) l(status);
}

export const outbox = {
  /** Queue a change and try to send it shortly. */
  push(op: NewOutboxOp, operationId?:string): boolean {
    const uid = currentUserId();
    if (!uid || offlineOwner() !== uid || !isApiConfigured) return false;
    const full = { ...op, id: operationId??uuid(), at: new Date().toISOString() } as OutboxOp;
    // Atomic append. The optimistic projection is derived from precisely this
    // record; no separate mutable projection needs to be committed.
    try {
      const queue = readQueueStrict(uid);
      const sequence = queue.reduce((m,o)=>Math.max(m,o.sequence??0),0)+1;
      localStorage.setItem(opKey(uid,full.id),JSON.stringify({...full,sequence}));
    } catch { publish({lastError:'Device storage unavailable; change not queued'}); return false; }
    publish({});
    if(globalThis.indexedDB&&queueLocks())void refreshDurableQueue();
    outbox.flushSoon();
    return true;
  },

  /** A protected form is acknowledged only after its IndexedDB transaction
   * commits. Never depend on an asynchronous spool import after process death. */
  async pushDomain(op: Extract<NewOutboxOp,{kind:'domain.change'}>,id:string):Promise<boolean>{
    const uid=currentUserId();if(!uid||!owned(uid)||!isApiConfigured)return false;
    const full={...op,id,at:new Date().toISOString()} as OutboxOp;
    const work=async()=>{if(!owned(uid))return false;
      const saved=await importQueue(uid,[full]);if(!owned(uid))return false;
      mirrorOwner=uid;mirror=saved;signalQueueChange(uid);publish({});return true;
    };
    try{const locks=queueLocks();if(!locks)return false;
      // IDB serializes appends and receipt settlement; never wait for a
      // network request to finish before accepting a local form. The caller
      // already holds the owner-specific domain writer lock.
      const ok=await work();if(ok)outbox.flushSoon();return ok;
    }catch{return false;}
  },

  /** Only an explicit logout may clean private data, and only when the
   * durable queue proves there is nothing unsent. An auth expiry never calls
   * this. Lock writers and the transport before checking, not a stale mirror. */
  async purgeProtectedIfClean(uid:string):Promise<boolean>{
    const locks=queueLocks();
    if(!locks||!globalThis.indexedDB)return false; // cannot prove safe
    return locks.request('mypro-domain-write:'+uid,()=>locks.request(transportLock(uid),async()=>{
      if(currentUserId()===uid||offlineOwner()===uid)return false;
      const journal=readSpool(uid),rows=await importQueue(uid,[]);
      if(currentUserId()===uid||offlineOwner()===uid||[...journal,...rows].some(op=>op.kind==='domain.change'))return false;
      await clearProtected(uid);
      return true;
    }));
  },
  pendingDomain(domain:ProtectedDomain){return readQueue(currentUserId()).filter((op):op is Extract<OutboxOp,{kind:'domain.change'}>=>op.kind==='domain.change'&&op.domain===domain);},
  pendingKnowledge(): OutboxOp[] { return readQueue(currentUserId()).filter(op=>op.kind==='knowledge.edit'||op.kind==='knowledge.delete'); },
  pendingCalendar(): OutboxOp[] { return readQueue(currentUserId()).filter(op => op.kind === 'calendar.create' || op.kind === 'calendar.change'); },
  pendingSchedules(): Extract<OutboxOp,{kind:'schedule.change'}>[] {return readQueue(currentUserId()).filter((op):op is Extract<OutboxOp,{kind:'schedule.change'}>=>op.kind==='schedule.change');},
  pendingHabits(): OutboxOp[] { return readQueue(currentUserId()).filter(op => op.kind === 'habit.day'||op.kind==='habit.metadata'); },
  blocked(): OutboxOp[] { return readQueue(currentUserId()).filter(op => op.blocked); },
  async discardBlocked(id:string):Promise<boolean>{return resolveBlocked(id,'remove');},
  async retryBlocked(id:string):Promise<boolean>{return resolveBlocked(id,'retry');},
  /** Hydrate the durable queue before opening authenticated views. */
  async hydrate():Promise<void>{
    const uid=currentUserId();
    if(!uid||!owned(uid)){mirrorOwner=null;mirror=[];return;}
    mirrorOwner=null;mirror=[];
    // Read the snapshot without waiting for a long network drain in another
    // tab. Migration/transport still uses the cross-tab lock.
    if(globalThis.indexedDB&&queueLocks()){
      try{
        const saved=await importQueue(uid,[]);
        if(owned(uid)){mirrorOwner=uid;mirror=saved;publish({});void refreshDurableQueue();}
      }catch{if(owned(uid))publish({lastError:'Sync storage unavailable; saved changes retained'});}
    }else if(localStorage.getItem(migrationMarker(uid)))publish({lastError:'Sync storage unavailable; saved changes retained'});
  },

  /** Ops waiting for a given item (so a fresh load does not hide local edits). */
  pendingFor(itemId: string): OutboxOp[] {
    return readQueue(currentUserId()).filter((op) => 'itemId' in op && op.itemId === itemId);
  },

  pendingItemIds(): Set<string> {
    const ids = new Set<string>();
    for (const op of readQueue(currentUserId())) if ('itemId' in op && op.itemId) ids.add(op.itemId);
    return ids;
  },

  flushSoon(delay = 1200): void {
    if (typeof window === 'undefined') return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void outbox.flush(), delay);
  },

  /** Drain now. Single-flight in this tab; serialised across tabs when the platform allows. */
  flush(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    const uid = currentUserId();
    if (!uid || offlineOwner() !== uid || !isApiConfigured) return Promise.resolve();
    if(navigator.onLine===false)return refreshDurableQueue();
    running = (async () => {
      do {
        again = false;
        publish({ syncing: true });
        const locks=queueLocks(), useDb=!!locks&&!!globalThis.indexedDB;
        const work = async () => {
          if(!owned(uid))throw new Error('Account changed');
          if(useDb)await importSpool(uid);
          else if(localStorage.getItem(migrationMarker(uid)))throw new Error('Sync storage unavailable; saved changes retained');
          return drain(
            async () => {
              if(!owned(uid))throw new Error('Account changed');
              if(!useDb)return readSpool(uid);
              // Protected writes can commit while transport is in flight. Read
              // the committed queue, never a potentially stale tab mirror.
              const saved=await importQueue(uid,[]);
              if(!owned(uid))throw new Error('Account changed');
              mirror=saved;mirrorOwner=uid;return saved;
            },
            (ops) => {if(!writeQueue(uid,ops))throw new Error('Could not persist sync receipt');},
            op => sendOp(op,uid),
            (op,result)=>{if(owned(uid))appliedListeners.forEach(l=>l(op,result));},
            true,
            async(op,blocked)=>{
              if(!owned(uid))throw new Error('Account changed');
              if(useDb){const saved=await settleQueue(uid,op.id,blocked?'block':'remove');if(!owned(uid))throw new Error('Account changed');mirror=saved;mirrorOwner=uid;signalQueueChange(uid);}
              else settleRuntime(uid,op,blocked);
            },
          );
        };
        const result=locks?await locks.request(transportLock(uid),work):await work();
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        publish({
          syncing: false,
          online: !offline,
          lastError: result.stoppedOn,
          lastSyncedAt: result.sent ? new Date().toISOString() : status.lastSyncedAt,
          rejected: status.rejected + result.dropped.length,
        });
        // Never log personal payloads or discard a permanently rejected write.
        window.clearTimeout(retryTimer);
        if (result.stoppedOn && !offline && readQueue(uid).some(q => !q.blocked)) {
          // Back off while the server is unhappy; "online" retries at once.
          retryTimer = window.setTimeout(() => void outbox.flush(), retryDelay);
          retryDelay = Math.min(retryDelay * 2, 5 * 60_000);
        } else {
          retryDelay = 5_000;
        }
      } while (again);
    })().catch(() => { publish({ syncing: false, lastError: 'Sync paused; saved changes retained' }); }).finally(() => {
      running = null;
    });
    return running;
  },

  status(): OutboxStatus {
    const q = readQueue(currentUserId());
    return { ...status, pending: q.length, rejected: q.filter(op => op.blocked).length };
  },

  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },

  /** Called with each op the server accepted, and what it returned. */
  onApplied(listener: AppliedListener): () => void {
    appliedListeners.add(listener);
    return () => void appliedListeners.delete(listener);
  },
};

async function resolveBlocked(id:string,action:'remove'|'retry'):Promise<boolean>{
  const uid=currentUserId();if(!uid||!owned(uid))return false;
  const locks=queueLocks();
  try{
    const work=async()=>{
      const useDb=!!locks&&!!globalThis.indexedDB;
      if(useDb)await importSpool(uid);
      else if(localStorage.getItem(migrationMarker(uid)))return false;
      const op=readQueueStrict(uid).find(q=>q.id===id&&q.blocked);if(!op||!owned(uid))return false;
      if(op.kind==='calendar.create'&&action==='remove'){await releaseDraftAlarm(uid,op.body.id,true);if(!owned(uid))return false;}
      if(useDb){const saved=action==='remove'&&op.kind==='domain.change'
        ?await discardBlockedDomainChain(uid,id):await settleQueue(uid,id,action);
        if(!owned(uid))return false;mirrorOwner=uid;mirror=saved;signalQueueChange(uid);}
      else if(action==='remove')settleRuntime(uid,op,false);
      else {const key=opKey(uid,id);if(localStorage.getItem(key)!==null)localStorage.setItem(key,JSON.stringify({...op,blocked:false}));else if(!writeQueue(uid,readLegacy(uid).map(q=>q.id===id?{...q,blocked:false}:q)))return false;}
      if(op.kind==='calendar.create'&&action==='remove')finishDraftAlarm(uid,op.body.id);
      publish({lastError:null});outbox.flushSoon(0);return true;
    };
    // Same lock order as explicit cleanup; no concurrent protected form may
    // append a dependent while the user discards its parent.
    return locks?await locks.request('mypro-domain-write:'+uid,()=>locks.request(transportLock(uid),work)):await work();
  }catch{return false;}
}

let started = false;

/**
 * Wire the triggers once: back online, back to the foreground (the Android
 * shell also sends `mypro:resume`), and on the way to the background (the
 * last chance before the app may be killed). Called from main.tsx.
 */
export function startOutbox(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const kick = () => void outbox.flush();
  window.addEventListener('online', () => {
    publish({ online: true });
    kick();
  });
  window.addEventListener('offline', () => publish({ online: false }));
  window.addEventListener('mypro:resume', kick);
  window.setInterval(() => { if (document.visibilityState === 'visible') kick(); }, 60_000);
  document.addEventListener('visibilitychange', kick);
  window.addEventListener('pagehide', kick);
  // Another tab changed the queue (or this user's session arrived).
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_KEY) publish({ lastError:null,lastSyncedAt:null });
    if (event.key?.startsWith('mypro.outbox.')) {publish({});if(!running)void refreshDurableQueue();}
  });
  publish({});
  outbox.flushSoon(2_000);
}
