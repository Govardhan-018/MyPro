import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { createPdfTextRemote, type PdfTextDoc } from "@mypro/shared";
import { api } from "../../lib/api";
import { isApiConfigured } from "../../lib/env";
import {
  MIN_QUERY,
  normalizeQuery,
  searchBooks,
  type BookResult,
  type SearchableBook,
  type TextHit,
} from "../../lib/librarySearch";
import { loadExtractedText, saveExtractedText } from "../../utils/pdfStorage";
import type { LibraryItem } from "../../types/library";
import type { ReadingAnchor } from "../../lib/readingHabit";
import { BookCover } from "./BookCover";

/** Where a search result opens the reader. */
export interface ReaderJump {
  page: number;
  paragraph: number;
  query: string;
  anchor?: ReadingAnchor;
}

const DEBOUNCE_MS = 300;
/** Cloud copies fetched at once, for books never opened on this device. */
const CONCURRENCY = 3;

/** The key the reader caches a book's text under (see `usePdfText`). */
const textKey = (item: LibraryItem) => item.id ?? item.title;
const hasPdf = (item: LibraryItem) =>
  item.type === "Books" && Boolean(item.pdfFileName || item.pdfUrl || item.pdfStorageOption);

type Loaded = PdfTextDoc | null;

/** This device's copy first; else the copy extracted on another device. */
async function loadDoc(item: LibraryItem): Promise<Loaded> {
  const key = textKey(item);
  const local = await loadExtractedText<PdfTextDoc>(key);
  if (local) return local;
  if (!item.id || !isApiConfigured) return null;
  try {
    const remote = await createPdfTextRemote(api.pdfText, item.id).load();
    if (remote) await saveExtractedText(key, remote);
    return remote;
  } catch {
    return null;
  }
}

/**
 * "Inside your books" (Phase 14.1): the library search box also searches the
 * text of every book, and a result opens the reader on that paragraph.
 *
 * Books are loaded once per search session (the text is cached on the device
 * by the reader), then every keystroke is a pure in-memory pass.
 */
export function BookTextSearch({
  items,
  query,
  onOpenAt,
}: {
  items: LibraryItem[];
  query: string;
  onOpenAt: (item: LibraryItem, jump: ReaderJump) => void;
}) {
  const books = useMemo(() => items.filter(hasPdf), [items]);
  const [debounced, setDebounced] = useState(query);
  const [docs, setDocs] = useState<Map<string, Loaded>>(() => new Map());
  const [expanded, setExpanded] = useState<string | null>(null);
  const loadedFor = useRef<Map<string, Promise<Loaded>>>(new Map());
  const active = normalizeQuery(debounced).length >= MIN_QUERY;

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query), DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);

  // A cleared box ends the session: the next search re-reads the text, which
  // may have grown as more pages were read in.
  useEffect(() => {
    if (query.trim()) return;
    loadedFor.current = new Map();
    setDocs(new Map());
    setExpanded(null);
  }, [query]);

  useEffect(() => {
    if (!active) return;
    const queue = books.filter((b) => !loadedFor.current.has(textKey(b)));
    if (!queue.length) return;
    // A started load always lands, even if the query changes meanwhile: the
    // text is the same whatever was typed, and it is cached for the next pass.
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const key = textKey(item);
        const pending = loadDoc(item);
        loadedFor.current.set(key, pending);
        const doc = await pending;
        setDocs((prev) => new Map(prev).set(key, doc));
      }
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  }, [active, books]);

  const searchable = useMemo<SearchableBook[]>(
    () =>
      books.flatMap((item) => {
        const doc = docs.get(textKey(item));
        return doc ? [{ id: textKey(item), title: item.title, creator: item.creator, doc }] : [];
      }),
    [books, docs],
  );
  const results = useMemo<BookResult[]>(
    () => (active ? searchBooks(searchable, debounced) : []),
    [active, searchable, debounced],
  );

  if (!active || books.length === 0) return null;

  const loading = books.some((b) => !docs.has(textKey(b)));

  const unindexed = books.filter((b) => docs.has(textKey(b)) && !docs.get(textKey(b))).length;
  const partial = searchable.filter(
    (b) => b.doc.pageCount > 0 && Object.keys(b.doc.pages).length < b.doc.pageCount,
  ).length;
  const byKey = new Map(books.map((b) => [textKey(b), b]));
  const open = (result: BookResult, hit: TextHit) => {
    const item = byKey.get(result.id);
    if (item) onOpenAt(item, { page: hit.page, paragraph: hit.paragraph, query: debounced.trim() });
  };
  const status = loading
    ? `Searching inside ${books.length} ${books.length === 1 ? "book" : "books"}…`
    : results.length
      ? `Found in ${results.length} of ${books.length} ${books.length === 1 ? "book" : "books"}`
      : `Not found inside your ${books.length === 1 ? "book" : `${books.length} books`}`;

  return (
    <section className="glass-card book-text-search" aria-label="Inside your books">
      <header className="book-text-head">
        <span className="section-kicker">INSIDE YOUR BOOKS</span>
        <p aria-live="polite" className={loading ? "is-loading" : undefined}>
          {status}
        </p>
      </header>
      {results.map((result) => {
        const item = byKey.get(result.id);
        const showAll = expanded === result.id;
        const hits = showAll ? result.hits : result.hits.slice(0, 3);
        return (
          <article key={result.id} className="book-text-result">
            <header className="book-text-book">
              <span className="book-text-cover" aria-hidden="true">
                {item?.image ? (
                  <img src={item.image} alt="" />
                ) : (
                  <BookCover title={result.title} author={result.creator} seed={result.id} size="small" />
                )}
              </span>
              <span className="book-text-book-copy">
                <h3>{result.title}</h3>
                {result.creator ? <small>{result.creator}</small> : null}
              </span>
              <span className="book-text-count">
                {result.total}
                {result.capped ? "+" : ""} {result.total === 1 ? "match" : "matches"}
              </span>
            </header>
            <ul>
              {hits.map((hit) => (
                <li key={`${hit.page}-${hit.paragraph}`}>
                  <button
                    type="button"
                    onClick={() => open(result, hit)}
                    aria-label={`Open ${result.title} at page ${hit.page}: ${hit.before}${hit.match}${hit.after}`}
                  >
                    <span className="book-text-page">
                      <small>p.</small>
                      {hit.page}
                    </span>
                    <span className="book-text-body">
                      {hit.chapter ? <span className="book-text-chapter">{hit.chapter}</span> : null}
                      <span className="book-text-snippet">
                        {hit.before}
                        <mark>{hit.match}</mark>
                        {hit.after}
                      </span>
                    </span>
                    <ArrowUpRight size={16} aria-hidden="true" className="book-text-go" />
                  </button>
                </li>
              ))}
            </ul>
            {(result.hits.length > 3 && !showAll) || result.total > hits.length ? (
              <div className="book-text-more-row">
                {result.hits.length > 3 && !showAll ? (
                  <button type="button" className="book-text-more" onClick={() => setExpanded(result.id)}>
                    Show {result.hits.length - 3} more
                  </button>
                ) : (
                  <button
                    type="button"
                    className="book-text-more"
                    onClick={() => open(result, result.hits[0])}
                  >
                    All {result.total}
                    {result.capped ? "+" : ""} in the reader
                  </button>
                )}
              </div>
            ) : null}
          </article>
        );
      })}
      {!loading && (unindexed > 0 || partial > 0) && (
        <p className="book-text-note">
          {unindexed > 0 &&
            `${unindexed} ${unindexed === 1 ? "book hasn’t" : "books haven’t"} been opened yet, so ${
              unindexed === 1 ? "its" : "their"
            } text isn’t searchable. `}
          {partial > 0 &&
            `${partial} ${partial === 1 ? "book is" : "books are"} only partly read in — the rest becomes searchable as the reader extracts it.`}
        </p>
      )}
    </section>
  );
}
