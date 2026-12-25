import { useEffect, useRef, useState } from "react";
import { createPdfOcr } from "../../lib/pdfOcr";
import { ocrParagraphs, type PdfPageImage } from "@mypro/shared";
import type { PdfBlock, PdfTextSource } from "@mypro/shared";
import { ArrowLeft } from "lucide-react";

/** Inspect actual PDF pixels and text without replacing reading position or
 * modifying a book's saved extraction or annotation anchors. */
export function OriginalPdfPage({ page, source, onClose }: {
  page: number;
  source: PdfTextSource | null;
  onClose: () => void;
}) {
  const [view, setView] = useState<"original" | "fresh" | "raw" | "ocr">("original");
  const [url, setUrl] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [inspection, setInspection] = useState<{ raw: string; blocks: PdfBlock[] } | null>(null);
  const [inspectionDone, setInspectionDone] = useState(false);
  const imageRef = useRef<PdfPageImage | null>(null);
  const ocrRef = useRef<ReturnType<typeof createPdfOcr> | null>(null);
  const [ocrText, setOcrText] = useState<string[] | null>(null);
  const [ocrError, setOcrError] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const recognize = async () => {
    if (!imageRef.current || ocrRef.current) return;
    const worker = createPdfOcr(); ocrRef.current = worker;
    setView("ocr"); setOcrBusy(true); setOcrError(false);
    try {
      const result = await worker.recognize(imageRef.current);
      if (ocrRef.current === worker) setOcrText(ocrParagraphs(result));
    } catch { if (ocrRef.current === worker) setOcrError(true); }
    finally {
      if (ocrRef.current === worker) { setOcrBusy(false); ocrRef.current = null; }
      await worker.dispose?.();
    }
  };
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeButton.current?.focus();
    let disposed = false;
    let objectUrl: string | null = null;
    setUrl(null); imageRef.current = null; setOcrText(null); setOcrError(false); setOcrBusy(false);
    setImageError(false);
    setInspection(null);
    setInspectionDone(false);
    void (async () => {
      try {
        const image = await source?.originalPage?.(page);
        if (disposed) return;
        if (image) {
          imageRef.current = image;
          objectUrl = URL.createObjectURL(new Blob([image.bytes], { type: image.mimeType }));
          setUrl(objectUrl);
        } else setImageError(true);
      } catch {
        if (!disposed) setImageError(true);
      }
      // Sequential with rasterising: pdf.js page cleanup must not race a
      // concurrent operation on this same inspection handle.
      if (disposed) return;
      try {
        const result = await source?.inspectPage?.(page);
        if (!disposed) setInspection(result ?? null);
      } catch { /* the original page is still useful */ }
      finally { if (!disposed) setInspectionDone(true); }
    })();
    return () => {
      disposed = true;
      const worker = ocrRef.current; ocrRef.current = null; void worker?.dispose?.(); imageRef.current = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source, page]);

  return (
    <section className="reader-original-dialog" role="dialog" aria-modal="true" aria-label={`Original PDF page ${page}`} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
      else if (event.key === "Tab") {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button, [tabindex='0']")];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
      else if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "PageDown" || event.key === "PageUp") event.stopPropagation();
    }}>
      <header>
        <button ref={closeButton} type="button" onClick={onClose}><ArrowLeft size={18} /> Back to book</button>
        <strong>Page {page}</strong>
      </header>
      <nav className="reader-original-views" aria-label="Page views">
        <button type="button" aria-pressed={view === "original"} onClick={() => setView("original")}>Original</button>
        <button type="button" aria-pressed={view === "fresh"} onClick={() => setView("fresh")}>Fresh reflow</button>
        {url && <button type="button" aria-pressed={view === "ocr"} disabled={ocrBusy} onClick={() => ocrText ? setView("ocr") : void recognize()}>OCR</button>}
        <button type="button" aria-pressed={view === "raw"} onClick={() => setView("raw")}>Raw text</button>
      </nav>
      <div className="reader-original-content" tabIndex={0}>
        {view === "original" ? (
          url ? <img src={url} alt={`Unchanged original PDF page ${page}`} /> :
          <p role="status">{imageError ? "Original PDF not available on this device or the page could not be rendered. Add the original PDF or reconnect and try again." : "Rendering the original page…"}</p>
        ) : view === "ocr" ? (
          <>
            <p className="reader-inspection-note">Device OCR · Recognition may contain errors. Compare with the original; your saved text and highlights are unchanged.</p>
            {ocrBusy ? <p role="status">Recognizing this page…</p> : ocrError ? <p role="alert">OCR failed. Reconnect if language files are not cached, then retry.</p> : ocrText?.length ? <article className="reader-inspection-text">{ocrText.map((text, i) => <p key={i}>{text}</p>)}</article> : <p>No text recognized.</p>}
          </>
        ) : (
          <>
            <p className="reader-inspection-note">Comparison only. This does not change your saved text, notes or highlights. Text errors can originate in the PDF or OCR.</p>
            {!inspectionDone ? <p role="status">Extracting this page…</p> : !inspection ? <p role="status">The original file is unavailable for inspection.</p> :
              view === "raw" ? <pre>{inspection.raw || "No native text layer on this page."}</pre> :
              inspection.blocks.length ? <article className="reader-inspection-text">{inspection.blocks.map((block, i) =>
                block.kind === "heading" ? <h2 key={i}>{block.text}</h2> : block.kind === "subheading" ? <h3 key={i}>{block.text}</h3> : <p key={i}>{block.text}</p>
              )}</article> : <p>No native text layer on this page. Refer to the original image.</p>}
          </>
        )}
      </div>
    </section>
  );
}
