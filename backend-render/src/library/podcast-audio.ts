import { BadGatewayException, Controller, ForbiddenException, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { Response as ExpressResponse } from 'express';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { SupabaseService } from '../common/supabase.service';
import { one } from '../common/crud';
const MAX_BYTES=512*1024*1024;
type ApprovedEpisode={videoId:string; enclosure:string; bytes:number; redirectHosts:string[]};
const active=new Set<string>();
/** Explicit server-side catalog from verified public publisher RSS. A client
 * supplies a GUID and its owned item, NEVER a target URL or request headers.
 * Disabled unless the deployment owner configures the catalog. */
export function configuredEpisode(guid:string,raw=process.env.PODCAST_RELAY_EPISODES):ApprovedEpisode|null{
  try {
    const entries=JSON.parse(raw??'{}') as Record<string,ApprovedEpisode>;
    if(!Object.hasOwn(entries,guid))return null;
    const item=entries[guid];
    if(!/^[A-Za-z0-9_-]{11}$/.test(item.videoId)||!Number.isSafeInteger(item.bytes)||item.bytes<=0||item.bytes>MAX_BYTES||!Array.isArray(item.redirectHosts)||!item.redirectHosts.length||typeof item.enclosure!=='string')return null;
    return item;
  }catch{return null;}
}
export function validPublisherUrl(raw:string,hosts:string[]):URL{
  const u=new URL(raw);
  if(u.protocol!=='https:'||u.username||u.password||u.port||!hosts.includes(u.hostname)||
    /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|youtube-nocookie\.com|ytimg\.com)$/i.test(u.hostname)||
    /(^localhost$|\.local$|^\d+\.\d+\.\d+\.\d+$|:)/i.test(u.hostname))throw new Error('Unapproved publisher URL');
  return u;
}
export function youtubeIdentity(raw:string):string|null{
  try{
    const u=new URL(raw);
    if(!['https:','http:'].includes(u.protocol))return null;
    const id=u.hostname==='youtu.be'?u.pathname.slice(1):['youtube.com','www.youtube.com','m.youtube.com'].includes(u.hostname)?u.searchParams.get('v'):null;
    return id&&/^[A-Za-z0-9_-]{11}$/.test(id)?id:null;
  }catch{return null;}
}
export async function fetchPublisherAudio(item:ApprovedEpisode,signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<Response>{
  let url=validPublisherUrl(item.enclosure,item.redirectHosts);
  for(let hop=0;hop<5;hop++){
    const response=await fetcher(url,{method:'GET',signal,redirect:'manual',headers:{Accept:'audio/*','Accept-Encoding':'identity'}});
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location');await response.body?.cancel();
      if(!location)throw new Error('Missing publisher redirect');
      url=validPublisherUrl(new URL(location,url).href,item.redirectHosts);continue;
    }
    const length=Number(response.headers.get('content-length'));
    if(response.status!==200||!response.body||!response.headers.get('content-type')?.toLowerCase().startsWith('audio/')||length!==item.bytes){
      await response.body?.cancel();throw new Error('Publisher audio unavailable or changed');
    }
    return response;
  }
  throw new Error('Too many publisher redirects');
}
@Controller('library')
@UseGuards(AuthGuard)
export class PodcastAudioController{
  constructor(private readonly supabase:SupabaseService){}
  @Get(':id/podcast-audio')
  async audio(@CurrentUser() user:AuthUser,@Param('id') id:string,@Query('guid') guid:string,@Res() res:ExpressResponse){
    if(!guid||guid.length>150||!/^[-\w]+$/.test(guid))throw new ForbiddenException('Audio source not approved.');
    const approved=configuredEpisode(guid);
    if(!approved)throw new ForbiddenException('Audio relay is not configured for this episode.');
    const db=this.supabase.forUser(user.token);
    const row=one(await db.from('library_items').select('type,podcast_details(youtube_url)').eq('id',id).eq('user_id',user.id).maybeSingle()) as {type:string;podcast_details?:{youtube_url?:string}|{youtube_url?:string}[]};
    const details=Array.isArray(row.podcast_details)?row.podcast_details[0]:row.podcast_details;
    if(row.type!=='podcast'||youtubeIdentity(details?.youtube_url??'')!==approved.videoId)throw new ForbiddenException('Source does not match your episode.');
    if(active.has(user.id))throw new ForbiddenException('One audio transfer at a time.');
    active.add(user.id);
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),20*60*1000);
    const closed=()=>abort.abort();res.once('close',closed);
    try{
      const source=await fetchPublisherAudio(approved,abort.signal);
      res.setHeader('Content-Type',source.headers.get('content-type')!);
      res.setHeader('Content-Length',String(approved.bytes));
      res.setHeader('Cache-Control','private, no-store, no-transform');
      let bytes=0;
      const limit=new Transform({transform(chunk,_encoding,cb){bytes+=chunk.length;if(bytes>approved.bytes)cb(new Error('Audio exceeded verified length'));else cb(null,chunk);},flush(cb){cb(bytes===approved.bytes?null:new Error('Truncated audio'))}});
      // No disk, object storage, database, or whole-file buffering.
      await pipeline(Readable.fromWeb(source.body as never),limit,res,{signal:abort.signal});
    }catch{
      if(!res.headersSent&&!res.destroyed)throw new BadGatewayException('Could not retrieve publisher audio.');
      if(!res.destroyed)res.destroy();
    }finally{clearTimeout(timer);res.off('close',closed);abort.abort();active.delete(user.id);}
  }
}
