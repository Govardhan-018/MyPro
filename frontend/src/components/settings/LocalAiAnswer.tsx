import { useEffect, useRef, useState } from 'react';
import { localAiRequest, localAiCacheKey, readLocalAiCache, writeLocalAiCache, type LocalAiStatus, type LocalAiResult } from '../../lib/localAi';
import { offlineOwner, offlineGeneration } from '../../lib/offlineStore';

export function LocalAiAnswer({ task, input, onClose }: { task: 'reader' | 'habit'; input: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const [model, setModel] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => {
    let live = true;
    const owner = offlineOwner(), generation = offlineGeneration();
    setBusy(true); setError(''); setText('');
    const run = async () => {
      if (input.length > (task === 'reader' ? 2400 : 600)) throw new Error('Select a shorter passage (maximum 2,400 characters).');
      const statusReq = localAiRequest<LocalAiStatus>('status'); cancel.current = statusReq.cancel;
      const status = await statusReq.promise;
      if (!live) return;
      const selected = status.models.find(m => m.id === status.selected && m.installed && m.supported);
      if (!selected) throw new Error('Download and select a model in Settings → Storage & sync.');
      setModel(selected.name);
      const key = await localAiCacheKey(task, input, status);
      if (!live || offlineOwner() !== owner || offlineGeneration() !== generation) return;
      const cached = readLocalAiCache(key);
      if (cached) { setText(cached.text); return; }
      const req = localAiRequest<LocalAiResult>('infer', { task, input }, (kind, data) => {
        if (live && offlineOwner() === owner && offlineGeneration() === generation && kind === 'chunk') setText(prev => prev + (data as {text: string}).text);
      });
      cancel.current = req.cancel;
      const result = await req.promise;
      if (live && offlineOwner() === owner && offlineGeneration() === generation) {
        setText(result.text); setModel(result.model);
        if (result.version === selected.version) writeLocalAiCache(key, result, owner, generation);
      }
    };
    void run().catch(e => { if (live) { setError((e as Error).message); setText(''); } }).finally(() => { if (live) { setBusy(false); cancel.current = null; } });
    return () => { live = false; cancel.current?.(); cancel.current = null; };
  }, [task, input]);
  return <section className="glass-card" aria-label="On-device AI response" style={{ padding: 16, maxHeight: '50vh', overflowY: 'auto' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><strong>On-device AI {model && '· ' + model}</strong><button className="settings-inline-action" onClick={onClose}>{busy ? 'Cancel' : 'Close'}</button></div>
    {busy && !text && <p role="status">Preparing local model…</p>}
    {text && <p style={{ whiteSpace: 'pre-wrap' }}>{text}</p>}
    {error && <p role="alert">{error}</p>}
    <small className="muted">AI can make mistakes. No cloud fallback.</small>
  </section>;
}
