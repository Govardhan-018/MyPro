/**
 * Text recognition for scanned PDFs — Phase 10.4, the web half.
 *
 * The {@link PdfOcr} seam in `@mypro/shared` decides *when* to recognise; this
 * is *how*, on this device. Tesseract compiled to WebAssembly runs in a worker
 * in the browser, so a scanned book is read where it already sits:
 *
 *  - **No API, no key, no per-page cost.** The zero-cost rule holds.
 *  - **The PDF never leaves the device.** That promise is the whole point of
 *    the local-first pipeline, and sending page images to a cloud OCR service
 *    would quietly break it for exactly the most private documents — the
 *    scans.
 *
 * Android gets no implementation: it has no renderer to rasterise pages with,
 * so a scanned book there still reports `scanned` and says to open it once in
 * the web app. That is the same shape as the extraction split already in
 * place.
 */
import { detectOcrRegions, shapeOcrLines } from "./pdfOcrLayout";
import type { PdfOcr, PdfPageImage, PdfOcrRegion } from "@mypro/shared";

type Tesseract = typeof import("tesseract.js");
type Worker = Awaited<ReturnType<Tesseract["createWorker"]>>;

const read = (key: string): string =>
  ((import.meta.env as Record<string, string | undefined>)[key] ?? "").trim();

/**
 * Where the recogniser's own assets come from.
 *
 * The worker script is served from our own origin — Vite emits it as a hashed
 * asset from the installed package, so no URL is written down here. The core
 * WebAssembly and the language data are left to the library's own defaults
 * unless these are set, which keeps third-party URLs out of this repo while
 * still allowing them to be pinned or self-hosted later:
 *
 *   VITE_OCR_CORE_PATH   a directory serving tesseract-core*.wasm.js
 *   VITE_OCR_LANG_PATH   a directory serving <lang>.traineddata.gz
 *   VITE_OCR_LANGUAGE    defaults to 'eng'
 *
 * Note the language data (a few megabytes) is fetched once on first use and
 * then cached by the browser, so the second scanned book costs nothing.
 */
const LANGUAGE = read("VITE_OCR_LANGUAGE") || "eng";

/**
 * Tesseract is tens of megabytes of WebAssembly. Loading it on first use —
 * which for most people is never — keeps it out of the entry chunk, exactly
 * as pdfjs is handled.
 */
let tesseractPromise: Promise<Tesseract> | null = null;
let lexiconPromise: Promise<(word:string)=>boolean> | undefined;
function loadLexicon(): Promise<(word:string)=>boolean> {
  if(!LANGUAGE.startsWith('eng'))return Promise.resolve(()=>false);
  lexiconPromise ??= Promise.all([
    import('nspell'),
    import('../../node_modules/dictionary-en/index.aff?raw'),
    import('../../node_modules/dictionary-en/index.dic?raw'),
  ]).then(([{default:nspell},{default:aff},{default:dic}])=>{
    const spell=nspell(aff,dic); return (word:string)=>spell.correct(word);
  }).catch(()=>()=>false);
  return lexiconPromise;
}

function loadTesseract(): Promise<Tesseract> {
  tesseractPromise ??= import("tesseract.js");
  return tesseractPromise;
}

/**
 * A recogniser for one book.
 *
 * One worker per book, created on the first page and torn down by the shared
 * core when the pass ends: spawning a worker per page would spend more time
 * starting up than reading, and keeping one alive forever would hold its
 * memory for a session that may never open another scan.
 */
export function createPdfOcr(): PdfOcr {
  let workerPromise: Promise<Worker> | null = null;
  let disposed = false;

  const worker = async (): Promise<Worker> => {
    workerPromise ??= (async () => {
      const tesseract = await loadTesseract();
      // Served from our own origin rather than a CDN.
      const workerUrl = (await import("tesseract.js/dist/worker.min.js?url")).default;

      const corePath = read("VITE_OCR_CORE_PATH");
      const langPath = read("VITE_OCR_LANG_PATH");

      return tesseract.createWorker(LANGUAGE, undefined, {
        workerPath: workerUrl,
        // Omitted rather than passed empty: the library treats an empty
        // string as a real path and fetches from the wrong place.
        ...(corePath ? { corePath } : {}),
        ...(langPath ? { langPath } : {}),
      });
    })();
    return workerPromise;
  };

  return {
    async recognize(image: PdfPageImage): Promise<string> {
      if (disposed) return "";
      const instance = await worker();
      if (disposed) return "";

      // Tesseract takes a Blob directly; no data-URL round trip, which for a
      // 2×-scaled page image would be a megabyte of base64 per page.
      const blob = new Blob([image.bytes], { type: image.mimeType });
      const { data } = await instance.recognize(blob);
      return data.text ?? "";
    },

    async recognizeRegions(image: PdfPageImage): Promise<PdfOcrRegion[]> {
      if (disposed) throw new Error('OCR worker closed');
      const instance = await worker();
      const tess = await loadTesseract();
      const knownWord=await loadLexicon();
      const bitmap = await createImageBitmap(new Blob([image.bytes], { type: image.mimeType }));
      const canvas = document.createElement('canvas'); canvas.width=bitmap.width; canvas.height=bitmap.height;
      const ctx=canvas.getContext('2d', {willReadFrequently:true});
      if(!ctx){bitmap.close();throw new Error('Page image unavailable');}
      try {
        ctx.drawImage(bitmap,0,0);
        const detected=detectOcrRegions(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height);
        const result: PdfOcrRegion[]=[];
        for(const region of detected) {
          if(disposed) throw new Error('OCR worker closed');
          const [x,y,r,b]=region.box;
          const crop=document.createElement('canvas'); crop.width=r-x;crop.height=b-y;
          const cropCtx=crop.getContext('2d'); if(!cropCtx)throw new Error('OCR crop unavailable');
          cropCtx.drawImage(canvas,x,y,r-x,b-y,0,0,r-x,b-y);
          try {
            await instance.setParameters({tessedit_pageseg_mode:region.role==='graphic'?tess.PSM.AUTO:region.role==='footer'?tess.PSM.SINGLE_LINE:tess.PSM.SINGLE_BLOCK});
            const {data}=await instance.recognize(crop,{}, {blocks:true});
            // Second image recognition at a different raster sampling. It is
            // evidence, not an LLM rewrite; conflicting words remain flagged.
            const verify=document.createElement('canvas');verify.width=Math.round(crop.width*4/3);verify.height=Math.round(crop.height*4/3);
            const vctx=verify.getContext('2d');if(!vctx)throw new Error('OCR verification unavailable');
            vctx.drawImage(crop,0,0,verify.width,verify.height);
            const verifyScaleX=verify.width/crop.width,verifyScaleY=verify.height/crop.height;
            let verification: Awaited<ReturnType<Worker['recognize']>>['data'];
            try { verification=(await instance.recognize(verify,{}, {blocks:true})).data; }
            finally {verify.width=verify.height=0;}
            const lines=(data.blocks??[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines));
            const words=lines.flatMap(l=>l.words);
            const alternateWords=new Set(verification.text.match(/[\p{L}]+(?:-[\p{L}]+)*/gu)?.map(w=>w.toLowerCase())??[]);
            const candidates=(verification.blocks??[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines.flatMap(l=>l.words)));
            const corrected=new Map<typeof words[number],string>();
            const uncertain: PdfOcrRegion['uncertain']=[];
            for (const word of words) {
              const box=word.bbox;
              const area=Math.max(1,(box.x1-box.x0)*(box.y1-box.y0));
              const matches=candidates.filter(v=>{
                const b=v.bbox;
                const overlap=Math.max(0,Math.min(box.x1,b.x1/verifyScaleX)-Math.max(box.x0,b.x0/verifyScaleX))*Math.max(0,Math.min(box.y1,b.y1/verifyScaleY)-Math.max(box.y0,b.y0/verifyScaleY));
                return overlap/area>.75 && overlap/Math.max(1,(b.x1-b.x0)*(b.y1-b.y0)/(verifyScaleX*verifyScaleY))>.75;
              });
              const best=matches.length===1?matches[0]:undefined;
              if(best && best.text===word.text && word.confidence>=80) continue;
              // Only replace a visually aligned, same-length alphabetic token
              // when one glyph differs and the second reading is much stronger.
              if(best && word.confidence<70 && best.confidence>=95 && best.confidence-word.confidence>=25 && /^[a-z]+$/i.test(word.text) && /^[a-z]+$/i.test(best.text) && word.text.length===best.text.length && [...word.text].filter((c,i)=>c!==best.text[i]).length===1) corrected.set(word,best.text);
              else uncertain.push({text:word.text,...(best&&best.text!==word.text?{alternative:best.text}:{})});
            }
            const role=region.role==='index' && lines.filter(l=>/\d{1,4}(?:[-–]\d{1,4})?\s*$/.test(l.text.trim())).length < lines.length*.3 ? 'body' : region.role;
            const shaped=shapeOcrLines(lines.map(l=>({text:l.words.map(w=>corrected.get(w)??w.text).join(' '),x:l.bbox.x0,y:l.bbox.y0,right:l.bbox.x1,height:l.bbox.y1-l.bbox.y0})),role,alternateWords,knownWord);
            uncertain.push(...shaped.uncertain);
            if(!lines.length && region.role!=='graphic') throw new Error('OCR failed to recognize a visible text region');
            result.push({...region,role,paragraphs:shaped.paragraphs,uncertain,corrections:[...corrected].map(([word,to])=>({from:word.text,to}))});
          } finally {crop.width=crop.height=0;}
        }
        return result;
      } finally {bitmap.close();canvas.width=canvas.height=0;}
    },

    async dispose(): Promise<void> {
      disposed = true;
      const pending = workerPromise;
      workerPromise = null;
      if (!pending) return;
      try {
        await (await pending).terminate();
      } catch {
        /* the worker may already be gone; nothing useful to do */
      }
    },
  };
}
