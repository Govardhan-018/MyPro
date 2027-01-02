import { inShell, onShellEvent, postToShell } from './shell';
import { offlineOwner, offlineGeneration } from './offlineStore';

export type ModelState = "not downloaded"|"downloading"|"paused"|"verifying"|"ready"|"loading"|"active"|"failed";
export type ReaderAction = "explain"|"simpler"|"example"|"summarize"|"define"|"quiz"|"ask";
export interface LocalModel { id: string; name: string; version: string; bytes: number; license?: string; installed: boolean; supported: boolean; received?: number; state?: ModelState; resumeRequested?:boolean; description?:string; recommendedRamGB?:number; minimumRamGiB?:number; contextTokens?:number; maxInputChars?:number; experimental?:boolean; storedBytes?:number; hasFiles?:boolean }
export interface LocalAiStatus { models: LocalModel[]; selected: string; freeBytes: number; busy: boolean; backend?: string; totalBytes?: number; modelStorageBytes?: number; canDownload?:boolean; deviceRamBytes?:number; availableRamBytes?:number }
export interface LocalAiResult { text: string; model: string; version: string; backend?: string; inputTokens?:number; outputTokens?:number; contextTokens?:number; stopReason?:string; tokenCountsEstimated?:boolean }
type Action = 'status' | 'download' | 'select' | 'remove' | 'infer' | 'cancel' | 'pause';
type Params = { model?: string; task?: 'reader' | 'habit' | 'revision' | 'revision-synthesis'; input?: string; target?: string; wordLimit?: number; readerAction?: ReaderAction };
let counter = 0;
export function localAiRequest<T>(action: Action, params: Params = {}, onUpdate?: (kind: string, data: unknown) => void) {
  const id = 'ai-' + Date.now().toString(36) + '-' + (++counter).toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  const owner = offlineOwner(), generation = offlineGeneration();
  let cancel = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    if (!inShell || !owner) { reject(new Error('Local AI is available in the signed-in Android app.')); return; }
    let ended = false;
    const finish = (error?: Error, result?: T) => {
      if (ended) return;
      ended = true; clearTimeout(timer); unsubscribe();
      if (error) reject(error); else resolve(result as T);
    };
    const unsubscribe = onShellEvent(e => {
      if (e.type !== 'local-ai-event' || e.id !== id) return;
      if (offlineOwner() !== owner || offlineGeneration() !== generation) { finish(new Error('Account changed.')); return; }
      if (e.kind === 'error') finish(new Error(e.error || 'Local AI failed.'));
      else if (e.kind === 'result') finish(undefined, e.data as T);
      else { if(action==='download')watch(); onUpdate?.(e.kind, e.data); }
    });
    let timer: ReturnType<typeof setTimeout>;
    const watch = () => { clearTimeout(timer); timer=setTimeout(() => cancel(), action === 'download' ? 300000 : action === 'infer' ? 150000 : 10000); };
    watch();
    cancel = () => {
      if (ended) return;
      if (action === 'download' || action === 'infer') {
        postToShell({ type: 'local-ai', id: id + '-c', owner, action: 'cancel', target: id });
      }
      finish(new Error('Local AI request canceled or timed out.'));
    };
    postToShell({ type: 'local-ai', id, owner, action, ...params });
  });
  return { promise, cancel };
}

// Account-scoped, volatile memo. No generated text is stored in IndexedDB or synced.
const cache = new Map<string, LocalAiResult>();
let cachedOwner: string | null | undefined;
let cachedGeneration = -1;
function checkOwner() {
  const owner = offlineOwner();
  if (cachedOwner !== owner || cachedGeneration !== offlineGeneration()) { cache.clear(); cachedOwner = owner; cachedGeneration = offlineGeneration(); }
  return owner;
}
export async function localAiCacheKey(task: 'reader' | 'habit', input: string, status: LocalAiStatus) {
  const owner = checkOwner(), model = status.models.find(m => m.id === status.selected && m.installed);
  if (!owner || !model || !globalThis.crypto?.subtle) return null;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([owner, task, input, model.version, 'prompt-v3-litert-0.16.0-variable-context-256'])));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}
export function readLocalAiCache(key: string | null) { checkOwner(); return key ? cache.get(key) : undefined; }
export function writeLocalAiCache(key: string | null, result: LocalAiResult, owner: ReturnType<typeof offlineOwner>, generation: number) {
  if (!key || !owner || checkOwner() !== owner || offlineGeneration() !== generation) return;
  cache.set(key, result);
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
}
