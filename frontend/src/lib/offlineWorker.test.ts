import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {describe,expect,it,vi} from 'vitest';

const code=readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8');
function worker() {
  const listeners: Record<string,(e:any)=>void>={};
  const fetch=vi.fn(async()=>({ok:true,clone(){return this}}));
  const cache={match:vi.fn(async()=>undefined),put:vi.fn(async()=>{}),keys:vi.fn(async()=>[])};
  const remove=vi.fn(async()=>true);
  const caches={open:vi.fn(async()=>cache),match:cache.match,keys:vi.fn(async()=>['other-app','mypro-offline-data','mypro-shell-v0','mypro-shell-v1','mypro-assets-v1']),delete:remove};
  const self={location:{origin:'https://mypro.example'},clients:{claim:vi.fn(async()=>{})},addEventListener:(k:string,v:(e:any)=>void)=>listeners[k]=v};
  runInNewContext(code,{self,URL,caches,fetch});
  function request(path:string,headers:Record<string,string>={},destination='') {
    const respondWith=vi.fn();
    listeners.fetch({request:{method:'GET',url:'https://mypro.example'+path,headers:new Headers(headers),destination,mode:'cors'},respondWith});
    return respondWith;
  }
  return {listeners,request,remove};
}
describe('offline service worker cache boundary',()=>{
  it.each(['/api/v1/health','/auth/refresh','/private/record'])('never handles protected or unknown same-origin URLs: %s',p=>expect(worker().request(p)).not.toHaveBeenCalled());
  it('never caches authenticated asset-looking requests',()=>expect(worker().request('/assets/secret.js',{Authorization:'Bearer token'},'script')).not.toHaveBeenCalled());
  it('retains public worker and versioned OCR model requests',async()=>{
    const w=worker();
    const asset=w.request('/assets/main.js',{},'script');
    const model=w.request('/ocr-assets/v6.1.2-eng1.0.0/eng.traineddata.gz');
    expect(asset).toHaveBeenCalled();expect(model).toHaveBeenCalled();
    await asset.mock.calls[0][0];await model.mock.calls[0][0];
  });
  it('only deletes retired shell/asset caches, not other stores',async()=>{
    const w=worker();let promise:Promise<unknown>|undefined;
    w.listeners.activate({waitUntil:(v:Promise<unknown>)=>{promise=v}});
    await promise;
    expect(w.remove.mock.calls).toEqual([['mypro-shell-v0']]);
  });
});
