import {expect,it} from 'vitest';
import {canReadPdf,type StoredPdfRecord} from './pdfStorage';
const legacy={id:'legacy title',fileName:'book.pdf',sizeBytes:22,uploadedAt:'2027-01-02',storageType:'device'} as StoredPdfRecord;
it('keeps unowned legacy titles inaccessible to signed-in accounts without deleting them',()=>{
  expect(canReadPdf(legacy,'owner-b')).toBe(false);
  expect(canReadPdf(legacy,null)).toBe(true);
});
it('associates newly imported PDF data with its originating account',()=>{
  const row={...legacy,owner:'owner-a'};
  expect(canReadPdf(row,'owner-a')).toBe(true);
  expect(canReadPdf(row,'owner-b')).toBe(false);
  expect(canReadPdf(row,null)).toBe(false);
});
