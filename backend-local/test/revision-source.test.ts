import 'reflect-metadata';
import { describe, it, vi, expect } from 'vitest';
import { RevisionService } from '../src/assistant/revision.service';
import { REVISION_FORMAT_VERSION } from '../src/assistant/revision-composer';
describe('incremental book source selection',()=>{
  it('uses saved note and pages 60–77, never previous pages', async()=>{
    const service = new RevisionService({} as never,{} as never);
    const internal = service as unknown as {
      units:(...args:any[])=>Promise<any[]>;
      bookUnits:(...args:any[])=>Promise<any[]>;
      needsFullRegeneration:(...args:any[])=>boolean;
    };
    const user={id:'user',token:'fixture'};
    const snapshot={type:'book',position:77,annotations:[],bookmarks:[],state:{annotations:{},bookmarks:{},contentVersion:'sync'},contentVersion:'sync'};
    const saved={content:'Previous note',processed_position:59,format_version:REVISION_FORMAT_VERSION,processed_state:{annotations:{},bookmarks:{},contentVersion:'sync'}};
    const book=vi.spyOn(internal,'bookUnits').mockResolvedValue([{label:'Page 60',text:'New material'}]);
    expect(internal.needsFullRegeneration(saved,snapshot)).toBe(false);
    const units=await internal.units(user,snapshot,saved,false);
    expect(units[0]).toMatchObject({label:'Previous saved revision',text:'Previous note'});
    expect(book).toHaveBeenCalledWith(user,snapshot,60);
    expect(units[1]).toMatchObject({label:'Page 60',text:'New material'});
  });
  it('does not download the book for a no-new-pages refresh',async()=>{
    const service=new RevisionService({} as never,{} as never);
    const internal=service as unknown as {units:(...args:any[])=>Promise<any[]>};
    const units=await internal.units({id:'user',token:'fixture'},
      {type:'book',position:77,pdfPath:'fixture',annotations:[],bookmarks:[],state:{}},
      {content:'Previous note',processed_position:77},false);
    expect(units).toEqual([{label:'Previous saved revision',text:'Previous note',priority:10}]);
  });
});
