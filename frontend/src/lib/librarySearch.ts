/**
 * Search inside every book (Phase 14.1).
 *
 * Runs over the text the reader already extracts (`PdfTextDoc`), on this
 * device: paragraphs are what annotations anchor to, so a hit is a page and a
 * paragraph the reader can scroll straight to. Chapter names come from the
 * outline the extraction captured, so a result reads "Chapter 3 · p. 42", not
 * just a page number.
 *
 * Pure — the loading lives in the component — so it is tested without a DOM.
 */
import type { PdfTextDoc } from "@mypro/shared";

export interface SearchableBook {
  id: string;
  title: string;
  creator?: string;
  doc: Pick<PdfTextDoc, "pages" | "toc" | "pageCount">;
}

export interface TextHit {
  page: number;
  paragraph: number;
  chapter?: string;
  /** The snippet, split so the match can be marked without HTML. */
  before: string;
  match: string;
  after: string;
}

export interface BookResult {
  id: string;
  title: string;
  creator?: string;
  /** The first `perBook` hits, in reading order. */
  hits: TextHit[];
  /** Every hit in the book, counted up to `maxPerBook`. */
  total: number;
  /** True when counting stopped at `maxPerBook`. */
  capped: boolean;
}

export const MIN_QUERY = 3;

const QUOTES: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‛": "'",
  "′": "'",
  "“": '"',
  "”": '"',
  "‟": '"',
  "″": '"',
  "–": "-",
  "—": "-",
  " ": " ",
};

/**
 * Fold one UTF-16 unit for matching: case, accents and typographic quotes.
 * Always one unit out for one in, so an index in the folded text is the same
 * index in the original — the snippet is cut from the real text.
 */
function foldUnit(ch: string): string {
  const quote = QUOTES[ch];
  if (quote) return quote;
  const lower = ch.toLowerCase();
  if (lower.length !== 1) return ch;
  const base = lower.normalize("NFD")[0];
  return base && base.length === 1 ? base : lower;
}

export function fold(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) out += foldUnit(text[i]);
  return out;
}

/** The query as the text is matched: folded, trimmed, inner spaces collapsed. */
export function normalizeQuery(query: string): string {
  return fold(query.trim().replace(/\s+/g, " "));
}

const BEFORE = 60;
const AFTER = 90;

/** Cut around a match, on word boundaries, with ellipses where text was dropped. */
export function snippet(text: string, at: number, length: number): Pick<TextHit, "before" | "match" | "after"> {
  let start = Math.max(0, at - BEFORE);
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space !== -1 && space < at) start = space + 1;
  }
  let end = Math.min(text.length, at + length + AFTER);
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > at + length) end = space;
  }
  return {
    before: `${start > 0 ? "…" : ""}${text.slice(start, at)}`,
    match: text.slice(at, at + length),
    after: `${text.slice(at + length, end)}${end < text.length ? "…" : ""}`,
  };
}

function chapterAt(doc: SearchableBook["doc"], page: number): string | undefined {
  let found: string | undefined;
  for (const entry of doc.toc ?? []) {
    if (entry.page <= page) found = entry.title;
    else break;
  }
  return doc.pages[String(page)]?.heading || found;
}

/**
 * Every book whose text contains `query`, most hits first. A book with no
 * hits is left out. Each paragraph counts once, however often it matches —
 * a hit is somewhere to go, not a word count.
 */
export function searchBooks(
  books: readonly SearchableBook[],
  query: string,
  { perBook = 5, maxPerBook = 500 }: { perBook?: number; maxPerBook?: number } = {},
): BookResult[] {
  const needle = normalizeQuery(query);
  if (needle.length < MIN_QUERY) return [];
  const results: BookResult[] = [];
  for (const book of books) {
    const pages = Object.keys(book.doc.pages ?? {})
      .map(Number)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    const toc = [...(book.doc.toc ?? [])].sort((a, b) => a.page - b.page);
    const doc = { ...book.doc, toc };
    const hits: TextHit[] = [];
    let total = 0;
    let capped = false;
    scan: for (const page of pages) {
      const paragraphs = book.doc.pages[String(page)]?.paragraphs ?? [];
      for (let paragraph = 0; paragraph < paragraphs.length; paragraph++) {
        const text = paragraphs[paragraph] ?? "";
        const at = fold(text).indexOf(needle);
        if (at === -1) continue;
        total++;
        if (hits.length < perBook) {
          hits.push({ page, paragraph, chapter: chapterAt(doc, page), ...snippet(text, at, needle.length) });
        }
        if (total >= maxPerBook) {
          capped = true;
          break scan;
        }
      }
    }
    if (total) results.push({ id: book.id, title: book.title, creator: book.creator, hits, total, capped });
  }
  return results.sort((a, b) => b.total - a.total || a.title.localeCompare(b.title));
}
