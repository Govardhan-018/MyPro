// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { AnnotationRow } from '@mypro/shared';
import { annotationRowToUi, useReaderSync, type ReaderSync } from './readerSync';

const { push, writeReaderCache } = vi.hoisted(() => ({ push: vi.fn(), writeReaderCache: vi.fn() }));
vi.mock('./outbox', () => ({ outbox: { push }, isUuid: () => true, uuid: () => 'session-id' }));
vi.mock('./readerCache', () => ({ writeReaderCache }));

const note = {
  id: 'note-id', library_item_id: 'b1', kind: 'note', page: 12,
  paragraph: 0, anchor_text: '', title: null, body: 'Saved note', color: null,
  chapter: null, created_at: '2026-12-23T00:00:00Z',
} satisfies AnnotationRow;
const bookmark = { id: 'bookmark-id', page: 12 };
const snapshot = { currentPage: 12, totalPages: 30, annotations: [], bookmarks: [], removedAnnotations: new Set<string>(), removedBookmarks: new Set<number>() };

describe('closing the reader during asynchronous notes hydration', () => {
  it('preserves late server rows, but reconciles explicitly removed notes and bookmarks', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(document.createElement('div'));
    let sync!: ReaderSync;
    function Probe() { sync = useReaderSync(true); return null; }
    try {
      await act(async () => root.render(<Probe />));
      sync.begin('b1');
      sync.snapshot(snapshot);
      sync.setServer('b1', [note], [bookmark]);
      sync.flush('b1');
      expect(push.mock.calls.map(([op]) => op.kind)).toEqual(['session']);
      expect(writeReaderCache).toHaveBeenLastCalledWith('b1', [note], [bookmark]);

      push.mockClear();
      sync.begin('b1');
      sync.setServer('b1', [note], [bookmark]);
      sync.snapshot({ ...snapshot, removedAnnotations: new Set([note.id]), removedBookmarks: new Set([12]) });
      sync.flush('b1');
      expect(push.mock.calls.map(([op]) => op.kind)).toEqual(['annotation.delete', 'bookmark.delete', 'session']);
      expect(writeReaderCache).toHaveBeenLastCalledWith('b1', [], []);

      push.mockClear();
      sync.begin('b1');
      sync.setServer('b1', [note], []);
      sync.snapshot({ ...snapshot, annotations: [{ ...annotationRowToUi(note), body: "Edited test text", title: "Edited" }] });
      expect(push.mock.calls.map(([op]) => op.kind)).toEqual(['annotation.update']);
      sync.snapshot({ ...snapshot, annotations: [{ ...annotationRowToUi(note), body: "Edited test text", title: "Edited" }] });
      expect(push).toHaveBeenCalledTimes(1);
      sync.flush('b1');
      expect(push.mock.calls.map(([op]) => op.kind)).toEqual(['annotation.update','session']);
      expect(push.mock.calls[0][0]).toMatchObject({ kind: "annotation.update", annotationId: note.id, body: { body: "Edited test text", title: "Edited" } });
      push.mockClear();
      sync.begin('b1');
      sync.flush('b1');
      expect(push).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
