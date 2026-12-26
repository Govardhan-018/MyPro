import { client } from './client';
import { publicHttps } from './podcastRss';
import type { DownloadTransport } from './offlinePodcasts';
/** Browser-first; the optional bounded authenticated relay never persists media. */
export function podcastDownloadTransport(itemId?:string):DownloadTransport {
  return async(source,signal)=>{
    try {
      const r=await fetch(publicHttps(source.audioUrl),{signal,credentials:'omit',mode:'cors',redirect:'error'});
      if(r.ok&&r.body&&r.type!=='opaque'){publicHttps(r.url||source.audioUrl);return r;}
      await r.body?.cancel();
      if([401,403,404,451].includes(r.status))throw new Error('Publisher audio is not publicly available.');
    }catch(e){
      if(signal.aborted)throw e;
      if(e instanceof Error&&e.message==='Publisher audio is not publicly available.')throw e;
    }
    if(!itemId||import.meta.env.VITE_PODCAST_RELAY_ENABLED!=='true')throw new Error('Publisher blocks browser downloads. This episode remains stream-only.');
    const root=String(import.meta.env.VITE_API_URL??'').replace(/\/$/,'');
    if(!root)throw new Error('Audio relay is not configured.');
    const token=await client.auth.getAccessToken();
    if(!token)throw new Error('Sign in before downloading.');
    return fetch(root+'/library/'+encodeURIComponent(itemId)+'/podcast-audio?guid='+encodeURIComponent(source.guid),{headers:{Authorization:'Bearer '+token},signal,credentials:'omit',cache:'no-store'});
  };
}
