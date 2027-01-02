/** Native weights and web storage are separate. The web estimate already
 * includes PDFs, so never add PDFs to the estimate a second time. */
export function ownStorage(bookBytes:number,webBytes:number|undefined,modelBytes:number|undefined){
  const appBytes=webBytes===undefined?undefined:Math.max(0,webBytes-bookBytes);
  const segments=[bookBytes,modelBytes??0,appBytes??0];
  return {appBytes,segments,total:segments.reduce((sum,value)=>sum+value,0)};
}
export function bytesLabel(bytes:number){
  const units=['B','KB','MB','GB','TB'];
  const value=Math.max(0,Number.isFinite(bytes)?bytes:0);
  const i=value<1000?0:Math.min(units.length-1,Math.floor(Math.log10(value)/3));
  return `${Number((value/1000**i).toFixed(i===0?0:1))} ${units[i]}`;
}
