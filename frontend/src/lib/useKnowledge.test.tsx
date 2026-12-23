// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mypro/shared';
import { useKnowledge, type KnowledgeState } from './useKnowledge';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('./env', () => ({ isApiConfigured: true }));
vi.mock('./api', async () => ({
  ApiError: (await import('@mypro/shared')).ApiError,
  api: { knowledge: { get } },
}));

const real = {
  annotations: [{ id: 'note1', library_item_id: 'book1', kind: 'note', body: 'Real saved note', page: 12, library_items: { id: 'book1', title: 'My book', type: 'book' } }],
  bookmarks: [],
};
const empty = { annotations: [], bookmarks: [] };
function delayed() {
  let resolve!: (response: typeof real) => void;
  let reject!: (error: Error) => void;
  get.mockReturnValueOnce(new Promise<typeof real>((yes, no) => { resolve = yes; reject = no; }));
  return { resolve, reject };
}

let root: Root;
let state: KnowledgeState;
function Probe() {
  state = useKnowledge();
  return null;
}
async function mount(uid: string) {
  localStorage.setItem('mypro.session', JSON.stringify({ user: { id: uid } }));
  await act(async () => root.render(<Probe key={uid} />));
}

describe('Knowledge loading and real cache', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    get.mockReset();
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it('stays loading during a slow response, then displays real entries', async () => {
    const pending = delayed();
    await mount('alice');
    expect(state).toMatchObject({ status: 'loading', entries: null, loading: true });
    await act(async () => pending.resolve(real));
    expect(state.status).toBe('loaded');
    expect(state.entries).toMatchObject([{ text: 'Real saved note', bookTitle: 'My book' }]);
  });

  it('shows a cold failure, retries, and only then reports a genuine empty result', async () => {
    const first = delayed();
    await mount('alice');
    await act(async () => first.reject(new ApiError('Forced failure', 503)));
    expect(state).toMatchObject({ status: 'error', entries: null, error: 'Forced failure' });
    const retry = delayed();
    await act(async () => state.retry());
    expect(state).toMatchObject({ status: 'loading', error: null, entries: null });
    await act(async () => retry.resolve(empty));
    expect(state).toMatchObject({ status: 'empty', entries: [] });
  });

  it('uses the signed-in user’s real cache immediately and keeps it after a failed refresh', async () => {
    get.mockResolvedValueOnce(real);
    await mount('alice');
    expect(state.status).toBe('loaded');
    const bob = delayed();
    await mount('bob');
    expect(state).toMatchObject({ status: 'loading', entries: null });
    const alice = delayed();
    await mount('alice');
    expect(state).toMatchObject({ status: 'loaded', refreshing: true, entries: [{ text: 'Real saved note' }] });
    await act(async () => alice.reject(new ApiError('Offline', 503)));
    expect(state).toMatchObject({ status: 'loaded', refreshing: false, entries: [{ text: 'Real saved note' }] });
    await act(async () => bob.resolve(empty));
    expect(state.entries).toHaveLength(1);
  });
});
