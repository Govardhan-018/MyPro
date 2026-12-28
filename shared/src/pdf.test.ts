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

  it('finishes local extraction even while a cloud upload is stalled', async () => {
    const save = vi.fn(() => new Promise<void>(() => {}));
    const source = createPdfTextSource({
      key: 'local-first-completion',
      bytes: async () => new ArrayBuffer(1),
      engine: { open: async () => ({ pageCount: 5, textItems: async () => [line('Readable text.')] }) },
      remote: { load: async () => null, save },
    });
    try {
      await vi.waitFor(() => {
        expect(save).toHaveBeenCalled();
        expect(source.extracted).toBe(5);
        expect(source.status).toBe('ready');
      });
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

  it('preserves a printed hyphen without inventing a word', () => {
    expect(ocrParagraphs('recog-\nnition is hard')).toEqual(['recog-nition is hard']);
    expect(ocrParagraphs('well-\nknown')).toEqual(['well-known']);
    expect(ocrParagraphs('recog\u00ad\nnition is hard')).toEqual(['recognition is hard']);
  });

  it('joins non-hyphenated lines in a block with a single space', () => {
    expect(ocrParagraphs('one\ntwo\nthree')).toEqual(['one two three']);
  });

  it('collapses runs of whitespace', () => {
    expect(ocrParagraphs('a   b\t c')).toEqual(['a b c']);
  });

  it('does not discard potentially meaningful single characters', () => {
    expect(ocrParagraphs('x\n\nreal line')).toEqual(['x', 'real line']);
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

  it('retains visible hyphens and joins explicit soft hyphens', () => {
    const items = page(() => [
      line('an exam-', { gap: 14 }),
      line('ple of stitching'),
    ]);
    expect(groupParagraphs(items)).toEqual(['an exam-ple of stitching']);
    expect(groupParagraphs(page(() => [line('an exam\u00ad', { gap: 14 }), line('ple of stitching')]))).toEqual(['an example of stitching']);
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

describe("faithful reflow and source inspection", () => {
  it("does not guess punctuation, OCR spellings, or compound words", () => {
    const items = page(() => [
      line("Chi.na, surefoobed, well-", { gap: 14 }),
      line("known words remain as printed.", { gap: 14 }),
      line("A dis agree-"),
      line("ment is not silently corrected."),
    ]);
    expect(groupBlocks(items).map(b => b.text).join(" ")).toContain("Chi.na, surefoobed, well-known");
    expect(groupBlocks(items).map(b => b.text).join(" ")).toContain("dis agree-ment");
  });
  it("uses a fresh baseline even when some PDF EOL flags are missing", () => {
    const items = page(() => [line("Beginning a paragraph", { gap: 14 }), line("and finishing it.")]);
    items[0].eol = false;
    expect(groupParagraphs(items)).toEqual(["Beginning a paragraph and finishing it."]);
  });
  it("can inspect the original page of an already cached book without rewriting the cache", async () => {
    const old = emptyDoc(1);
    old.pages["1"] = { page: 1, paragraphs: ["Previously stored text"] };
    delete old.extractionRevision;
    const save = vi.fn();
    const close = vi.fn();
    const renderPage = vi.fn(async () => ({ page: 1, bytes: new ArrayBuffer(4), mimeType: "image/png", width: 10, height: 20 }));
    const source = createPdfTextSource({
      key: "original-page", store: { load: async () => old, save },
      bytes: async () => new ArrayBuffer(1),
      engine: { open: async () => ({ pageCount: 1, textItems: async () => page(() => [line("Fresh literal text")]), renderPage, close }) },
    });
    await vi.waitFor(() => expect(source.status).toBe("ready"));
    expect(await source.originalPage?.(1)).toMatchObject({ page: 1, width: 10 });
    expect((await source.inspectPage?.(1))?.raw).toBe("Fresh literal text\n");
    expect(source.page(1)?.paragraphs).toEqual(["Previously stored text"]);
    expect(save).not.toHaveBeenCalled();
    source.dispose();
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
  });
});

describe("conservative extraction revision 3", () => {
  it("separates two aligned prose columns rather than interleaving their lines", () => {
    const items = [0,1,2].flatMap(i => [
      {text: `Left column line ${i}.`, x: 40, y: 700-i*16, width: 180, height: 10, eol: false},
      {text: " ", x: 220, y: 700-i*16, width: 50, height: 0},
      {text: `Right column line ${i}.`, x: 270, y: 700-i*16, width: 180, height: 10, eol: true},
    ]);
    const text = groupBlocks(items).map(b => b.text).join(" ");
    expect(text).toBe("Left column line 0. Left column line 1. Left column line 2. Right column line 0. Right column line 1. Right column line 2.");
  });
  it("preserves literal punctuation, Kannada, emoji and markup-like text", () => {
    const text = "Chi.na surefoobed ಕನ್ನಡ 🙂 <script>alert(1)</script>";
    expect(groupBlocks(page(() => [line(text)]))[0].text).toBe(text);
  });
  it("does not delete repeated body text on adjacent pages", async () => {
    const source = createPdfTextSource({key:"repeated", bytes: async () => new ArrayBuffer(1),
      engine:{open: async () => ({pageCount:2, textItems: async () => page(() => [line("Repeated words are actual content.")])})}});
    try {
      await vi.waitFor(() => expect(source.page(2)?.paragraphs).toEqual(["Repeated words are actual content."]));
    } finally { source.dispose(); }
  });
});

describe('new scan extraction safety', () => {
  const raster = async (page:number) => ({page,width:100,height:200,bytes:new ArrayBuffer(8),mimeType:'image/png'});
  it('forces OCR even though the scan has a nonempty text layer, and keeps regions separate', async () => {
    const textItems=vi.fn(async()=>[line('Corrupt hidden layer')]);
    const recognize=vi.fn(async()=> 'fallback');
    const regions=vi.fn(async()=>[
      {role:'body' as const,box:[10,10,90,180] as [number,number,number,number],paragraphs:['Body paragraph.'],uncertain:[]},
      {role:'margin' as const,box:[0,10,9,90] as [number,number,number,number],paragraphs:['Margin paragraph.'],uncertain:[{text:'word'}]},
      {role:'footer' as const,box:[0,180,100,200] as [number,number,number,number],paragraphs:['LAW 3 24'],uncertain:[]},
    ]);
    const save=vi.fn(async()=>{});
    const source=createPdfTextSource({key:'new-scan',initialPage:2,bytes:async()=>new ArrayBuffer(1),engine:{open:async()=>({pageCount:3,textItems,needsOcr:async()=>true,renderPage:raster})},ocr:{recognize,recognizeRegions:regions},remote:{load:async()=>null,save}});
    try {
      await vi.waitFor(()=>expect(source.status).toBe('ready'));
      expect(textItems).not.toHaveBeenCalled();expect(recognize).not.toHaveBeenCalled();
      expect(regions.mock.calls.length).toBe(3);
      expect(source.page(2)?.paragraphs).toEqual(['Body paragraph.','Margin paragraph.']);
      expect(source.page(2)?.blocks?.[1].region).toBe('margin');
      expect(source.page(2)?.printedPageNumber).toBe('24');
      expect(source.page(2)?.reviewRequired).toBe(true);expect(save).toHaveBeenCalledTimes(1);
    }finally{source.dispose();}
  });
  it('keeps readable OCR lines when a sparse scan is classified as a graphic', async () => {
    const source=createPdfTextSource({key:'sparse-scan',bytes:async()=>new ArrayBuffer(1),
      engine:{open:async()=>({pageCount:1,textItems:async()=>[],needsOcr:async()=>true,renderPage:raster})},
      ocr:{recognize:async()=>'',recognizeRegions:async()=>[
        {role:'graphic',box:[0,0,100,200],paragraphs:['Words on a sparse scan.'],uncertain:[]}
      ]}});
    try {
      await vi.waitFor(()=>expect(source.page(1)?.paragraphs).toEqual(['Words on a sparse scan.']));
      expect(source.page(1)?.reviewRequired).toBe(true);
    } finally {source.dispose();}
  });
  it('notifies download listeners after a one-page OCR book is finalized', async () => {
    const completed=vi.fn();
    const source=createPdfTextSource({key:'one-page-download',bytes:async()=>new ArrayBuffer(1),
      engine:{open:async()=>({pageCount:1,textItems:async()=>[],needsOcr:async()=>true,renderPage:raster})},
      ocr:{recognize:async()=>'Recognized words'},
      onChange:()=>{if(source.status==='ready' && source.doc()?.scanned===false) completed();}});
    try {await vi.waitFor(()=>expect(completed).toHaveBeenCalled());}
    finally {source.dispose();}
  });
  it('does not publish failed OCR pages and resumes successful pages',async()=>{
    let snapshot:ReturnType<typeof emptyDoc>|null=null;
    const remoteSave=vi.fn(async()=>{}); const finished:number[]=[];
    const make=(fail:boolean)=>createPdfTextSource({key:'resume',bytes:async()=>new ArrayBuffer(1),engine:{open:async()=>({pageCount:3,textItems:async()=>[],needsOcr:async()=>true,renderPage:raster})},ocr:{recognize:async(image)=>{finished.push(image.page);if(fail&&image.page===2)throw new Error('failed');return 'Recognized paragraph';}},store:{load:async()=>snapshot,save:async(_key,doc)=>{snapshot=structuredClone(doc);}},remote:{load:async()=>null,save:remoteSave}});
    const first=make(true);try{await vi.waitFor(()=>expect(first.status).toBe('error'));expect(first.page(2)).toBeNull();expect(remoteSave).not.toHaveBeenCalled();}finally{first.dispose();}
    finished.length=0;const resumed=make(false);try{await vi.waitFor(()=>expect(resumed.status).toBe('ready'));expect(finished).toEqual([2]);expect(remoteSave).toHaveBeenCalledTimes(1);}finally{resumed.dispose();}
  });
  it('leaves an already complete old book untouched',async()=>{
    const cached=emptyDoc(1);cached.extractionRevision=3;cached.pages['1']={page:1,paragraphs:['Existing anchor']};
    const open=vi.fn();const save=vi.fn();const source=createPdfTextSource({key:'existing',bytes:async()=>new ArrayBuffer(1),engine:{open},store:{load:async()=>cached,save}});
    try{await vi.waitFor(()=>expect(source.status).toBe('ready'));expect(source.page(1)?.paragraphs).toEqual(['Existing anchor']);expect(open).not.toHaveBeenCalled();expect(save).not.toHaveBeenCalled();}finally{source.dispose();}
  });
});

// Regression cases for the December scan-detection changes.
describe('mixed PDF scheduling regressions', () => {
  const raster = async (page: number) => ({page, width:100, height:200, bytes:new ArrayBuffer(8), mimeType:'image/png'});
  it('uses OCR only on the affected page and retains native paragraph anchors', async () => {
    const recognize = vi.fn(async (image: {page:number}) => `Recognized page ${image.page}`);
    const source = createPdfTextSource({key:'mixed', initialPage:3, bytes:async()=>new ArrayBuffer(1), engine:{open:async()=>({pageCount:5, textItems:async p=>[line(`Native page ${p}`)], needsOcr:async p=>p===2, renderPage:raster})},ocr:{recognize}});
    try {
      await vi.waitFor(()=>expect(source.status).toBe('ready'));
      expect(recognize.mock.calls.map(([image])=>image.page)).toEqual([2]);
      expect(source.page(3)?.paragraphs).toEqual(['Native page 3']);
    } finally {source.dispose();}
  });
  it('prioritizes a requested distant OCR page over the remaining queue', async () => {
    const order:number[]=[];
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const source=createPdfTextSource({key:'priority',initialPage:5,window:1,bytes:async()=>new ArrayBuffer(1),engine:{open:async()=>({pageCount:20,textItems:async()=>[],needsOcr:async()=>true,renderPage:raster})},ocr:{recognize:async image=>{order.push(image.page);if(image.page===5)await gate;return `Recognized page ${image.page}`;}}});
    try {
      await vi.waitFor(()=>expect(order).toEqual([5]));
      void source.ensure(19);
      release();
      await vi.waitFor(()=>expect(source.page(19)).not.toBeNull());
      expect(order.slice(0,2)).toEqual([5,19]);
    } finally {release();source.dispose();}
  });
});

describe('recognition control', () => {
  it('pauses after the in-flight page and resumes from the next priority page', async () => {
    const order:number[]=[];let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
    const source=createPdfTextSource({key:'pause',initialPage:2,bytes:async()=>new ArrayBuffer(1),engine:{open:async()=>({pageCount:4,textItems:async()=>[],needsOcr:async()=>true,renderPage:async page=>({page,width:10,height:10,bytes:new ArrayBuffer(1),mimeType:'image/png'})})},ocr:{recognize:async image=>{order.push(image.page);if(image.page===2)await gate;return 'Recognized text';}}});
    try {
      await vi.waitFor(()=>expect(order).toEqual([2]));
      source.pause?.();release();
      await vi.waitFor(()=>expect(source.status).toBe('paused'));
      expect(order).toEqual([2]);
      await source.ensure(4);source.resume?.();
      await vi.waitFor(()=>expect(source.status).toBe('ready'));
      expect(order.slice(0,2)).toEqual([2,4]);
    }finally{release();source.dispose();}
  });
});
