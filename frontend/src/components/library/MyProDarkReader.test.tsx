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
  page: (page) => ready ? { ...content, page } : null,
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
    vi.useRealTimers();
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

  it('tracks continuous scroll, debounces position saves, and flushes the latest page when closing', async () => {
    pdf.source = source('ready', true);
    await render(); await frame(); await frame();
    const canvas = host.querySelector<HTMLElement>('.reader-main-canvas')!;
    Object.defineProperty(canvas, 'clientHeight', { value: 800 });
    canvas.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    for (const sheet of Array.from(canvas.querySelectorAll<HTMLElement>('[data-sheet-page]'))) {
      const top = (Number(sheet.dataset.sheetPage) - 12) * 4020;
      sheet.getBoundingClientRect = () => ({ top: top - canvas.scrollTop, bottom: top + 4000 - canvas.scrollTop }) as DOMRect;
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scroll = async (top: number) => {
      await act(async () => { canvas.scrollTop = top; canvas.dispatchEvent(new Event('scroll')); });
      await frame();
    };
    const label = () => host.querySelector<HTMLInputElement>('.page-indicator-pill input')!.value;
    expect(saved).toHaveBeenCalledTimes(1);
    await scroll(4300);
    expect(label()).toBe('13');
    await scroll(8500);
    expect(label()).toBe('14');
    expect(host.querySelector('.scrubber-percent')?.textContent).toBe('47%');
    expect(saved).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(400));
    expect(saved).toHaveBeenCalledTimes(2);
    expect(saved.mock.lastCall?.[1]).toBe(14);
    // Back before the rAF or debounce has run: read the actual viewport.
    await act(async () => {
      canvas.scrollTop = 12600;
      host.querySelector<HTMLButtonElement>('.reader-back-button')!.click();
    });
    expect(saved.mock.lastCall?.[1]).toBe(15);
  });

  it('updates four rapid page turns without waiting for saves', async () => {
    localStorage.setItem('mypro.reader.display', JSON.stringify({ readingMode: 'paginated' }));
    pdf.source = source('ready', true);
    await render(); await frame(); await frame();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const next = host.querySelector<HTMLButtonElement>('button[title="Next page ( → )"]')!;
    await act(async () => { next.click(); next.click(); next.click(); next.click(); });
    expect(host.querySelector<HTMLInputElement>('.page-indicator-pill input')?.value).toBe('16');
    expect(host.querySelector('[data-sheet-page="16"]')).not.toBeNull();
    expect(saved).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(400));
    expect(saved.mock.lastCall?.[1]).toBe(16);
  });

  it('keeps the three swipe slides separate from the real reading column and reuses the adjacent slide', async () => {
    localStorage.setItem('mypro.reader.display', JSON.stringify({ readingMode: 'paginated' }));
    pdf.source = source('ready', true);
    await render(); await frame(); await frame();
    const stage = host.querySelector('.reader-swipe-stage')!;
    expect(stage.hasAttribute('inert')).toBe(true);
    expect(stage.querySelectorAll('[data-swipe-preview]')).toHaveLength(3);
    expect(stage.querySelectorAll('[data-sheet-page], [data-para]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-sheet-page]')).toHaveLength(1);
    const next = stage.querySelector('[data-swipe-preview="next"]');
    expect(next?.querySelector('.sheet-page-marker')?.textContent).toBe('13');
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Next page ( → )"]')!.click());
    expect(stage.querySelector('[data-swipe-preview="current"]')).toBe(next);
    expect(host.querySelector('[data-sheet-page="13"]')).not.toBeNull();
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
