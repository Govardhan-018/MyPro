import { beforeEach, describe, expect, it, vi } from 'vitest';
const bridge = vi.hoisted(() => ({
  handlers: new Set<(e: any) => void>(),
  post: vi.fn(),
}));
vi.mock('./shell', () => ({
  inShell: true,
  onShellEvent: (fn: (e: any) => void) => { bridge.handlers.add(fn); return () => bridge.handlers.delete(fn); },
  postToShell: bridge.post,
}));
import { setOfflineOwner, offlineGeneration } from './offlineStore';
import { localAiRequest, readLocalAiCache, writeLocalAiCache } from './localAi';
const emit = (event: object) => { for (const cb of bridge.handlers) cb({ type: 'local-ai-event', ...event }); };
describe('local AI bridge isolation', () => {
  beforeEach(() => { setOfflineOwner(null); setOfflineOwner('owner-a'); bridge.post.mockClear(); bridge.handlers.clear(); });
  it('correlates results and streams only to the matching request', async () => {
    const onChunk = vi.fn();
    const req = localAiRequest('infer', { task: 'reader', input: 'text' }, onChunk);
    const { id, owner } = bridge.post.mock.calls[0][0];
    expect(owner).toBe('owner-a');
    emit({ id:'other', kind:'result', data:'wrong' });
    emit({ id, kind:'chunk', data:{text:'part'} });
    expect(onChunk).toHaveBeenCalledOnce();
    emit({ id, kind:'result', data:{text:'final'} });
    await expect(req.promise).resolves.toEqual({text:'final'});
    expect(bridge.handlers.size).toBe(0);
  });
  it('cancels the exact request and ignores late completions', async () => {
    const req = localAiRequest('download', {model:'gemma'});
    const id = bridge.post.mock.calls[0][0].id;
    req.cancel();
    expect(bridge.post.mock.calls[1][0]).toMatchObject({action:'cancel',target:id,owner:'owner-a'});
    emit({id,kind:'result',data:'late'});
    await expect(req.promise).rejects.toThrow('canceled');
    expect(bridge.handlers.size).toBe(0);
  });
  it('rejects a stale response after switching away and back', async () => {
    const req = localAiRequest('status');
    const id = bridge.post.mock.calls[0][0].id;
    setOfflineOwner('owner-b'); setOfflineOwner('owner-a');
    emit({id,kind:'result',data:{}});
    await expect(req.promise).rejects.toThrow('Account changed');
  });
  it('never reuses an old account generation cache', () => {
    const generation = offlineGeneration();
    const answer = {text:'private',model:'model',version:'v1'};
    writeLocalAiCache('hash', answer, 'owner-a', generation);
    expect(readLocalAiCache('hash')).toEqual(answer);
    setOfflineOwner('owner-b'); setOfflineOwner('owner-a');
    expect(readLocalAiCache('hash')).toBeUndefined();
    writeLocalAiCache('hash', answer, 'owner-a', generation);
    expect(readLocalAiCache('hash')).toBeUndefined();
  });
  it('does not send a request without an owner', async () => {
    setOfflineOwner(null);
    await expect(localAiRequest('status').promise).rejects.toThrow('signed-in');
    expect(bridge.post).not.toHaveBeenCalled();
  });
});
