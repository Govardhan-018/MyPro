import {describe,it,expect,vi} from 'vitest';
import type {PdfTextDoc} from '@mypro/shared';
const {open,blob,recognize,dispose}=vi.hoisted(()=>({open:vi.fn(),blob:vi.fn(),recognize:vi.fn(),dispose:vi.fn()}));
vi.mock('../utils/pdfStorage',()=>({getPdfBlobByAnyKey:blob}));
vi.mock('./pdfEngine',()=>({pdfEngine:{open}}));
vi.mock('./pdfOcr',()=>({createPdfOcr:()=>({recognizeRegions:recognize,dispose})}));
import {prepareRevisionPages} from './localRevisionPages';
describe('revision page recovery',()=>{
 it('keeps clean text, retries review-required pages locally, skips OCR failures and blank pages',async()=>{
  const doc:PdfTextDoc={version:1,pageCount:5,extractedAt:'now',toc:[],pages:{'1':{page:1,paragraphs:['Clean page.']},'3':{page:3,paragraphs:['Suspect extraction.'],reviewRequired:true},'5':{page:5,paragraphs:['Another bad page.'],reviewRequired:true}}};
  blob.mockResolvedValue(new Blob(['pdf']));
  const renderPage=vi.fn(async(page:number)=>({page,bytes:new ArrayBuffer(1),mimeType:'image/png',width:1,height:1}));
  open.mockResolvedValue({pageCount:5,renderPage,needsOcr:async()=>true,close:vi.fn()});
  vi.stubGlobal('createImageBitmap',async()=>({close:()=>{}}));
  const pixels=new Uint8ClampedArray(160*160*4);pixels.fill(255);pixels[0]=0;
  let render=0;
  vi.stubGlobal('document',{createElement:()=>({getContext:()=>({drawImage:()=>{},getImageData:()=>({data:++render===2?new Uint8ClampedArray(160*160*4).fill(255):pixels})})})});
  recognize.mockResolvedValueOnce([{role:'body',paragraphs:['Recovered text.'],uncertain:[]}]).mockRejectedValueOnce(new Error('OCR failed'));
  const result=await prepareRevisionPages('source',doc,[1,3,4,5],()=>{},()=>{});
  expect(result.doc.pages['1'].paragraphs).toEqual(['Clean page.']);
  expect(result.doc.pages['3'].paragraphs).toEqual(['Recovered text.']);
  expect(result.skipped).toEqual([4,5]);
  expect(doc.pages['3'].reviewRequired).toBe(true);
  expect(renderPage.mock.calls.map(c=>c[0])).toEqual([3,4,5]);
  vi.unstubAllGlobals();
 });
 it('continues with saved good pages when the original PDF is unavailable',async()=>{
  blob.mockResolvedValue(null);
  const result=await prepareRevisionPages('source',null,[3,10],()=>{},()=>{});
  expect(result.skipped).toEqual([3,10]);
 });
});
