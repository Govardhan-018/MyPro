/**
 * The reader's PDF text (Phases 10.1 / 10.3, and 10.4 for scans).
 *
 * Assembles the halves the shared core asks for:
 *   engine → pdfjs on this device
 *   ocr    → Tesseract, for a PDF with no text layer at all
 *   store  → the IndexedDB vault that already holds the PDF blob
 *   remote → the extracted JSON in Supabase Storage, brokered by Render
 *
 * Opening a book resolves in that order (cache → cloud → extract), so the
 * second open of a book is instant and a book extracted on the laptop needs
 * no re-extraction on another device.
 */
import { useEffect, useRef, useState } from "react";
import {
  createPdfTextRemote,
  createPdfTextSource,
  type PdfTextDoc,
  type PdfTextSource,
  type PdfTextStore,
} from "@mypro/shared";
import type { LibraryItem } from "../types/library";
import { api } from "./api";
import { isApiConfigured } from "./env";
import { pdfEngine } from "./pdfEngine";
import { createPdfOcr } from "./pdfOcr";
import {
  getPdfBlobByAnyKey,
  loadExtractedText,
  saveExtractedText,
} from "../utils/pdfStorage";

const store: PdfTextStore = {
  load: (key) => loadExtractedText<PdfTextDoc>(key),
  save: (key, doc) => saveExtractedText(key, doc),
};

/** What the reader renders from. `null` until the first open resolves. */
export interface PdfTextState {
  source: PdfTextSource | null;
  /** Bumped on every change so React re-renders as pages fill in. */
  revision: number;
}

export interface PdfDownloadProgress {
  loaded: number;
  /** Present only when the server exposes a trustworthy Content-Length. */
  total?: number;
}

export async function responseBytes(
  response: Response,
  onProgress?: (progress: PdfDownloadProgress) => void,
): Promise<ArrayBuffer> {
  const totalHeader = Number(response.headers.get("content-length"));
  const encoding = response.headers.get("content-encoding");
  const total = Number.isFinite(totalHeader) && totalHeader > 0 && (!encoding || encoding === "identity")
    ? totalHeader : undefined;
  if (!response.body) {
    const bytes = await response.arrayBuffer();
    onProgress?.({ loaded: bytes.byteLength, ...(total && bytes.byteLength <= total ? { total } : {}) });
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress?.({ loaded, ...(total && loaded <= total ? { total } : {}) });
  }
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

export function usePdfText(
  book: LibraryItem | null,
  enabled: boolean,
  onDownloadProgress?: (progress: PdfDownloadProgress) => void,
): PdfTextState {
  const [source, setSource] = useState<PdfTextSource | null>(null);
  const [revision, setRevision] = useState(0);
  // The reader re-renders constantly; keep the identity of the open document
  // tied to the book, not to the object the parent happens to pass down.
  const key = book ? (book.id ?? book.title) : null;
  const hasPdf = !!book && !!(book.pdfFileName || book.pdfUrl || book.pdfStorageOption);
  const titleRef = useRef<string | undefined>(book?.title);
  titleRef.current = book?.title;
  const idRef = useRef<string | undefined>(book?.id);
  idRef.current = book?.id;
  const fileNameRef = useRef<string | undefined>(book?.pdfFileName);
  fileNameRef.current = book?.pdfFileName;
  const urlRef = useRef<string | undefined>(book?.pdfUrl);
  urlRef.current = book?.pdfUrl;
  const progressRef = useRef(onDownloadProgress);
  progressRef.current = onDownloadProgress;
  const initialPage = useRef(book?.currentPage ?? 1);

  useEffect(() => {
    if (!enabled || !key || !hasPdf) {
      setSource(null);
      return;
    }
    const itemId = idRef.current;
    const controller = new AbortController();
    const report = (progress: PdfDownloadProgress) => {
      if (!controller.signal.aborted) progressRef.current?.(progress);
    };
    const next = createPdfTextSource({
      key,
      fileName: fileNameRef.current,
      initialPage: initialPage.current,
      engine: pdfEngine,
      /**
       * Text recognition for a PDF with no text layer (Phase 10.4).
       *
       * Constructed per book but inert until needed: the shared core only
       * reaches for it after a full text pass has found nothing anywhere,
       * and nothing is loaded until then — Tesseract's WebAssembly arrives
       * on first use, not with the bundle.
       */
      ocr: createPdfOcr(),
      store,
      remote: itemId && isApiConfigured ? createPdfTextRemote(api.pdfText, itemId, async (input, init) => {
        // The signed JSON download is also a real file transfer. Leave the
        // background upload alone; only count bytes of the opening download.
        if (init?.method === "PUT") return fetch(input, init);
        const response = await fetch(input, { ...init, signal: controller.signal });
        if (!response.ok) return response;
        const bytes = await responseBytes(response, report);
        return new Response(bytes, { status: response.status });
      }) : undefined,
      bytes: async () => {
        // The blob vault is the normal case; a URL is the fallback for books
        // whose PDF lives somewhere reachable.
        const blob = await getPdfBlobByAnyKey([itemId, titleRef.current]);
        if (blob) return blob.arrayBuffer();
        const url = urlRef.current;
        if (!url) return null;
        try {
          const res = await fetch(url, { signal: controller.signal });
          if (!res.ok) return null;
          return await responseBytes(res, report);
        } catch {
          return null;
        }
      },
      onChange: () => setRevision((r) => r + 1),
    });
    setSource(next);
    setRevision((r) => r + 1);
    return () => {
      controller.abort();
      next.dispose();
    };
  }, [key, hasPdf, enabled]);

  return { source, revision };
}
