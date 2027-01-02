import {describe,it,expect} from 'vitest';
import {ReaderService,localRevisionInput} from '../src/library/reader.module';
const id='8f3c1d1e-4b7a-4c1e-9a2b-1c2d3e4f5a6b';
const input={id,source_type:'book' as const,parent_id:null,model:'Gemma',model_version:'v1',format_version:1,source_fingerprint:'a'.repeat(64),sections:[{parts:[{key:'page:1:0',hash:'b'.repeat(64)}],text:'A reading note.'}],content:'A reading note.',position:1,coverage:'pages' as const,generated_at:'2027-01-02T00:00:00Z'};
const user={id:'owner',token:'token'} as any;
function fixture(){
 const rows=new Map<string,any>();
 const source={id:'book',type:'book'};
 const db={from:(table:string)=>({
  insert:(row:any)=>({select:()=>({single:async()=>{if(rows.has(row.id))return{data:null,error:{code:'23505'}};rows.set(row.id,{...row,created_at:'now'});return{data:row,error:null};}})}),
  select:()=>{const filters:Record<string,string>={};const q={eq:(k:string,v:string)=>{filters[k]=v;return q;},maybeSingle:async()=>({data:table==='library_items'?(filters.id===source.id?source:null):(rows.get(filters.id)?.library_item_id===filters.library_item_id?rows.get(filters.id):null),error:null})};return q;}
 })};
 return {rows,service:new ReaderService({forUser:()=>db} as any)};
}
describe('immutable local revision upload',()=>{
 it('accepts the exact same retry and preserves concurrent distinct IDs',async()=>{
  const {rows,service}=fixture();
  const first=await service.saveLocalRevision(user,'book',input);
  expect(await service.saveLocalRevision(user,'book',input)).toEqual(first);
  await service.saveLocalRevision(user,'book',{...input,id:'9f3c1d1e-4b7a-4c1e-9a2b-1c2d3e4f5a6b'});
  expect(rows.size).toBe(2);
 });
 it('rejects altered replay without rewriting the original',async()=>{
  const {rows,service}=fixture();await service.saveLocalRevision(user,'book',input);
  await expect(service.saveLocalRevision(user,'book',{...input,content:'different'})).rejects.toThrow('receipt mismatch');
  expect(rows.get(id).content).toBe(input.content);
 });
 it('rejects missing sources and oversized final notes',async()=>{
  const {service,rows}=fixture();
  await expect(service.saveLocalRevision(user,'other',input)).rejects.toThrow('source is missing');
  expect(rows.size).toBe(0);
  expect(localRevisionInput.safeParse(input).success).toBe(true);
  expect(localRevisionInput.safeParse({...input,content:'word '.repeat(300)}).success).toBe(false);
 });
});
