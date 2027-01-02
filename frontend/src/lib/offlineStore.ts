/**
 * Owner-scoped, rebuildable local snapshots. Not a credential store and not a
 * general HTTP cache. Health, finance, chat, Gmail and secret settings are
 * intentionally not admitted. Existing media/reader stores stay untouched.
 */
export type SnapshotKey = 'habits' | 'schedules' | 'profile' | `calendar:${string}` | 'reading-sessions' | 'listening-sessions' | `reader-ai:${string}`;
export interface Snapshot<T> { value: T; savedAt: string }
interface StoredSnapshot<T> extends Snapshot<T> { owner: string; key: SnapshotKey }
const DB = 'mypro-offline-v1';
const STORE = 'snapshots';
const allowed = (key: SnapshotKey) => ['habits','schedules','profile','reading-sessions','listening-sessions'].includes(key) || /^calendar:[^/]{1,100}$/.test(key) || /^reader-ai:[a-zA-Z0-9_-]{1,100}$/.test(key);
function assertKey(key: SnapshotKey) { if (!allowed(key)) throw new Error('This data is not eligible for local snapshots'); }
let owner: string | null = null;
let generation = 0;
const latestRefresh = new Map<SnapshotKey,symbol>();
export function setOfflineOwner(next: string | null) {
  if (next !== owner) { owner = next; generation++; latestRefresh.clear(); }
}
export function offlineOwner() { return owner; }
export function offlineGeneration(){return generation;}
/** A ticket is invalidated on logout/account switch, including switch-away-and-back. */
function ticket() { return { owner, generation }; }
function valid(t: ReturnType<typeof ticket>) { return t.owner === owner && t.generation === generation; }

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('Offline storage unavailable'));
    const request = indexedDB.open(DB, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE, { keyPath: ['owner', 'key'] });
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => { blocked = true; reject(new Error('Offline storage upgrade blocked')); };
  });
}
async function transaction<T>(mode: IDBTransactionMode, make: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try { tx = db.transaction(STORE, mode); } catch (e) { db.close(); reject(e); return; }
    let request: IDBRequest<T>;
    try { request = make(tx.objectStore(STORE)); } catch (e) { tx.abort(); db.close(); reject(e); return; }
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onabort = tx.onerror = () => { db.close(); reject(tx.error ?? request.error ?? new Error('Offline storage transaction failed')); };
  });
}
export async function getSnapshot<T>(key: SnapshotKey): Promise<Snapshot<T> | null> {
  assertKey(key);
  const t = ticket();
  if (!t.owner) return null;
  const row = await transaction<StoredSnapshot<T> | undefined>('readonly', s => s.get([t.owner!, key]));
  if (!valid(t) || !row || row.owner !== t.owner || row.key !== key) return null;
  return { value: row.value, savedAt: row.savedAt };
}
export async function putSnapshot<T>(key: SnapshotKey, value: T, refreshToken?:symbol): Promise<boolean> {
  assertKey(key);
  const t = ticket();
  if (!t.owner) return false;
  if(refreshToken===undefined) latestRefresh.delete(key);
  await transaction('readwrite', s => {
    if (!valid(t)) throw new Error('Account changed');
    if(refreshToken!==undefined && latestRefresh.get(key)!==refreshToken) throw new Error('Snapshot superseded');
    return s.put({ owner: t.owner!, key, value, savedAt: new Date().toISOString() } satisfies StoredSnapshot<T>);
  });
  return valid(t);
}
export async function removeSnapshot(key: SnapshotKey): Promise<void> {
  assertKey(key);
  const t = ticket();
  if (!t.owner) return;
  latestRefresh.delete(key);
  await transaction('readwrite', s => {
    if (!valid(t)) throw new Error('Account changed');
    return s.delete([t.owner!, key]);
  });
}

/**
 * Hydrate the confirmed snapshot first, then revalidate. A missing snapshot is
 * not an empty response. Never cache a rejection or publish across account
 * changes. IndexedDB failure won't prevent a successful online read.
 */
export async function readSnapshotFirst<T>(
  key: SnapshotKey, fetchFresh: () => Promise<T>, onCached: (snapshot: Snapshot<T>) => void,
): Promise<T> {
  assertKey(key);
  const t = ticket();
  const revision=Symbol(key);
  latestRefresh.set(key,revision);
  if (t.owner) {
    let saved: Snapshot<T> | null = null;
    try { saved = await getSnapshot<T>(key); } catch { /* online fallback */ }
    if (!valid(t)) throw new Error('Account changed');
    if (saved) onCached(saved);
  }
  if (!valid(t)) throw new Error('Account changed');
  try {
    const result = await fetchFresh();
    if (!valid(t)) throw new Error('Account changed');
    if (t.owner && latestRefresh.get(key)===revision) {
      try { await putSnapshot(key, result, revision); } catch { /* not a promised durable write */ }
    }
    if (!valid(t)) throw new Error('Account changed');
    return result;
  } finally {
    if(latestRefresh.get(key)===revision) latestRefresh.delete(key);
  }
}
export function onOfflineResume(refresh: () => void): () => void {
  window.addEventListener('online', refresh);
  window.addEventListener('mypro:resume', refresh);
  return () => {
    window.removeEventListener('online', refresh);
    window.removeEventListener('mypro:resume', refresh);
  };
}


/** Apply an acknowledged calendar mutation to every existing owner window.
 * The durable queue is only removed after this transaction commits. Never
 * manufacture a new complete window from a single event receipt. */
export async function applyCalendarReceipt(row:Record<string,unknown>):Promise<void> {
  const t=ticket();
  if(!t.owner || typeof row.id!=='string') throw new Error('Calendar receipt lacks owner or id');
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite');
    tx.oncomplete=()=>{db.close();valid(t)?resolve():reject(new Error('Account changed'));};
    tx.onerror=tx.onabort=()=>{db.close();reject(tx.error??new Error('Could not store calendar receipt'));};
    const store=tx.objectStore(STORE), request=store.openCursor();
    request.onsuccess=()=>{
      const cursor=request.result;
      if(!cursor)return;
      if(!valid(t)){tx.abort();return;}
      const snapshot=cursor.value as StoredSnapshot<Record<string,unknown>[]>;
      if(snapshot.owner===t.owner && snapshot.key.startsWith('calendar:') && Array.isArray(snapshot.value)) {
        const bounds=/^calendar:(.+Z):(.+Z)$/.exec(snapshot.key);
        if(bounds) {
          latestRefresh.delete(snapshot.key);
          const rows=snapshot.value.filter(item=>item.id!==row.id);
          const at=Date.parse(String(row.starts_at??''));
          if(row.deleted!==true&&at>=Date.parse(bounds[1])&&at<=Date.parse(bounds[2]))rows.push(row);
          cursor.update({...snapshot,value:rows});
        }
      }
      cursor.continue();
    };
  });
}
