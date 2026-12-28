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
async function render(item: LibraryItem = book) {
  await act(async () => root.render(<MyProDarkReader book={item} isOpen onClose={() => {}} onSaveProgress={saved} onFirstPageRendered={rendered} onLoadError={failed} />));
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
    localStorage.setItem("mypro.reader.display", JSON.stringify({ readingMode: "continuous" }));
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

  it('opens the original-page controls during OCR without waiting for recognized text', async () => {
    pdf.source = { ...source('ocr'), originalPage: async () => null };
    await render();
    await frame(); await frame();
    expect(rendered).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-sheet-page="12"] .reader-original-link')).not.toBeNull();
    expect(host.textContent).toContain('Open Original page');
    expect(failed).not.toHaveBeenCalled();
  });

  it('opens an extracted blank cover before the rest of the book finishes', async () => {
    pdf.source = {
      ...source('extracting'),
      page: (page) => ({ page, paragraphs: [], blocks: [], empty: true }),
      originalPage: async () => null,
    };
    await render();
    await frame(); await frame();
    expect(rendered).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-sheet-page="12"] .reader-original-link')).not.toBeNull();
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
    expect(next?.querySelector('.reader-original-link')?.textContent).toBe('Original page');
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Next page ( → )"]')!.click());
    expect(stage.querySelector('[data-swipe-preview="current"]')).toBe(next);
    expect(host.querySelector('[data-sheet-page="13"]')).not.toBeNull();
  });

  it('previews the whole next spread and commits a two-page gesture on desktop-sized reading', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(min-width: 1024px)' || query === '(min-width: 1180px)',
      media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    })));
    localStorage.setItem('mypro.reader.display', JSON.stringify({ readingMode: 'paginated', spread: true }));
    pdf.source = source('ready', true);
    await render(); await frame(); await frame();
    const canvas = host.querySelector<HTMLElement>('.reader-main-canvas')!;
    expect([...canvas.querySelectorAll<HTMLElement>('[data-sheet-page]')].map(p => p.dataset.sheetPage)).toEqual(['12', '13']);
    const next = host.querySelector('[data-swipe-preview="next"]')!;
    expect([...next.querySelectorAll('.sheet-page-marker')].map(p => p.textContent)).toEqual(['14', '15']);
    Object.defineProperty(canvas, 'clientWidth', { value: 1280 });
    const wrapper = canvas.querySelector<HTMLElement>('.reader-page-wrapper')!;
    wrapper.setPointerCapture = vi.fn();
    wrapper.hasPointerCapture = vi.fn(() => true);
    wrapper.releasePointerCapture = vi.fn();
    const stage = host.querySelector<HTMLElement>('.reader-swipe-stage')!;
    const strip = stage.querySelector<HTMLElement>('.reader-swipe-strip')!;
    const animation = { cancel: vi.fn(), onfinish: null as (() => void) | null };
    strip.animate = vi.fn(() => animation) as unknown as HTMLElement['animate'];
    const gesture = (type: string, x: number) => wrapper.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: 'touch', isPrimary: true,
      pointerId: 1, clientX: x, clientY: 200,
    }));
    await act(async () => {
      gesture('pointerdown', 500); gesture('pointermove', 200); gesture('pointerup', 200);
      expect(animation.onfinish).not.toBeNull();
      animation.onfinish?.();
    });
    expect(stage.querySelector('[data-swipe-preview="current"]')).toBe(next);
    expect([...canvas.querySelectorAll<HTMLElement>('[data-sheet-page]')].map(p => p.dataset.sheetPage)).toEqual(['14', '15']);
  });

  it('offers only the original three styles, ignores old palette overrides and remembers the selection', async () => {
    localStorage.setItem('mypro.reader.display', JSON.stringify({
      experience: 'folio', palette: 'original', theme: 'original', readingMode: 'continuous',
      fontSize: 21, lineSpacing: 1.9, readingWidth: 640,
    }));
    pdf.source = source('ready', true);
    await render(); await frame(); await frame();
    const reader = host.querySelector<HTMLElement>('.mypro-dark-reader')!;
    expect(reader.classList.contains('sepia-theme')).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Reading settings ( S )"]')!.click());
    const options = [...host.querySelectorAll<HTMLButtonElement>('.reader-experience-options button')];
    expect(options.map(b => b.querySelector('strong')?.textContent)).toEqual(['Quiet Leaf', 'The Folio', 'River Margin']);
    expect(host.querySelector('.theme-toggle-row')).toBeNull();
    await act(async () => options[1].click());
    expect(reader.classList.contains('experience-folio')).toBe(true);
    expect(reader.classList.contains('sepia-theme')).toBe(true);
    expect(reader.classList.contains('mode-paginated')).toBe(true);
    expect(host.querySelector('[data-sheet-page="12"]')?.classList.contains('sepia')).toBe(true);
    const stored = JSON.parse(localStorage.getItem('mypro.reader.display')!);
    expect(stored).toMatchObject({
      experience: 'folio', theme: 'sepia', readingMode: 'paginated', fontSize: 21, lineSpacing: 1.9, readingWidth: 640,
    });
    expect(stored).not.toHaveProperty('palette');
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(); await frame(); await frame();
    expect(host.querySelector('.mypro-dark-reader.experience-folio.sepia-theme')).not.toBeNull();
    expect(host.querySelector('[data-sheet-page="12"]')?.textContent).toContain('My actual page text.');
  });

  it('keeps one book, its highlights and both reading modes when selecting the original experiences', async () => {
    pdf.source = source('ready', true);
    await render({ ...book, annotations: [{
      id: 'test-highlight', kind: 'highlight', page: 12, paragraph: 0,
      anchorText: 'actual', anchorStart: 3, createdAt: '2025-01-01T00:00:00Z', color: 'yellow',
    }] }); await frame(); await frame();
    const reader = host.querySelector<HTMLElement>('.mypro-dark-reader')!;
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Reading settings ( S )"]')!.click());
    const option = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.reader-experience-options button')].find(b => b.querySelector('strong')?.textContent === label)!;
    await act(async () => option('The Folio').click());
    expect(reader.classList.contains('experience-folio')).toBe(true);
    expect(reader.classList.contains('sepia-theme')).toBe(true);
    expect(reader.classList.contains('mode-paginated')).toBe(true);
    await act(async () => option('River Margin').click());
    expect(reader.classList.contains('experience-river')).toBe(true);
    expect(reader.classList.contains('mode-continuous')).toBe(true);
    expect(reader.classList.contains('original-theme')).toBe(true);
    expect(host.querySelector('[data-sheet-page="12"]')?.textContent).toContain('My actual page text.');
    expect(JSON.parse(localStorage.getItem('mypro.reader.display')!).experience).toBe('river');
    await act(async () => option('Quiet Leaf').click());
    expect(reader.classList.contains('experience-leaf')).toBe(true);
    expect(reader.classList.contains('original-theme')).toBe(true);
    expect(reader.classList.contains('mode-paginated')).toBe(true);
    expect(host.querySelector('[data-sheet-page="12"] mark')?.textContent).toBe('actual');
  });

  it('keeps daily goals and reminders out of Reader settings and the reading surface', async () => {
    pdf.source = source('ready', true);
    await render(); await frame(); await frame();
    expect(host.querySelector('.reader-habit-ribbon')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Reading settings ( S )"]')!.click());
    expect(host.querySelector('.reading-settings-menu')).not.toBeNull();
    expect(host.querySelector('.reading-settings-menu')?.textContent).not.toMatch(/daily goal|daily reading|reading reminder|minutes a day/i);
  });

  it('docks selection in place of the page bar and saves cross-page highlights separately', async () => {
    pdf.source = source('ready', true);
    await render(); await frame(); await frame();
    const first = host.querySelector<HTMLElement>('[data-page="12"][data-para="0"]')!;
    const second = host.querySelector<HTMLElement>('[data-page="13"][data-para="0"]')!;
    const range = document.createRange();
    range.setStart(first, 0); range.setEnd(second, second.childNodes.length);
    await act(async () => {
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await frame();
    expect(host.querySelector('footer.reader-bottom-dock')?.hasAttribute('hidden')).toBe(true);
    expect(host.querySelector('.reader-selection-dock')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('.reader-selection-dock button[aria-label="Highlight"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Highlight yellow"]')!.click());
    expect(first.textContent).toBe('My actual page text.');
    expect(host.querySelectorAll('[data-sheet-page] mark')).toHaveLength(2);
    await act(async () => host.querySelector<HTMLButtonElement>('.reader-back-button')!.click());
    const annotations = saved.mock.lastCall?.[6];
    expect(annotations).toHaveLength(2);
    expect(new Set(annotations.map((a: { id: string }) => a.id)).size).toBe(2);
    expect(annotations.map((a: { page: number }) => a.page).sort()).toEqual([12, 13]);
    await act(async () => root.unmount());
    root = createRoot(host);
    await render({ ...book, annotations });
    expect(host.querySelectorAll('[data-sheet-page] mark')).toHaveLength(2);
    expect(host.querySelector('footer.reader-bottom-dock')?.hasAttribute('hidden')).toBe(false);
  });

  it('allows original page inspection and returns without changing the reading page', async () => {
    pdf.source = { ...source('ready', true), originalPage: async () => null,
      inspectPage: async () => ({ raw: 'Literal PDF run', blocks: [{ kind: 'paragraph', text: 'Literal PDF run' }] }) };
    await render(); await frame(); await frame();
    const original = host.querySelector<HTMLButtonElement>('[data-sheet-page="12"] .reader-original-link')!;
    await act(async () => original.click());
    expect(host.querySelector('[role="dialog"][aria-label="Original PDF page 12"]')).not.toBeNull();
    const tab = [...host.querySelectorAll<HTMLButtonElement>('.reader-original-views button')].find(b => b.textContent === 'Raw text')!;
    await act(async () => tab.click());
    expect(host.querySelector('.reader-original-content pre')?.textContent).toBe('Literal PDF run');
    await act(async () => host.querySelector<HTMLButtonElement>('.reader-original-dialog header button')!.click());
    expect(host.querySelector('.reader-original-dialog')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('.page-indicator-pill input')?.value).toBe('12');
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
