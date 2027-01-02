import {describe,it,expect} from 'vitest';
import {ownStorage,bytesLabel} from './storageAccounting';
describe('MyPro own storage',()=>{
  it('adds native models to the web estimate without counting PDFs twice',()=>{
    const {total,segments,appBytes}=ownStorage(3_000_000,10_500_000,347_251_840);
    expect(total).toBe(357_751_840);
    expect(appBytes).toBe(7_500_000);
    expect(segments.reduce((a,b)=>a+b,0)).toBe(total);
  });
  it('retains known local bytes when web usage is unavailable or underestimated',()=>{
    expect(ownStorage(8_000_000,undefined,20_000_000).total).toBe(28_000_000);
    expect(ownStorage(8_000_000,2_000_000,undefined)).toEqual({appBytes:0,segments:[8_000_000,0,0],total:8_000_000});
  });
  it('uses decimal byte units consistently',()=>{
    expect(bytesLabel(0)).toBe('0 B');
    expect(bytesLabel(347_251_840)).toBe('347.3 MB');
    expect(bytesLabel(1_000_000_000)).toBe('1 GB');
  });
});
