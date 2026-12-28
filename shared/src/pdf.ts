/**
 * Shared PDF → text core (Roadmap Phase 10).
 *
 * Platform-free on purpose: no DOM, no React Native, no pdfjs import. The
 * host injects a {@link PdfEngine} (web: pdfjs-dist), a {@link PdfTextStore}
 * (web: IndexedDB; Android: the filesystem) and a {@link PdfTextRemote}
 * (Supabase Storage, brokered by backend-render).
 *
 * The division of labour matches Phase 10.2 — extraction happens on the device
 * that holds the raw PDF, and only the structured JSON travels:
 *
 *   web (has the file)     → engine extracts → cache locally → upload JSON
 *   Android (no file)      → download JSON → read
 */

// ---------------------------------------------------------------------------
// The extracted document (this is the JSON that lands in Supabase Storage)
// ---------------------------------------------------------------------------

/**
 * What a run of text is, structurally. Derived from type size relative to the
 * page's body text, not from guessing at the words.
 */
export type PdfBlockKind = "heading" | "subheading" | "paragraph" | "caption";

export interface PdfBlock {
  kind: PdfBlockKind;
  text: string;
  /** 1 or 2 for headings — the outline depth the size implies. */
  level?: number;
  region?: PdfOcrRegion['role'];
}

/** One extracted page. `empty` means the page carried no selectable text. */
export interface PdfPage {
  page: number;
  /**
   * The page as structured blocks. The reader renders from this.
   */
  blocks?: PdfBlock[];
  /**
   * Body paragraphs only, flattened. Kept alongside `blocks` because the
   * annotation anchors (page + paragraph index) are stored against it, and
   * Android reads it directly.
   */
  paragraphs: string[];
  /** The running header this page carried, if it had one. */
  runningHead?: string;
  /** The first heading on the page, for the contents and the crumb. */
  heading?: string;
  empty?: boolean;
  /**
   * This page was read by text recognition, not pulled from a text layer
   * (Phase 10.4). Recorded so nothing downstream mistakes machine-read text
   * for the real thing: there are no font metrics behind it, so every line
   * arrives as a paragraph and `blocks` carries no heading ranks.
   */
  ocr?: boolean;
  /** Independently recognised regions, never mixed into the body stream. */
  regions?: PdfOcrRegion[];
  /** Low-confidence or conflicting image readings require inspection. */
  reviewRequired?: boolean;
  printedPageNumber?: string;
}

/** The document's own header information, as the file declares it. */
export interface PdfDocInfo {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  created?: string;
  modified?: string;
  pageSize?: { width: number; height: number };
}

export interface PdfTocEntry {
  id: string;
  title: string;
  page: number;
  part?: string;
}

/**
 * The on-disk / on-cloud shape. `pages` is keyed by page number as a string
 * so the document round-trips through JSON unchanged.
 */
export interface PdfTextDoc {
  version: 1;
  pageCount: number;
  pages: Record<string, PdfPage>;
  toc: PdfTocEntry[];
  extractedAt: string;
  /** Title, author and the rest of the PDF's own header block. */
  info?: PdfDocInfo;
  /**
   * True when no page yielded text and nothing could recognise it either —
   * an image-only PDF that is not readable as text at all.
   */
  scanned?: boolean;
  /** This document was read by text recognition (Phase 10.4). */
  ocr?: boolean;
  fileName?: string;
  /** Version of the deterministic reflow rules, separate from the JSON schema. */
  extractionRevision?: number;
  /** A scan with an untrusted text layer must be OCRed from pixels. */
  forceOcr?: boolean;
}

export const PDF_EXTRACTION_REVISION = 4;

export function emptyDoc(pageCount: number, fileName?: string): PdfTextDoc {
  return {
    version: 1,
    extractionRevision: PDF_EXTRACTION_REVISION,
    pageCount,
    pages: {},
    toc: [],
    extractedAt: new Date().toISOString(),
    fileName,
  };
}

/** True when every page of the document has been extracted. */
export function isComplete(doc: PdfTextDoc): boolean {
  return doc.pageCount > 0 && Number.isInteger(doc.pageCount) && Object.keys(doc.pages).length === doc.pageCount && Array.from({length:doc.pageCount},(_,i)=>doc.pages[String(i+1)]?.page===i+1).every(Boolean);
}

/** Cheap structural validation for JSON arriving from cache or the cloud. */
export function isPdfTextDoc(value: unknown): value is PdfTextDoc {
  if (!value || typeof value !== 'object') return false;
  const doc = value as Partial<PdfTextDoc>;
  return doc.version === 1 && typeof doc.pageCount === 'number' && !!doc.pages;
}

// ---------------------------------------------------------------------------
// The platform seam
// ---------------------------------------------------------------------------

/** A positioned run of text, as every PDF engine reports it. */
export interface PdfTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The engine knows this run ends its line (pdfjs: `hasEOL`). */
  eol?: boolean;
  /** Engine-reported writing direction, when available. */
  dir?: string;
  /** The font this run is set in — "...Bold" is how weight is detectable. */
  font?: string;
  /** Logical tag group, only supplied by an engine when every run is mapped. */
  logicalGroup?: number;
}

export interface PdfOutlineNode {
  title: string;
  page: number | null;
  children?: PdfOutlineNode[];
}

/** One open PDF. */
/**
 * A rasterised page, for OCR (Phase 10.4). PNG bytes rather than raw pixels:
 * every OCR engine takes an encoded image, and it crosses a worker boundary
 * far more cheaply than an ImageData buffer.
 */
export interface PdfPageImage {
  page: number;
  bytes: ArrayBuffer;
  mimeType: string;
  width: number;
  height: number;
}

export interface PdfHandle {
  pageCount: number;
  textItems(page: number): Promise<PdfTextItem[]>;
  /** Check image dominance and invisible text before trusting embedded OCR. */
  needsOcr?(page: number): Promise<boolean>;
  outline?(): Promise<PdfOutlineNode[]>;
  /** Title, author, producer… as the file declares them. */
  info?(): Promise<PdfDocInfo>;
  /**
   * Render a page to an image, for OCR. Optional: only an engine that can
   * actually draw (pdfjs on a canvas) implements it, which is why a scanned
   * book stays `scanned` on Android rather than pretending to recognise it.
   */
  renderPage?(page: number, scale?: number): Promise<PdfPageImage | null>;
  close?(): void | Promise<void>;
}

/** Opens PDF bytes. Web implementation wraps pdfjs-dist. */
export interface PdfEngine {
  open(bytes: ArrayBuffer): Promise<PdfHandle>;
}

/**
 * Text recognition for a page image — Phase 10.4.
 *
 * Kept behind a seam for the same reason as {@link PdfEngine}: the recogniser
 * is large, platform-specific and lazily loaded, and the shared core must not
 * know which one is in use. It runs on the device, so a scanned PDF is never
 * uploaded anywhere to be read.
 */
export interface PdfOcrRegion {
  role: 'body' | 'margin' | 'header' | 'footer' | 'index' | 'graphic';
  box: [number, number, number, number];
  paragraphs: string[];
  uncertain: { text: string; alternative?: string }[];
  corrections?: { from: string; to: string }[];
}
export interface PdfOcr {
  recognize(image: PdfPageImage): Promise<string>;
  recognizeRegions?(image: PdfPageImage): Promise<PdfOcrRegion[]>;
  /** Release the worker once a book is done with it. */
  dispose?(): void | Promise<void>;
}

/** Device-local cache of the extracted JSON. */
export interface PdfTextStore {
  load(key: string): Promise<PdfTextDoc | null>;
  save(key: string, doc: PdfTextDoc): Promise<void>;
  savePage?(key: string, doc: PdfTextDoc, page: PdfPage): Promise<void>;
}

/** The cloud copy (Supabase Storage via Render-brokered signed URLs). */
export interface PdfTextRemote {
  load(): Promise<PdfTextDoc | null>;
  save(doc: PdfTextDoc): Promise<void>;
}

// ---------------------------------------------------------------------------
// Pure text shaping — the part worth sharing between platforms
// ---------------------------------------------------------------------------

interface Line {
  text: string;
  y: number;
  x: number;
  height: number;
  width: number;
  font?: string;
  rtl?: boolean;
}

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** Join a wrapped line without guessing spelling. Explicit discretionary soft
 * hyphens may be removed; visible hyphens are retained (a compound may really
 * contain that hyphen). No dictionary, AI or punctuation substitutions. */
function joinWrapped(previous: string, next: string): string {
  if (previous.endsWith("\u00ad")) return previous.slice(0, -1) + next;
  if (/[\p{L}][-\u2010]$/u.test(previous) && /^\p{L}/u.test(next)) return previous + next;
  return previous + " " + next;
}

/** Collapse runs into lines, using the engine's EOL flags when it has them. */
function toLines(items: PdfTextItem[]): Line[] {
  const usable = items.filter((item) => item.text !== undefined && item.text !== null);
  if (!usable.length) return [];
  const hasEol = usable.some((item) => item.eol);
  const lines: Line[] = [];

  let buffer: PdfTextItem[] = [];
  const flush = () => {
    if (!buffer.length) return;
    const first = buffer[0];
    let text = '';
    buffer.forEach((item, index) => {
      if (index > 0) {
        const previous = buffer[index - 1];
        const gap = item.dir === "rtl" ? previous.x - (item.x + item.width) : item.x - (previous.x + previous.width);
        const needsSpace =
          gap > Math.max(1, previous.height * 0.2) &&
          !/\s$/.test(text) &&
          !/^\s/.test(item.text);
        if (needsSpace) text += ' ';
      }
      text += item.text;
    });
    text = text.replace(/\s+/g, ' ').trim();
    if (text) {
      lines.push({
        text,
        y: first.y,
        x: Math.min(...buffer.map(item => item.x)),
        height: median(buffer.map((item) => item.height)) || first.height,
        width: Math.max(...buffer.map(item => item.x + item.width)) - Math.min(...buffer.map(item => item.x)),
        font: first.font,
        rtl: buffer.some(item => item.dir === "rtl"),
      });
    }
    buffer = [];
  };

  const tagged = usable.some(item => item.logicalGroup !== undefined);
  const separate = (a: PdfTextItem, b: PdfTextItem) => a.logicalGroup !== b.logicalGroup ||
    (b.dir !== "rtl" && b.x - (a.x + a.width) > 3.5 * Math.max(a.height, b.height));
  if (hasEol || tagged) {
    for (const item of usable) {
      // pdfjs emits a zero-size, empty item carrying the EOL flag, positioned
      // on the *next* line. Joining it would give the line a width of zero
      // and let the next line's font bleed into this one's metrics.
      if (!item.text) {
        if (item.eol) flush();
        continue;
      }
      const previous = buffer[buffer.length - 1];
      // PDF.js can emit a synthetic whitespace run spanning the entire
      // gutter. Treat a multi-em whitespace gap as layout, not prose.
      if (previous && !item.text.trim() && item.width > Math.max(previous.height, item.height) * 3.5) {
        flush();
        continue;
      }
      // Some PDFs emit EOL on only a subset of lines. Never merge two
      // clearly different baselines just because an EOL flag is missing.
      if (previous && (separate(previous, item) || Math.abs(previous.y - item.y) > Math.max(2, Math.max(previous.height, item.height) * 0.75))) flush();
      buffer.push(item);
      if (item.eol) flush();
    }
    flush();
    return tagged ? lines : columnsInReadingOrder(lines);
  }

  // No EOL information: group by baseline proximity instead.
  const sorted = usable.filter((item) => item.text).sort((a, b) => (b.y - a.y) || (a.x - b.x));
  for (const item of sorted) {
    const current = buffer[0];
    const tolerance = Math.max(1, (current?.height ?? item.height) * 0.5);
    if (current && !item.text.trim() && item.width > Math.max(current.height, item.height) * 3.5) { flush(); continue; }
    if (current && (Math.abs(current.y - item.y) > tolerance || separate(buffer[buffer.length - 1], item))) {
      if (!buffer.some((run) => run.dir === "rtl")) buffer.sort((a, b) => a.x - b.x);
      flush();
    }
    buffer.push(item);
  }
  if (!buffer.some((run) => run.dir === "rtl")) buffer.sort((a, b) => a.x - b.x);
  flush();
  return columnsInReadingOrder(lines);
}

/** Only reorder when two distinct columns share at least three baselines,
 * with a consistent empty gutter. Spanning headings, tables and otherwise
 * ambiguous layouts retain the engine's order and original-page fallback. */
function columnsInReadingOrder(lines: Line[]): Line[] {
  if (lines.length < 6 || lines.some(l => l.rtl)) return lines;
  const size = median(lines.map(l => l.height));
  if (!size) return lines;
  const leftEdge = Math.min(...lines.map(l => l.x));
  const rightEdge = Math.max(...lines.map(l => l.x + l.width));
  const center = (leftEdge + rightEdge) / 2;
  const left = lines.filter(l => l.x + l.width <= center + size * 0.25);
  const right = lines.filter(l => l.x >= center - size * 0.25);
  if (left.length < 3 || right.length < 3 || left.length + right.length !== lines.length) return lines;
  const gutter = Math.min(...right.map(l => l.x)) - Math.max(...left.map(l => l.x + l.width));
  if (gutter < size * 1.5) return lines;
  const aligned = left.filter(l => right.some(r => Math.abs(l.y - r.y) < size * 0.45));
  if (aligned.length < 3) return lines;
  const consistent = (column: Line[]) => column.filter(l => Math.abs(l.x - median(column.map(x => x.x))) <= size).length >= column.length * .75;
  if (!consistent(left) || !consistent(right)) return lines;
  // Avoid treating a short numeric table as prose columns.
  if ([...left, ...right].some(l => l.text.split(/\s+/).length < 3)) return lines;
  return [...left.sort((a,b) => b.y - a.y), ...right.sort((a,b) => b.y - a.y)];
}

/** A line that is only a page number (or roman numeral) is furniture. */
function isPageFurniture(text: string): boolean {
  return /^[\s.·—-]*(?:\d{1,4}|[ivxlcdm]{1,7})[\s.·—-]*$/i.test(text);
}

/**
 * Turn one page's positioned text into reading paragraphs.
 *
 * Paragraph breaks come from three signals, in order of reliability: a
 * vertical gap wider than the page's normal leading, a fresh first-line
 * indent, and a short previous line that ended a sentence (headings and
 * closing lines). Line-end hyphens are stitched back together.
 */
export function groupParagraphs(items: PdfTextItem[]): string[] {
  const all = toLines(items);
  if (!all.length) return [];

  // Drop page numbers at the very top/bottom of the page only.
  const lines = all.filter(
    (line, index) =>
      !((index === 0 || index === all.length - 1) && isPageFurniture(line.text)),
  );
  if (!lines.length) return [];

  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const gap = Math.abs(lines[i - 1].y - lines[i].y);
    if (gap > 0) gaps.push(gap);
  }
  // Body leading is the *tight* end of the gaps on a page: paragraph breaks,
  // headings and figures all widen the distribution, and a plain median gets
  // dragged up by them on short pages. The lower quartile tracks the real
  // line spacing instead.
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const leading = sortedGaps.length
    ? sortedGaps[Math.floor((sortedGaps.length - 1) * 0.25)]
    : lines[0].height * 1.2;
  const bodyIndent = median(lines.map((line) => line.x));
  const maxWidth = Math.max(...lines.map((line) => line.width));

  const paragraphs: string[] = [];
  let current = '';

  const push = () => {
    const text = current.replace(/\s+/g, ' ').trim();
    if (text) paragraphs.push(text);
    current = '';
  };

  lines.forEach((line, index) => {
    if (index === 0) {
      current = line.text;
      return;
    }
    const previous = lines[index - 1];
    const gap = Math.abs(previous.y - line.y);
    const wideGap = gap > leading * 1.45;
    const indented = line.x > bodyIndent + line.height * 0.6;
    const previousWasShort = previous.width < maxWidth * 0.72;
    // A line far shorter than the measure is a heading or a stub line, not the
    // middle of a paragraph — even when it carries no closing punctuation.
    const previousWasStub = previous.width < maxWidth * 0.5 && !/[-\u00ad\u2010]$/.test(previous.text);
    const sentenceEnded = /[.!?"”’:]$/.test(previous.text);

    if (wideGap || indented || previousWasStub || (previousWasShort && sentenceEnded)) {
      push();
      current = line.text;
      return;
    }
    // Same paragraph: stitch hyphenated words, otherwise join with a space.
    current = joinWrapped(current, line.text);
  });
  push();

  return paragraphs;
}

/**
 * Turn one page's positioned text into structured blocks.
 *
 * Headings are found by type size relative to the page's own body text, so it
 * works whatever the book sets its body in. Everything that is not a heading
 * is merged into reading paragraphs exactly as before.
 */
export function groupBlocks(items: PdfTextItem[]): PdfBlock[] {
  const all = toLines(items);
  if (!all.length) return [];

  const lines = all.filter(
    (line, index) =>
      !((index === 0 || index === all.length - 1) && isPageFurniture(line.text)),
  );
  if (!lines.length) return [];

  // The body is whatever size most of the page is set in.
  const bodySize = median(lines.map((line) => line.height)) || lines[0].height;
  const maxWidth = Math.max(...lines.map((line) => line.width));

  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const gap = Math.abs(lines[i - 1].y - lines[i].y);
    if (gap > 0) gaps.push(gap);
  }
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const leading = sortedGaps.length
    ? sortedGaps[Math.floor((sortedGaps.length - 1) * 0.25)]
    : bodySize * 1.2;
  const bodyIndent = median(lines.map((line) => line.x));

  const gapAbove = (index: number) =>
    index === 0 ? Infinity : Math.abs(lines[index - 1].y - lines[index].y);
  const gapBelow = (index: number) =>
    index === lines.length - 1 ? Infinity : Math.abs(lines[index].y - lines[index + 1].y);

  const kindOf = (line: Line, index: number): PdfBlockKind => {
    const ratio = line.height / bodySize;
    const bold = /bold|black|heavy|semibold/i.test(line.font ?? "");
    if (ratio >= 1.42) return "heading";
    if (ratio >= 1.15) return "subheading";
    if (ratio <= 0.84) return "caption";
    // Same size as the body, but set apart: a short line with no terminal
    // punctuation that sits closer to what follows than to what precedes it
    // is a run-in heading, not the last line of the paragraph above.
    const short = line.width < maxWidth * 0.62;
    const unpunctuated = !/[.!?;:,—]$/.test(line.text);
    const belongsBelow = index > 0 && gapAbove(index) > gapBelow(index) * 1.25;
    if (short && unpunctuated && !/[-\u00ad\u2010]$/.test(line.text) && (bold || belongsBelow)) return "subheading";
    return "paragraph";
  };

  const blocks: PdfBlock[] = [];
  let current = "";
  let currentKind: PdfBlockKind | null = null;

  const flush = () => {
    const text = current.replace(/\s+/g, " ").trim();
    if (text && currentKind) {
      blocks.push({
        kind: currentKind,
        text,
        ...(currentKind === "heading"
          ? { level: 1 }
          : currentKind === "subheading"
            ? { level: 2 }
            : {}),
      });
    }
    current = "";
  };

  lines.forEach((line, index) => {
    const kind = kindOf(line, index);
    if (index === 0) {
      current = line.text;
      currentKind = kind;
      return;
    }
    const previous = lines[index - 1];
    const gap = Math.abs(previous.y - line.y);
    const wideGap = gap > leading * 1.45;
    const indented = line.x > bodyIndent + line.height * 0.6;
    const previousWasStub = previous.width < maxWidth * 0.5 && !/[-\u00ad\u2010]$/.test(previous.text);
    const sentenceEnded = /[.!?"”’:]$/.test(previous.text);
    const previousWasShort = previous.width < maxWidth * 0.72;

    // A change of kind always starts a new block; otherwise the usual
    // paragraph signals apply.
    if (
      kind !== currentKind ||
      wideGap ||
      indented ||
      previousWasStub ||
      (previousWasShort && sentenceEnded)
    ) {
      flush();
      current = line.text;
      currentKind = kind;
      return;
    }
    current = joinWrapped(current, line.text);
  });
  flush();

  return blocks;
}

/** The body paragraphs of a page, in reading order. */
export function paragraphsOf(blocks: PdfBlock[]): string[] {
  return blocks.filter((block) => block.kind === "paragraph").map((block) => block.text);
}

/** Flatten an engine outline into the reader's flat TOC (top level → part). */
export function outlineToToc(nodes: PdfOutlineNode[]): PdfTocEntry[] {
  const out: PdfTocEntry[] = [];
  const walk = (list: PdfOutlineNode[], part?: string) => {
    for (const node of list) {
      const title = node.title.replace(/\s+/g, ' ').trim();
      if (title && typeof node.page === 'number' && node.page > 0) {
        out.push({ id: `toc-${out.length + 1}`, title, page: node.page, part });
      }
      if (node.children?.length) walk(node.children, part ?? title ?? undefined);
    }
  };
  walk(nodes);
  return out;
}

/** The TOC chapter covering a page (the last entry at or before it). */
export function chapterAt(toc: PdfTocEntry[], page: number): PdfTocEntry | null {
  let found: PdfTocEntry | null = null;
  for (const entry of toc) {
    if (entry.page <= page && (!found || entry.page >= found.page)) found = entry;
  }
  return found;
}

// ---------------------------------------------------------------------------
// The source: lazy extraction, caching, background completion, upload
// ---------------------------------------------------------------------------

export type PdfStatus =
  /** No PDF is associated with this item. */
  | 'unavailable'
  /** Opening the file / fetching the cached JSON. */
  | 'loading'
  /** Text is available for reading (possibly still filling in behind). */
  | 'ready'
  /** Readable, and the remaining pages are being extracted in the background. */
  | 'extracting'
  /**
   * The PDF has no selectable text at all, and nothing on this device can
   * recognise it. With an {@link PdfOcr} supplied the source goes to `ocr`
   * instead and only lands here if recognition finds nothing either.
   */
  | 'scanned'
  /** Reading a scanned PDF with text recognition (Phase 10.4). */
  | 'ocr'
  | 'error';

export interface PdfTextSourceOptions {
  /** Cache key — the library item id (falls back to its title). */
  key: string;
  /** The raw bytes, when this device holds the file. */
  bytes?: () => Promise<ArrayBuffer | null>;
  /** Extractor for those bytes. Omit on devices that only read the JSON. */
  engine?: PdfEngine;
  /**
   * Text recognition, for a PDF with no text layer (Phase 10.4). Optional:
   * without it a scanned book reports `scanned` and says so, which is what
   * Android does — it has no renderer to rasterise pages with.
   */
  ocr?: PdfOcr;
  /** Device-local cache of extracted JSON. */
  store?: PdfTextStore;
  /** The cloud copy. */
  remote?: PdfTextRemote;
  fileName?: string;
  /** Resume here first, rather than extracting from page one up to the reader. */
  initialPage?: number;
  /** How many pages around the current one to extract eagerly. */
  window?: number;
  /** Pages per background chunk (keeps the UI responsive). */
  chunkSize?: number;
  onChange?: () => void;
  /** Serialise extraction of the same document across reader/download clients. */
  exclusive?: (key:string, work:()=>Promise<void>)=>Promise<void>;
}

export interface PdfTextSource {
  readonly status: PdfStatus;
  readonly pageCount: number;
  readonly toc: PdfTocEntry[];
  readonly error: string | null;
  /** Pages extracted so far (for the progress line). */
  readonly extracted: number;
  /** Already-extracted text for a page, or null if not extracted yet. */
  page(page: number): PdfPage | null;
  /** Extract a page and its neighbours if needed. */
  ensure(page: number): Promise<void>;
  /** Original page raster, independently of the cached reflow text. */
  originalPage?(page: number): Promise<PdfPageImage | null>;
  /** Read fresh native text without replacing the cached paragraph anchors. */
  inspectPage?(page: number): Promise<{ raw: string; blocks: PdfBlock[] } | null>;
  doc(): PdfTextDoc | null;
  dispose(): void;
}

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Storage/worker calls can remain pending indefinitely in mobile WebViews.
// A deadline is only a recovery path; late results never replace current state.
class PdfOperationTimeout extends Error {}
async function withPdfDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PdfOperationTimeout(message)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Open a PDF's text. Resolution order: local cache → cloud JSON → extract
 * from the bytes on this device. Once extraction completes, the JSON is
 * cached locally and pushed to the cloud so other devices read it for free.
 */
export function createPdfTextSource(options: PdfTextSourceOptions): PdfTextSource {
  const windowSize = options.window ?? 2;
  const chunkSize = options.chunkSize ?? 8;

  let status: PdfStatus = 'loading';
  let error: string | null = null;
  let doc: PdfTextDoc | null = null;
  let handle: PdfHandle | null = null;
  let inspectionHandle: Promise<PdfHandle | null> | null = null;
  let disposed = false;
  let backgroundRunning = false;
  let dirty = false;

  const notify = () => {
    if (!disposed) options.onChange?.();
  };
  const setStatus = (next: PdfStatus) => {
    if (status === next) return;
    status = next;
    notify();
  };

  const persist = async (page?: PdfPage) => {
    if (!doc || !dirty) return;
    dirty = false;
    const snapshot = doc;
    try {
      if (page && snapshot.ocr && snapshot.scanned === undefined && options.store?.savePage) await options.store.savePage(options.key, snapshot, page);
      else await options.store?.save(options.key, snapshot);
    } catch {
      /* the cache is a convenience; reading must not fail because of it */
    }
    if (isComplete(snapshot) && (!snapshot.ocr || snapshot.scanned !== undefined)) {
      // The local write is the offline-download commit point. A slow cloud
      // upload must not hold the extraction lock or prevent a completed book
      // from opening/downloading.
      void Promise.resolve().then(() => options.remote?.save(snapshot)).catch(() => {
        /* offline or not signed in — the next completed read retries */
      });
    }
  };

  const extract = async (page: number, openingPage = false): Promise<void> => {
    if (!handle || !doc || disposed) return;
    if (doc.pages[String(page)] || doc.forceOcr) return;
    if (page < 1 || page > doc.pageCount) return;
    try {
      // Never expose a hidden OCR layer as trusted prose. Sampled scans are
      // handled before opening; a later unexpected raster page also switches
      // the unfinished document to full-page OCR.
      if (doc.extractionRevision === PDF_EXTRACTION_REVISION && canOcr() && handle.needsOcr &&
        await withPdfDeadline(handle.needsOcr(page), 25_000, 'PDF text-layer inspection timed out.')) {
        doc.forceOcr = true;
        doc.ocr = true;
        dirty = true;
        return;
      }
      const blocks = groupBlocks(await withPdfDeadline(handle.textItems(page), 30_000, 'The PDF page took too long to extract.'));
      if (disposed || !doc) return;

      // Never discard repeated words based on string equality alone. A repeated
      // line may be real book text; original PDF geometry cannot prove otherwise.
      const paragraphs = paragraphsOf(blocks);
      const heading = blocks.find((block) => block.kind === "heading")?.text;
      doc.pages[String(page)] = {
        page,
        blocks,
        paragraphs,
        ...(heading ? { heading } : {}),
        ...(blocks.length ? {} : { empty: true }),
      };
      dirty = true;
      notify();
    } catch (err) {
      if (disposed || !doc) return;
      // The requested page must actually be read before opening succeeds.
      // Subsequent unreadable pages may still be skipped independently.
      if (openingPage) throw err;
      // One unreadable page must not take the whole book down.
      doc.pages[String(page)] = { page, blocks: [], paragraphs: [], empty: true };
      dirty = true;
      notify();
      if (!(err instanceof Error)) return;
    }
  };

  /** Fill in the rest of the book behind the reader, a chunk at a time. */
  const runBackground = async () => {
    if (backgroundRunning || !handle || !doc) return;
    backgroundRunning = true;
    setStatus('extracting');
    try {
      for (let page = 1; page <= doc.pageCount; page += chunkSize) {
        if (disposed) return;
        for (let p = page; p < page + chunkSize && p <= doc.pageCount; p++) {
          await extract(p);
        }
        if (doc.forceOcr) break;
        await yieldToUi();
      }
      if (disposed || !doc) return;
      const anyText = Object.values(doc.pages).some((p) => p.paragraphs.length > 0);

      if ((doc.forceOcr || !anyText || (doc.ocr && Object.values(doc.pages).some(p => p.empty && !p.ocr))) && canOcr()) {
        // Nothing selectable anywhere: this is a scan. Recognising it is the
        // difference between a book you can read and a file you cannot.
        await runOcr();
        return;
      }

      doc.scanned = !anyText;
      dirty = true;
      await persist();
      setStatus(anyText ? 'ready' : 'scanned');
    } finally {
      backgroundRunning = false;
    }
  };

  const canOcr = (): boolean => Boolean(options.ocr && handle?.renderPage);

  /**
   * Read a scanned book with text recognition — Phase 10.4.
   *
   * Front to back, one page at a time, persisting as it goes. OCR is orders
   * of magnitude slower than pulling out a text layer — seconds per page, not
   * milliseconds — so three things matter:
   *
   *  - **Pages become readable as they finish.** The reader shows page one
   *    while page forty is still being recognised.
   *  - **Progress survives a closed tab.** Every page is written to the cache,
   *    so reopening the book resumes instead of starting again.
   *  - **The UI keeps breathing.** A yield between pages, as the text pass does.
   *
   * Recognised pages carry `ocr: true`, so nothing downstream mistakes
   * machine-read text for the real thing: the structure heuristics have no
   * font metrics to work from here, and every line arrives as a paragraph.
   */
  const runOcr = async () => {
    if (!doc || !handle?.renderPage || !options.ocr) return;
    setStatus('ocr');
    doc.ocr = true;

    const ocr = options.ocr;
    const render = handle.renderPage.bind(handle);
    // Remove only unpublished provisional native pages, never a completed
    // cached/remote book (boot returns that unchanged). Existing annotations
    // on old books require a separately approved migration.
    if (doc.forceOcr) for (const [key, p] of Object.entries(doc.pages)) if (!p.ocr) delete doc.pages[key];
    let recognised = Object.values(doc.pages).filter(page => page.paragraphs.length > 0).length;

    try {
      const first = Math.min(doc.pageCount, Math.max(1, options.initialPage ?? 1));
      const order = [first, ...Array.from({ length: doc.pageCount }, (_, i) => i + 1).filter(p => p !== first)];
      for (const page of order) {
        if (disposed || !doc) return;
        // A page already recognised in an earlier sitting is left alone.
        if (doc.pages[String(page)]?.ocr || (!doc.forceOcr && doc.pages[String(page)]?.paragraphs.length)) continue;

        try {
          // Render close to 216 DPI; only one page is held at a time.
          const image = await withPdfDeadline(render(page, 3), 45_000, 'The PDF page took too long to render. Reopen the book to retry.');
          if (disposed || !doc) return;
          if (!image) throw new Error('Page could not be rendered');

          const regions = ocr.recognizeRegions ? await withPdfDeadline(ocr.recognizeRegions(image), 120_000, 'Text recognition stopped responding. Reopen the book to resume.') : undefined;
          const blocks: PdfBlock[] = regions ? regions.filter(r => r.role === 'body' || r.role === 'index' || r.role === 'margin').flatMap(r => r.paragraphs.map(text => ({ kind: 'paragraph' as const, text, region:r.role }))) : ocrParagraphs(await withPdfDeadline(ocr.recognize(image), 120_000, 'Text recognition stopped responding. Reopen the book to resume.')).map(text=>({kind:'paragraph',text}));
          const paragraphs = paragraphsOf(blocks);
          if (disposed || !doc) return;
          // Footer page number is metadata, not body prose. Only an isolated
          // number or a number outside a LAW/section label is accepted.
          const footer = regions?.filter(r=>r.role==='footer').flatMap(r=>r.paragraphs).join(' ').trim();
          const footerReliable = !regions?.some(r=>r.role==='footer'&&r.uncertain.length);
          const printedPageNumber = footerReliable ? (footer?.match(/^(\d{1,4})\s+(?:LAW|CHAPTER|PART)\b/i)?.[1] ?? footer?.match(/^(?:(?:LAW|CHAPTER|PART)\s+\d{1,4}\s+|(?:INDEX|CONTENTS)\s+)?(\d{1,4}|[ivxlcdm]{1,7})$/i)?.[1]) : undefined;
          doc.pages[String(page)] = {
            page,
            // One block per paragraph: without font metrics there is no
            // honest way to tell a heading from a line of body text.
            blocks,
            paragraphs,
            ocr: true,
            ...(printedPageNumber ? { printedPageNumber } : {}),
            ...(regions ? { regions, reviewRequired: regions.some(r => r.role === 'graphic' || r.uncertain.length > 0) } : {}),
            ...(paragraphs.length ? {} : { empty: true }),
          };
          if (paragraphs.length) recognised += 1;
          dirty = true;
          notify();
        } catch (err) {
          if (disposed || !doc) return;
          if (err instanceof PdfOperationTimeout) {
            error = err.message;
            setStatus('error');
            return;
          }
          // Failed pages are NOT completed or cached as successful blanks.
          delete doc.pages[String(page)];
          dirty = true;
          notify();
        }

        // Persist each successful page independently where supported.
        await persist(doc.pages[String(page)]);
        await yieldToUi();
      }

      if (disposed || !doc) return;
      doc.ocr = true;
      // Still nothing after recognition: an image-only PDF of photographs,
      // say. `scanned` is then the honest final answer.
      if (!isComplete(doc)) {
        error = 'Some OCR pages could not be read. Reopen the book to resume.';
        dirty = true; await persist(); setStatus('error'); return;
      }
      doc.scanned = recognised === 0;
      dirty = true;
      await persist();
      setStatus(recognised > 0 ? 'ready' : 'scanned');
    } finally {
      // The worker holds a few tens of megabytes; let it go.
      // A worker whose startup never resolved must not keep the per-book
      // extraction lock forever after cancellation or a timed-out page.
      void Promise.resolve().then(() => options.ocr?.dispose?.()).catch(() => {});
    }
  };

  const openFromEngine = async (): Promise<boolean> => {
    if (!options.engine || !options.bytes) return false;
    const bytes = await withPdfDeadline(options.bytes(), 45_000, 'The PDF file could not be loaded in time. Retry opening it.');
    if (!bytes || disposed) return false;
    const pendingOpen = options.engine.open(bytes);
    let opened: PdfHandle;
    try {
      opened = await withPdfDeadline(pendingOpen, 30_000, 'The PDF reader stopped responding. Retry opening it.');
    } catch (err) {
      // If the worker eventually finishes opening after the deadline, close
      // its abandoned handle rather than leaving it in memory.
      void pendingOpen.then((late) => late.close?.()).catch(() => {});
      throw err;
    }
    if (disposed) {
      await opened.close?.();
      return false;
    }
    handle = opened;
    if (!doc || doc.pageCount !== handle.pageCount) doc = emptyDoc(handle.pageCount, options.fileName);
    // Resume at the actual reading position. The old front-to-back pass
    // could leave a reader at page 200 waiting for pages 1–199 to extract.
    const first = Math.min(handle.pageCount, Math.max(1, options.initialPage ?? 1));
    // Preflight several positions so a mixed document with just one scan
    // or a cover image is not accidentally published as native text.
    if (doc.extractionRevision === PDF_EXTRACTION_REVISION && canOcr() && opened.needsOcr && !doc.forceOcr) {
      const sample = [...new Set([first, Math.min(2, handle.pageCount), Math.ceil(handle.pageCount / 2), handle.pageCount])];
      for (const p of sample) {
        if (disposed) return false;
        if (await withPdfDeadline(opened.needsOcr(p), 25_000, 'PDF text-layer inspection timed out. Retry opening it.')) {
          doc.forceOcr = true; doc.ocr = true; break;
        }
      }
    }
    if (!doc.forceOcr) await extract(first, true);
    if (disposed) return false;
    if (doc.forceOcr) setStatus('ocr');
    if (opened.info) {
      try {
        doc.info = await withPdfDeadline(opened.info(), 8_000, 'PDF metadata unavailable.');
      } catch {
        /* a PDF without an info dictionary is normal */
      }
    }
    if (disposed) return false;
    if (opened.outline) {
      try {
        doc.toc = outlineToToc(await withPdfDeadline(opened.outline(), 8_000, 'PDF outline unavailable.'));
      } catch {
        doc.toc = [];
      }
    }
    dirty = true;
    if (disposed) return false;
    // Fill the visible neighbourhood before the rest of the book.
    if (!doc.forceOcr) for (let p = first + 1; p <= Math.min(first + windowSize, doc.pageCount); p++) await extract(p);
    setStatus(doc.forceOcr ? 'ocr' : 'ready');
    await runBackground();
    return true;
  };

  const boot = async () => {
    if (disposed) return;
    try {
      const cached = options.store
        ? await withPdfDeadline(options.store.load(options.key), 15_000, 'Device book storage stopped responding. Retry opening it.')
        : null;
      if (disposed) return;
      if (cached && isPdfTextDoc(cached) && isComplete(cached) && !(cached.ocr && cached.scanned === undefined)) {
        doc = cached;
        setStatus(cached.scanned ? 'scanned' : 'ready');
        return;
      }
      // A cloud miss (offline, signed out, nothing uploaded yet) is ordinary:
      // it must not abort the boot and leave the reader claiming the PDF is
      // unreadable when it can still extract locally or fall back.
      let remote: PdfTextDoc | null = null;
      if (!cached) {
        try {
          remote = options.remote
            ? await withPdfDeadline(options.remote.load(), 25_000, 'Cloud book lookup timed out.')
            : null;
        } catch {
          remote = null;
        }
      }
      if (disposed) return;
      if (remote && isPdfTextDoc(remote) && isComplete(remote)) {
        doc = remote;
        setStatus(remote.scanned ? 'scanned' : 'ready');
        try {
          await options.store?.save(options.key, remote);
        } catch {
          /* cache only */
        }
        return;
      }
      // Partially-extracted cache: keep it and carry on from the engine.
      if (cached && isPdfTextDoc(cached)) doc = cached;

      if (await openFromEngine()) return;
      if (disposed) return;
      if (doc && Object.keys(doc.pages).length) {
        const first = Math.min(doc.pageCount, Math.max(1, options.initialPage ?? 1));
        if (doc.pages[String(first)]) setStatus('ready');
        else {
          error = 'This page is not cached on this device. Connect to the internet or add the original PDF and retry.';
          setStatus('error');
        }
        return;
      }
      setStatus('unavailable');
    } catch (err) {
      error = err instanceof Error ? err.message : 'Could not read this PDF';
      setStatus('error');
    }
  };

  // Keep inspection separate from the extraction worker; the original page
  // remains available even if reflow was loaded entirely from cached JSON.
  const inspector = async () => {
    if (disposed || !options.engine || !options.bytes) return null;
    inspectionHandle ??= (async () => {
      const bytes = await options.bytes!();
      if (!bytes || disposed) return null;
      const opened = await options.engine!.open(bytes);
      if (disposed) { await opened.close?.(); return null; }
      return opened;
    })();
    try {
      const opened = await inspectionHandle;
      if (!opened) inspectionHandle = null;
      return opened;
    } catch (err) {
      inspectionHandle = null;
      throw err;
    }
  };

  void (options.exclusive ? options.exclusive(options.key,boot) : boot()).catch(err=>{if(!disposed){error=err instanceof Error?err.message:String(err);setStatus('error');}});

  return {
    get status() {
      return status;
    },
    get pageCount() {
      return doc?.pageCount ?? 0;
    },
    get toc() {
      return doc?.toc ?? [];
    },
    get error() {
      return error;
    },
    get extracted() {
      return doc ? Object.keys(doc.pages).length : 0;
    },
    page: (page: number) => doc?.pages[String(page)] ?? null,
    ensure: async (page: number) => {
      if (!handle || !doc || doc.forceOcr || status === 'ocr') return;
      for (let p = Math.max(1, page - 1); p <= Math.min(doc.pageCount, page + windowSize); p++) {
        await extract(p);
      }
      await persist();
    },
    originalPage: async (page) => {
      const opened = await inspector();
      if (!opened?.renderPage || disposed || page < 1 || page > opened.pageCount) return null;
      return opened.renderPage(page, 2);
    },
    inspectPage: async (page) => {
      const opened = await inspector();
      if (!opened || disposed || page < 1 || page > opened.pageCount) return null;
      const items = await opened.textItems(page);
      return {
        raw: items.map((item) => item.text + (item.eol ? "\n" : "")).join(""),
        blocks: groupBlocks(items),
      };
    },
    doc: () => doc,
    dispose: () => {
      disposed = true;
      void options.ocr?.dispose?.();
      void handle?.close?.();
      handle = null;
      void inspectionHandle?.then((opened) => opened?.close?.()).catch(() => {});
      inspectionHandle = null;
    },
  };
}

/**
 * Shape recognised text into reading paragraphs — Phase 10.4.
 *
 * OCR output is lines, and the cues the text pass relies on (leading, indent,
 * font size, EOL flags) do not exist here. What is left is blank lines, which
 * Tesseract emits between blocks it believes are separate, plus one rule worth
 * keeping from the text pass: a line ending in a hyphen is a word split across
 * the line break, and stitching it back is the difference between "recog-
 * nition" and "recognition".
 */
export function ocrParagraphs(text: string): string[] {
  const out: string[] = [];
  let current: string[] = [];

  const flush = () => {
    if (!current.length) return;
    let joined = '';
    for (const line of current) {
      if (!joined) {
        joined = line;
      } else {
        joined = joinWrapped(joined, line);
      }
    }
    const cleaned = joined.replace(/\s+/g, ' ').trim();
    // Even a single character may be intentional (e.g. a chapter numeral).
    if (cleaned) out.push(cleaned);
    current = [];
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();

  return out;
}
