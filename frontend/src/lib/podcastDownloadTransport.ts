import { client } from './client';
import { publicHttps, type PodcastSource } from './podcastRss';
import type { DownloadTransport } from './offlinePodcasts';

export class PodcastDiscoveryError extends Error {
  constructor(message: string, public readonly noMatch = false, public readonly status?:number) { super(message); }
}
async function apiRequest(itemId: string, endpoint: string, signal: AbortSignal, approval?:string): Promise<Response> {
  const root=String(import.meta.env.VITE_API_URL??'').replace(/\/$/,'');
  if(!root)throw new Error('My Pro API is unavailable. Enter the official RSS feed for a direct download.');
  const token=await client.auth.getAccessToken();
  if(!token)throw new Error('Sign in before finding or downloading publisher audio.');
  return fetch(root+'/library/'+encodeURIComponent(itemId)+'/'+endpoint,{
    headers:{Authorization:'Bearer '+token,...(approval ? {'X-Podcast-Approval':approval}: {})},signal,credentials:'omit',cache:'no-store',redirect:'error',
  });
}

/** The backend owns discovery and verifies the saved item; the browser never
 * sends arbitrary audio URLs to the relay; an explicit RSS URL is validated. No episode-specific build settings. */
export async function discoverPodcastSource(itemId: string, signal: AbortSignal, manualFeed?:string, refreshApproval?:string): Promise<PodcastSource> {
  const params=new URLSearchParams();if(manualFeed)params.set('feed',publicHttps(manualFeed).href);if(refreshApproval)params.set('refresh','1');
  const endpoint='podcast-source'+(params.size?'?'+params.toString():'');
  const response=await apiRequest(itemId,endpoint,signal,refreshApproval);
  if(response.status===404)throw new PodcastDiscoveryError('No unique RSS audio found. This episode remains stream-only.',true);
  if(!response.ok)throw new PodcastDiscoveryError(await responseReason(response,manualFeed?'RSS resolution failed':'Publisher discovery unavailable'),false,response.status);
  const source=await response.json() as PodcastSource;
  if(typeof source.guid!=='string'||!source.guid||source.guid.length>1000||typeof source.title!=='string'||
    typeof source.feed!=='string'||typeof source.audioUrl!=='string'||
    !(source.bytes===null||Number.isSafeInteger(source.bytes)&&source.bytes>0&&source.bytes<=512*1024*1024)||
    !Number.isFinite(source.duration)||source.duration<0)throw new PodcastDiscoveryError('Invalid publisher source.');
  if(source.approval!==undefined&&(typeof source.approval!=='string'||source.approval.length>6000))throw new PodcastDiscoveryError('Invalid publisher approval.');
  publicHttps(source.feed);publicHttps(source.audioUrl);
  return manualFeed?{...source,manualFeed:publicHttps(manualFeed).href}:source;
}

async function responseReason(response:Response, label:string) {
  let detail='';
  try { const body=await response.json(); if(typeof body.message==='string') detail=body.message.slice(0,300); } catch { /* non-JSON gateway error */ }
  return detail ? `${detail} (API HTTP ${response.status})` : `${label} (HTTP ${response.status}).`;
}

/** Browser-first. Where CORS/redirects prevent direct downloads, the existing
 * authenticated API re-verifies the publisher and streams with no persistence. */
export function podcastDownloadTransport(itemId?:string,onSource?:(source:PodcastSource)=>void):DownloadTransport {
  return async(source,signal,onTransferSource)=>{
    try {
      const r=await fetch(publicHttps(source.audioUrl),{signal,credentials:'omit',mode:'cors',redirect:'follow'});
      if(r.status===200&&r.body&&r.type!=='opaque'){
        try{publicHttps(r.url||source.audioUrl);}catch(e){await r.body.cancel();throw e;}
        if(!r.headers.get('content-type')?.toLowerCase().startsWith('audio/')){
          await r.body.cancel();throw new Error('Publisher audio changed.');
        }
        return r;
      }
      await r.body?.cancel();
      if([401,403,451].includes(r.status))throw new Error(`Publisher audio is not publicly available (HTTP ${r.status}).`);
    }catch(e){
      if(signal.aborted)throw e;
      if(e instanceof Error&&(/Publisher audio is not publicly available|Publisher audio changed|Use a public HTTPS/.test(e.message)))throw e;
    }
    if(!itemId)throw new Error('Publisher blocks browser downloads. This episode remains stream-only.');
    const update=(updated:PodcastSource)=>{source=updated;onSource?.(updated);onTransferSource?.(updated);};
    const relay=async()=>{
      const response=await apiRequest(itemId,'podcast-audio?guid='+encodeURIComponent(source.guid)+'&feed='+encodeURIComponent(source.manualFeed??source.feed),signal,source.approval);
      const approval=response.headers.get('x-podcast-approval');
      if(response.status!==409&&approval&&approval.length<=6000&&approval!==source.approval)update({...source,approval});
      return response;
    };
    let response=await relay();
    // Only an explicit missing/gone enclosure merits a new search. Never
    // rediscover on a transient transfer failure, cancel, 403, or rate limit.
    if(response.status===409){
      const body=await response.clone().json().catch(()=>null);
      if(body?.code==='PODCAST_SOURCE_STALE'){
        await response.body?.cancel();
        const previousApproval=source.approval;
        update({...source,approval:undefined});
        const fresh=await discoverPodcastSource(itemId,signal,source.manualFeed??source.feed,previousApproval);
        update(fresh);
        response=await relay(); // at most one refresh per download attempt
      }
    }
    if(!response.ok)throw new Error(await responseReason(response,'Publisher audio relay failed'));
    return response;
  };
}
