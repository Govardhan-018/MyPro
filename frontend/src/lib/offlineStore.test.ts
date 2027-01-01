import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSnapshot, putSnapshot, readSnapshotFirst, removeSnapshot, setOfflineOwner } from './offlineStore';

/** Deterministic transaction-double. This is not a real browser or IDB implementation. */
function storageDouble() {
  const rows = new Map<string, unknown>();
  let failNext = false;
  let blockNext = false;
  let opened = false;
  let keyPath: unknown;
  const serialize = (k: unknown) => JSON.stringify(k);
  const db = {
    close() {},
    objectStoreNames: { contains: () => opened },
    createObjectStore(_name: string, options: {keyPath: unknown}) { opened=true;keyPath=options.keyPath; },
    transaction(_name: string, mode: string) {
      const tx: any = { error: null, abort() { queueMicrotask(() => tx.onabort?.()); } };
      const request = (action: () => unknown) => {
        const r: any = { result: undefined, error: null };
        queueMicrotask(() => {
          if (failNext) {
            failNext = false;
            tx.error = new DOMException('Quota full','QuotaExceededError');
            tx.onabort?.();
            return;
          }
          r.result = action();
          tx.oncomplete?.();
        });
        return r;
      };
      tx.objectStore = () => ({
        get: (key: unknown) => request(() => structuredClone(rows.get(serialize(key)))),
        put: (row: {owner:string;key:string}) => {
          if (mode !== 'readwrite') throw new Error('readonly');
          const copy = structuredClone(row);
          return request(() => { rows.set(serialize([row.owner,row.key]),copy); return [row.owner,row.key]; });
        },
        delete: (key: unknown) => request(() => { rows.delete(serialize(key)); }),
      });
      return tx;
    },
  };
  return {
    idb: { open: () => {
      const req: any = { result: db };
      queueMicrotask(() => {
        if (blockNext) { blockNext=false; req.onblocked?.(); return; }
        if (!opened) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    }},
    quota: () => { failNext = true; },
    blocked: () => { blockNext = true; },
    keys: () => keyPath,
  };
}
let storage: ReturnType<typeof storageDouble>;
beforeEach(() => {
  storage = storageDouble();
  vi.stubGlobal('indexedDB',storage.idb);
  setOfflineOwner('alice');
});
afterEach(() => { setOfflineOwner(null);vi.unstubAllGlobals(); });

describe('owner-scoped offline snapshots', () => {
  it('uses a composite owner/key and distinguishes empty from missing', async () => {
    expect(await getSnapshot('habits')).toBeNull();
    expect(await putSnapshot('habits', [])).toBe(true);
    expect(storage.keys()).toEqual(['owner','key']);
    expect((await getSnapshot('habits'))?.value).toEqual([]);
  });
  it('locks on logout and isolates another owner, retaining data for the original account', async () => {
    await putSnapshot('habits',['private']);
    setOfflineOwner(null);
    expect(await getSnapshot('habits')).toBeNull();
    expect(await putSnapshot('habits',['bad'])).toBe(false);
    setOfflineOwner('bob');
    expect(await getSnapshot('habits')).toBeNull();
    await putSnapshot('habits',['bob']);
    setOfflineOwner('alice');
    expect((await getSnapshot('habits'))?.value).toEqual(['private']);
    await removeSnapshot('habits');
    setOfflineOwner('bob');
    expect((await getSnapshot('habits'))?.value).toEqual(['bob']);
  });
  it('hydrates a confirmed snapshot before fetching and retains it on outage', async () => {
    await putSnapshot('calendar:2027-01',[1]);
    const trace:string[]=[];
    await expect(readSnapshotFirst('calendar:2027-01',async()=>{trace.push('network');throw Error('offline')},s=>{trace.push('cache');expect(s.value).toEqual([1])})).rejects.toThrow('offline');
    expect(trace).toEqual(['cache','network']);
    expect((await getSnapshot('calendar:2027-01'))?.value).toEqual([1]);
  });
  it('reconnect updates the persisted snapshot without modifying another range', async () => {
    await putSnapshot('calendar:jan',[1]);
    await putSnapshot('calendar:feb',[2]);
    expect(await readSnapshotFirst('calendar:jan',async()=>[3],()=>{})).toEqual([3]);
    expect((await getSnapshot('calendar:jan'))?.value).toEqual([3]);
    expect((await getSnapshot('calendar:feb'))?.value).toEqual([2]);
  });
  it('rejects quota abort, keeps previous snapshot, lets online reads succeed', async () => {
    await putSnapshot('habits',[1]);
    storage.quota();
    await expect(putSnapshot('habits',[2])).rejects.toThrow('Quota full');
    expect((await getSnapshot('habits'))?.value).toEqual([1]);
    storage.blocked();
    expect(await readSnapshotFirst('habits',async()=>[3],()=>{})).toEqual([3]);
  });
  it('does not publish or persist an old-owner response after switch away and back', async () => {
    let finish!: (v:string[])=>void;
    let entered!: ()=>void;
    const start=new Promise<void>(resolve=>entered=resolve);
    const job=readSnapshotFirst('habits',()=>new Promise<string[]>(resolve=>{finish=resolve;entered()}),()=>{});
    const assertion=expect(job).rejects.toThrow('Account changed');
    await start;
    setOfflineOwner('bob');setOfflineOwner('alice');
    finish(['stale']);
    await assertion;
    expect(await getSnapshot('habits')).toBeNull();
  });
  it('does not write if the account changes while a transaction is opening', async () => {
    const job=putSnapshot('habits',['alice']);
    const assertion=expect(job).rejects.toThrow('Account changed');
    setOfflineOwner('bob');
    await assertion;
    expect(await getSnapshot('habits')).toBeNull();
  });
  it('refuses restricted data keys even if a caller bypasses types', async () => {
    await expect(putSnapshot('health' as never, ['private'])).rejects.toThrow('not eligible');
    await expect(putSnapshot('ledger' as never, ['private'])).rejects.toThrow('not eligible');
  });
  it('does not cache when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB',undefined);
    expect(await readSnapshotFirst('habits',async()=>[4],()=>{})).toEqual([4]);
    await expect(putSnapshot('habits',[4])).rejects.toThrow('unavailable');
  });
});


it('does not let an older request replace a newer confirmed snapshot',async()=>{
  let finish!: (value:string[])=>void;
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>entered=resolve);
  const older=readSnapshotFirst('habits',()=>new Promise<string[]>(resolve=>{finish=resolve;entered();}),()=>{});
  await ready;
  await readSnapshotFirst('habits',async()=>['new'],()=>{});
  finish(['old']);await older;
  expect((await getSnapshot('habits'))?.value).toEqual(['new']);
});
