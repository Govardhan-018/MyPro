import { describe, it, expect, vi } from 'vitest';
import {
  groupParagraphs,
  groupBlocks,
  ocrParagraphs,
  chapterAt,
  createPdfTextSource,
  emptyDoc,
  type PdfTextItem,
} from './pdf';

describe('opening a book and locating its current chapter', () => {
  it('marks the chapter range, including duplicate start pages', () => {
    const toc = [
      { id: 'cover', page: 2, title: 'Cover' },
      { id: 'copyright', page: 2, title: 'Copyright' },
      { id: 'chapter', page: 6, title: 'Chapter one' },
      { id: 'part', page: 29, title: 'Part two' },
    ];
    expect(chapterAt(toc, 1)).toBeNull();
    expect(chapterAt(toc, 2)?.id).toBe('copyright');
    expect(chapterAt(toc, 12)?.id).toBe('chapter');
    expect(chapterAt(toc, 29)?.id).toBe('part');
  });

  it('extracts the resume page first after a delayed cloud miss', async () => {
    let releaseCloud!: () => void;
    const cloud = new Promise<null>((resolve) => { releaseCloud = () => resolve(null); });
    const textItems = vi.fn(async (number: number) => page(() => [line(`Real text on page ${number}.`)]));
    const source = createPdfTextSource({
      key: 'test', initialPage: 42,
      remote: { load: () => cloud, save: async () => {} },
      bytes: async () => new ArrayBuffer(1),
      engine: { open: async () => ({ pageCount: 50, textItems }) },
    });
    try {
      expect(source.status).toBe('loading');
      expect(source.page(42)).toBeNull();
      releaseCloud();
      await vi.waitFor(() => expect(source.page(42)?.paragraphs.join(' ')).toContain('Real text on page 42'));
      expect(textItems.mock.calls[0]).toEqual([42]);
    } finally { source.dispose(); }
  });

  it('keeps the cloud download pending until real page text is available', async () => {
    let release!: (value: ReturnType<typeof emptyDoc>) => void;
    const pending = new Promise<ReturnType<typeof emptyDoc>>((resolve) => { release = resolve; });
    const source = createPdfTextSource({ key: 'cached-cloud', remote: { load: () => pending, save: async () => {} } });
    try {
      expect(source.status).toBe('loading');
      expect(source.page(1)).toBeNull();
      const doc = emptyDoc(1);
      doc.pages['1'] = { page: 1, paragraphs: ['Real page'], blocks: [{ kind: 'paragraph', text: 'Real page' }] };
      release(doc);
      await vi.waitFor(() => expect(source.status).toBe('ready'));
      expect(source.page(1)?.paragraphs).toEqual(['Real page']);
    } finally { source.dispose(); }
  });

  it('reports a forced PDF engine failure', async () => {
    const source = createPdfTextSource({ key: 'broken', bytes: async () => new ArrayBuffer(1), engine: { open: async () => { throw new Error('Corrupt PDF'); } } });
    try {
      await vi.waitFor(() => expect(source.status).toBe('error'));
      expect(source.error).toBe('Corrupt PDF');
      expect(source.page(1)).toBeNull();
    } finally { source.dispose(); }
  });

  it('cancels an in-flight open without publishing the late download', async () => {
    let release!: (value: ReturnType<typeof emptyDoc>) => void;
    const pending = new Promise<ReturnType<typeof emptyDoc>>((resolve) => { release = resolve; });
    const changed = vi.fn();
    const source = createPdfTextSource({ key: 'cancelled', remote: { load: () => pending, save: async () => {} }, onChange: changed });
    source.dispose();
    const doc = emptyDoc(1);
    doc.pages['1'] = { page: 1, paragraphs: ['Late page'], blocks: [{ kind: 'paragraph', text: 'Late page' }] };
    release(doc);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(source.page(1)).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it('reports a failure to extract the opening page instead of displaying an empty page', async () => {
    const source = createPdfTextSource({
      key: 'broken-page', initialPage: 12, bytes: async () => new ArrayBuffer(1),
      engine: { open: async () => ({ pageCount: 30, textItems: async () => { throw new Error('Could not extract page'); } }) },
    });
    try {
      await vi.waitFor(() => expect(source.status).toBe('error'));
      expect(source.error).toBe('Could not extract page');
      expect(source.page(12)).toBeNull();
    } finally { source.dispose(); }
  });
});

/**
 * Phase 12.4 — the pure PDF-shaping logic. These functions turn positioned
 * runs into reading text and have no I/O, so they are directly testable.
 *
 * Fixtures use the engine's `eol` flag, which puts `toLines` on its
 * deterministic path (one run per line) rather than guessing lines from
 * baseline proximity. PDF y grows up the page, so lines descend in y.
 */

let y = 800;
/** One full line of text at the current y, then step down by `gap`. */
function line(
  text: string,
  opts: { width?: number; height?: number; x?: number; font?: string; gap?: number } = {},
): PdfTextItem {
  const item: PdfTextItem = {
    text,
    x: opts.x ?? 50,
    y,
    width: opts.width ?? 400,
    height: opts.height ?? 10,
    eol: true,
    ...(opts.font ? { font: opts.font } : {}),
  };
  y -= opts.gap ?? 20;
  return item;
}
function page(build: () => PdfTextItem[]): PdfTextItem[] {
  y = 800;
  return build();
}

describe('ocrParagraphs', () => {
  it('splits on blank lines', () => {
    expect(ocrParagraphs('first block\n\nsecond block')).toEqual([
      'first block',
      'second block',
    ]);
  });

  it('stitches a hyphenated word across a line break', () => {
    expect(ocrParagraphs('recog-\nnition is hard')).toEqual(['recognition is hard']);
  });

  it('joins non-hyphenated lines in a block with a single space', () => {
    expect(ocrParagraphs('one\ntwo\nthree')).toEqual(['one two three']);
  });

  it('collapses runs of whitespace', () => {
    expect(ocrParagraphs('a   b\t c')).toEqual(['a b c']);
  });

  it('drops single stray characters as recognition noise', () => {
    // "x" alone is noise; the real line survives.
    expect(ocrParagraphs('x\n\nreal line')).toEqual(['real line']);
  });

  it('handles CRLF line endings', () => {
    expect(ocrParagraphs('one\r\n\r\ntwo')).toEqual(['one', 'two']);
  });

  it('returns nothing for empty or blank input', () => {
    expect(ocrParagraphs('')).toEqual([]);
    expect(ocrParagraphs('   \n\n  ')).toEqual([]);
  });
});

describe('groupParagraphs', () => {
  it('returns nothing for an empty page', () => {
    expect(groupParagraphs([])).toEqual([]);
  });

  it('joins lines of one paragraph into a single string', () => {
    const items = page(() => [
      line('Alpha beta', { gap: 14 }),
      line('gamma delta', { gap: 14 }),
      line('epsilon zeta.'),
    ]);
    expect(groupParagraphs(items)).toEqual(['Alpha beta gamma delta epsilon zeta.']);
  });

  it('breaks a paragraph on a wide vertical gap', () => {
    const items = page(() => [
      line('First paragraph one', { gap: 14 }),
      line('first paragraph two.', { gap: 36 }), // wide gap -> break below
      line('Second paragraph here.'),
    ]);
    expect(groupParagraphs(items)).toEqual([
      'First paragraph one first paragraph two.',
      'Second paragraph here.',
    ]);
  });

  it('stitches a hyphenated word within a paragraph', () => {
    const items = page(() => [
      line('an exam-', { gap: 14 }),
      line('ple of stitching'),
    ]);
    expect(groupParagraphs(items)).toEqual(['an example of stitching']);
  });

  it('drops a page number at the top of the page', () => {
    const items = page(() => [
      line('42', { gap: 20 }), // page furniture, first line -> dropped
      line('Real body text one', { gap: 14 }),
      line('real body text two.'),
    ]);
    expect(groupParagraphs(items)).toEqual(['Real body text one real body text two.']);
  });
});

describe('groupBlocks', () => {
  it('returns nothing for an empty page', () => {
    expect(groupBlocks([])).toEqual([]);
  });

  it('classifies headings, body, subheadings and captions by relative size', () => {
    const items = page(() => [
      line('Chapter One', { height: 16, width: 200, gap: 20 }), // ratio 1.6 -> heading
      line('First body sentence continues', { gap: 20 }),
      line('and wraps onto a second line.', { gap: 20 }),
      line('A Subsection', { height: 12, width: 250, gap: 20 }), // ratio 1.2 -> subheading
      line('Body under the subsection here.', { gap: 20 }),
      line('Figure 1: a caption.', { height: 8, width: 150 }), // ratio 0.8 -> caption
    ]);
    expect(groupBlocks(items)).toEqual([
      { kind: 'heading', text: 'Chapter One', level: 1 },
      {
        kind: 'paragraph',
        text: 'First body sentence continues and wraps onto a second line.',
      },
      { kind: 'subheading', text: 'A Subsection', level: 2 },
      { kind: 'paragraph', text: 'Body under the subsection here.' },
      { kind: 'caption', text: 'Figure 1: a caption.' },
    ]);
  });
});
