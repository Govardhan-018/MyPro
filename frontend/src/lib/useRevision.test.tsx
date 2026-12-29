// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type RevisionResponse } from '@mypro/shared';
import { useRevision } from './useRevision';

const { status, generate, regenerate, forget } = vi.hoisted(() => ({
  status: vi.fn(), generate: vi.fn(), regenerate: vi.fn(), forget: vi.fn(),
}));
vi.mock('./api', async () => ({
  ApiError: (await import('@mypro/shared')).ApiError,
  AgentOfflineError: (await import('@mypro/shared')).AgentOfflineError,
  forgetAgentBase: forget,
  api: { assistant: { revision: status, generateRevision: generate, regenerateRevision: regenerate } },
}));

const none: RevisionResponse = { revision: null, stale: true, generating: false, empty_reason: null };
const running = { ...none, generating: true };
const complete: RevisionResponse = {
  ...none, stale: false, revision: {
    id: 'revision1', source_id: 'book1', source_type: 'book', content: 'The completed revision.',
    version: 1, status: 'complete', last_error: null, updated_at: null,
  },
};
const failed: RevisionResponse = { ...none, generation_error: 'The generator failed. Retry to continue.' };
let root: Root;
let state: ReturnType<typeof useRevision>;
function Probe() { state = useRevision('book1'); return null; }
async function mount() { await act(async () => root.render(<Probe />)); }
async function advance(ms = 1500) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }

describe('background revision generation', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    status.mockReset(); generate.mockReset(); regenerate.mockReset(); forget.mockReset();
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts once, polls a slow job, and displays the completed revision', async () => {
    status.mockResolvedValueOnce(none).mockResolvedValueOnce(running).mockResolvedValueOnce(complete);
    generate.mockResolvedValueOnce(running);
    await mount();
    expect(state.updating).toBe(true);
    await advance(); expect(state.state?.generating).toBe(true);
    await advance(); expect(state.state?.revision?.content).toBe(complete.revision?.content);
    expect(state.updating).toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
    await advance(15000); expect(status).toHaveBeenCalledTimes(3);
  });

  it('recovers when the generation acknowledgement and one status request are lost', async () => {
    status.mockResolvedValueOnce(none).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(running).mockResolvedValueOnce(complete);
    generate.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await mount();
    expect(state.error).toBeNull();
    await advance(); await advance(); await advance();
    expect(state.state?.revision?.content).toBe(complete.revision?.content);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledTimes(2);
  });

  it('reports a failed job without an automatic POST loop, then supports retry', async () => {
    status.mockResolvedValueOnce(none).mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(failed).mockResolvedValueOnce(complete);
    generate.mockResolvedValue(running);
    await mount(); await advance();
    expect(state.error).toBe(failed.generation_error);
    await advance(15000); expect(generate).toHaveBeenCalledTimes(1);
    await act(async () => state.retry());
    expect(generate).toHaveBeenCalledTimes(2);
    await advance();
    expect(state.state?.revision?.content).toBe(complete.revision?.content);
    expect(state.error).toBeNull();
  });

  it('offers Retry if a disconnected start never reached the server', async () => {
    status.mockResolvedValueOnce(none).mockResolvedValueOnce(none)
      .mockResolvedValueOnce(none).mockResolvedValueOnce(complete);
    generate.mockRejectedValueOnce(new ApiError('fetch failed', 400)).mockResolvedValueOnce(running);
    await mount(); await advance();
    expect(state.error).toContain('Could not confirm');
    expect(generate).toHaveBeenCalledTimes(1);
    await act(async () => state.retry()); await advance();
    expect(state.state?.revision?.content).toBe(complete.revision?.content);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('preserves the previous note while a manual regeneration completes', async () => {
    const next = { ...complete, revision: { ...complete.revision!, version: 2, content: 'Updated note.' } };
    status.mockResolvedValueOnce(complete).mockResolvedValueOnce(complete).mockResolvedValueOnce(next);
    regenerate.mockResolvedValueOnce({ ...complete, generating: true });
    await mount();
    await act(async () => state.regenerate());
    expect(state.updating).toBe(true);
    expect(state.state?.revision?.content).toBe(complete.revision?.content);
    await advance();
    expect(state.state?.revision?.content).toBe('Updated note.');
    expect(regenerate).toHaveBeenCalledTimes(1);
  });

  it('deduplicates a double tap and shows real server progress', async () => {
    const partial = { ...complete, generating: true, progress: {stage: 'writing' as const, total: 5, completed: 2} };
    status.mockResolvedValueOnce(complete).mockResolvedValueOnce(complete).mockResolvedValueOnce(partial);
    regenerate.mockResolvedValueOnce({...complete,generating:true});
    await mount();
    await act(async()=>{state.regenerate();state.regenerate();});
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(state.updating).toBe(true);
    await advance();
    expect(state.state?.progress).toEqual(partial.progress);
  });

  it('reopening during a server job resumes status checks, not duplicate generation', async () => {
    status.mockResolvedValueOnce(running).mockResolvedValueOnce(complete);
    await mount();
    expect(state.updating).toBe(true);
    await advance();
    expect(state.state?.revision?.content).toBe(complete.revision?.content);
    expect(generate).not.toHaveBeenCalled();
  });

  it('a hung status request exits to a retryable connection error', async () => {
    status.mockImplementation(()=>new Promise(()=>{}));
    await mount();
    await advance(120000);
    expect(state.error).toContain('Could not connect');
    expect(state.updating).toBe(false);
  });

  it('after repeated lost status requests exposes Retry without another generation request', async () => {
    status.mockResolvedValueOnce(none).mockRejectedValue(new TypeError('Failed to fetch'));
    generate.mockResolvedValueOnce(running);
    await mount();
    await advance(33000);
    expect(state.error).toContain('Could not connect');
    expect(state.updating).toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
