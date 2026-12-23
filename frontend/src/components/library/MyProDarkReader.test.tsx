// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfTextSource } from '@mypro/shared';
import type { LibraryItem } from '../../types/library';
import { MyProDarkReader } from './MyProDarkReader';

const pdf = vi.hoisted(() => ({ source: null as PdfTextSource | null, revision: 0 }));
vi.mock('../../lib/usePdfText', () => ({ usePdfText: () => pdf }));

const book: LibraryItem = {
  id: 'b1', title: 'Real book', creator: 'Real author', type: 'Books',
  status: 'In Progress', progress: 40, accessed: '', tone: 'lavender',
  image: '', pdfFileName: 'book.pdf', currentPage: 12, totalPages: 30,
};
const content = { page: 12, paragraphs: ['My actual page text.'], blocks: [{ kind: 'paragraph' as const, text: 'My actual page text.' }] };
const toc = [{ id: 'ch1', title: 'Chapter one', page: 6 }, { id: 'ch2', title: 'Chapter two', page: 29 }];
const source = (status: PdfTextSource['status'], ready = false): PdfTextSource => ({
  status, pageCount: 30, toc, extracted: ready ? 1 : 0, error: status === 'error' ? 'Forced failure' : null,
  page: (page) => ready && page === 12 ? content : null,
  ensure: async () => {}, doc: () => null, dispose: () => {},
});

let root: Root, host: HTMLDivElement;
let frames: FrameRequestCallback[];
const rendered = vi.fn(), failed = vi.fn(), saved = vi.fn();
async function render() {
  await act(async () => root.render(<MyProDarkReader book={book} isOpen onClose={() => {}} onSaveProgress={saved} onFirstPageRendered={rendered} onLoadError={failed} />));
}
async function frame() {
  const current = frames.splice(0);
  await act(async () => current.forEach((cb) => cb(0)));
}

describe('Reader opening and Contents', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    HTMLElement.prototype.scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollTo = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    rendered.mockReset(); failed.mockReset(); saved.mockReset();
    pdf.source = source('loading');
    localStorage.clear();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('does not report readiness from a pending download; waits for real text and paint frames', async () => {
    await render();
    expect(rendered).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Part III: Crafting');
    pdf.source = source('extracting', true);
    pdf.revision++;
    await render();
    expect(host.querySelector('[data-sheet-page="12"]')?.textContent).toContain('My actual page text.');
    expect(rendered).not.toHaveBeenCalled();
    await frame();
    expect(rendered).not.toHaveBeenCalled();
    await frame();
    expect(rendered).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalled();
    expect(host.querySelector('.toc-item[aria-current="location"]')?.textContent).toContain('Chapter one');
    await act(async () => (host.querySelectorAll<HTMLButtonElement>('.toc-item')[1]).click());
    expect(host.querySelector('.toc-item[aria-current="location"]')?.textContent).toContain('Chapter two');
  });

  it('reports the forced failure without saving an unread page', async () => {
    await render();
    pdf.source = source('error');
    pdf.revision++;
    await render();
    expect(failed).toHaveBeenCalledWith('Forced failure');
    expect(rendered).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });
});
