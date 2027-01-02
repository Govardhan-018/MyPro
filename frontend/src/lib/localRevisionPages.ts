import { emptyDoc, groupBlocks, paragraphsOf, type PdfHandle, type PdfTextDoc, type PdfPage } from '@mypro/shared';
import { getPdfBlobByAnyKey } from '../utils/pdfStorage';
import { pdfEngine } from './pdfEngine';
import { createPdfOcr } from './pdfOcr';

export const pageText=(p:PdfPage|undefined)=>p?[p.heading,...(p.blocks?.length?p.blocks.map(b=>b.text):p.paragraphs)].filter(Boolean).join('\n').trim():'';
export const deadline=async<T>(work:Promise<T>,ms:number):Promise<T>=>{
  let timer:ReturnType<typeof setTimeout>;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Page operation timed out')),ms);})]);}
  finally{clearTimeout(timer!);}
};

/** Repair only this revision's snapshot; do not overwrite reviewed reader text or send images anywhere. */
export async function prepareRevisionPages(sourceId:string,doc:PdfTextDoc|null,pages:number[],check:()=>void,progress:(page:number)=>void){
  let handle:PdfHandle|undefined;
  let ocr:ReturnType<typeof createPdfOcr>|undefined;
  let openAttempted=false;
  const open=async()=>{
    if(!openAttempted){openAttempted=true;const blob=await getPdfBlobByAnyKey([sourceId]);check();if(blob)handle=await deadline(pdfEngine.open(await blob.arrayBuffer()),30000);}
    return handle;
  };
  const snapshot={...(doc??emptyDoc(Math.max(0,...pages))),pages:{...doc?.pages},forceOcr:false,scanned:false};
  const skipped:number[]=[];
  try{
    for(const page of pages){
      check();
      const old=doc?.pages[String(page)];
      if(!doc?.forceOcr&&!old?.reviewRequired&&pageText(old))continue;
      progress(page);
      let reason=old?.reviewRequired?'OCR review flag':old?.empty?'empty text layer':old?'unreadable text':'missing extraction';
      try{
        const pdf=await open();check();
        if(!pdf||page>pdf.pageCount)throw new Error('Original PDF not downloaded or page out of range');
        if(!old?.reviewRequired&&!doc?.forceOcr&&!(await deadline(pdf.needsOcr?.(page)??Promise.resolve(false),25000))){
          const blocks=groupBlocks(await deadline(pdf.textItems(page),30000));check();
          if(blocks.length){snapshot.pages[String(page)]={page,blocks,paragraphs:paragraphsOf(blocks)};continue;}
        }
        const image=await deadline(pdf.renderPage?.(page,2)??Promise.resolve(null),45000);check();
        if(!image)throw new Error('Page could not be rendered');
        const bitmap=await createImageBitmap(new Blob([image.bytes],{type:image.mimeType}));
        const canvas=document.createElement('canvas');canvas.width=160;canvas.height=160;
        let blank=false;
        try{const ctx=canvas.getContext('2d');if(ctx){ctx.drawImage(bitmap,0,0,160,160);const rgba=ctx.getImageData(0,0,160,160).data;let ink=0;for(let i=0;i<rgba.length;i+=4)if(rgba[i+3]>0&&Math.min(rgba[i],rgba[i+1],rgba[i+2])<235)ink++;blank=ink===0;}}
        finally{bitmap.close();canvas.width=canvas.height=0;}
        if(blank){reason='blank raster';delete snapshot.pages[String(page)];skipped.push(page);console.info('[revision page]',{page,reason});continue;}
        ocr??=createPdfOcr();
        const regions=await deadline(ocr.recognizeRegions!(image),120000);check();
        const readable=regions.filter(r=>r.role==='body'||r.role==='index'||r.role==='margin');
        const chosen=readable.some(r=>r.paragraphs.some(t=>t.trim()))?readable:regions.filter(r=>r.role==='graphic'||r.role==='header');
        const paragraphs=chosen.flatMap(r=>r.paragraphs).filter(t=>t.trim());
        if(!paragraphs.length||chosen.some(r=>r.uncertain.length))throw new Error('OCR returned no reliable text');
        snapshot.pages[String(page)]={page,paragraphs,ocr:true};
        console.info('[revision page]',{page,reason,recovery:'on-device OCR'});
      }catch(e){check();delete snapshot.pages[String(page)];skipped.push(page);console.info('[revision page]',{page,reason,recovery:'skipped',detail:(e as Error).message});
        // A failed/timed-out worker must not hold later pages hostage.
        if(ocr){void ocr.dispose?.();ocr=undefined;}
      }
    }
  }finally{void ocr?.dispose?.();await handle?.close?.();}
  snapshot.pageCount=Math.max(snapshot.pageCount,0,...pages);
  return {doc:snapshot,skipped};
}
