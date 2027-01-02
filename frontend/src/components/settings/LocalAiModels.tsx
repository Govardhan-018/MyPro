import { useEffect, useRef, useState } from 'react';
import { localAiRequest, type LocalAiStatus } from '../../lib/localAi';
import { inShell, shellVersion } from '../../lib/shell';

const gb = (n: number) => (n / 1e9).toFixed(2) + ' GB';
export function LocalAiModels() {
  const [status, setStatus] = useState<LocalAiStatus>();
  const [error, setError] = useState('');
  const [operation, setOperation] = useState('');
  const [progress, setProgress] = useState(0);
  const current = useRef<(() => void) | null>(null);
  const mounted = useRef(false);
  const refresh = async () => {
    const req = localAiRequest<LocalAiStatus>('status');
    current.current = req.cancel;
    try { const s = await req.promise; if (mounted.current) { setStatus(s); setError(''); } }
    catch(e) { if (mounted.current) setError((e as Error).message); }
    finally { if (current.current === req.cancel) current.current = null; }
  };
  useEffect(() => {
    if (!inShell || Number(shellVersion) < 1.4) return;
    mounted.current = true; void refresh();
    return () => { mounted.current = false; current.current?.(); current.current = null; };
  }, []);
  const run = async (action: 'download' | 'select' | 'remove', model: string) => {
    if (current.current || operation) return;
    if (action === 'remove' && !window.confirm('Remove this model from this device? Your records are not affected.')) return;
    setOperation(action + ':' + model); setError(''); setProgress(0);
    const req = localAiRequest(action, { model }, (kind, data) => {
      if (kind === 'progress' && mounted.current) {
        const p = data as { received: number; total: number };
        setProgress(Math.min(100, Math.round(100 * p.received / p.total)));
      }
    });
    current.current = req.cancel;
    let failure = '';
    try { await req.promise; } catch (e) { failure = (e as Error).message; }
    finally {
      if (current.current === req.cancel) current.current = null;
      if (mounted.current) { setOperation(''); await refresh(); if (mounted.current && failure) setError(failure); }
    }
  };
  if (!inShell) return null;
  if (Number(shellVersion) < 1.4) return <section className="glass-card settings-card" style={{ padding: 16 }}><h2>On-device AI</h2><p>Update MyPro for Android to download and select local models.</p></section>;
  return <section className="glass-card settings-card" style={{ padding: '16px' }} aria-label="On-device AI models">
    <h2>On-device AI</h2>
    <p className="muted">Optional models for reader explanations and habit coaching. Downloads require unmetered Wi-Fi; prompts never leave this device.</p>
    {status && <p className="muted">{gb(status.freeBytes)} free · 1 GB reserved for device data</p>}
    {status?.models.map((m) => <div className="settings-line" key={m.id} style={{ display: 'grid', gap: 8, paddingBlock: 12 }}>
      <strong>{m.name}{status.selected === m.id && m.installed ? ' — Selected' : ''}</strong>
      <small>{gb(m.bytes)} · {m.license && m.license + ' · '}{m.installed ? 'Downloaded' : 'Not downloaded'}{!m.supported ? ' · Device not supported' : ''}</small>
      {operation === 'download:' + m.id && <><progress value={progress} max={100} aria-label="Model download progress" /><span>{progress}%</span><button className="settings-inline-action" onClick={() => current.current?.()}>Cancel download</button></>}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {!m.installed && <button className="settings-inline-action" disabled={!!operation || status.busy || !m.supported} onClick={() => void run('download', m.id)}>Download</button>}
        {m.installed && <><button className="settings-inline-action" disabled={!!operation || status.busy || !m.supported || status.selected === m.id} onClick={() => void run('select', m.id)}>Select model</button><button className="settings-inline-action" disabled={!!operation || status.busy} onClick={() => void run('remove', m.id)}>Remove</button></>}
      </div>
    </div>)}
    {error && <p role="alert">{error}</p>}
    <button className="settings-inline-action" disabled={!!operation} onClick={() => { if (!current.current) void refresh(); }}>Refresh models</button>
  </section>;
}
