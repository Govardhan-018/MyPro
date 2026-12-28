import { BadGatewayException, Controller, ForbiddenException, Get, Headers, Logger, NotFoundException, Param, Query, Res, ServiceUnavailableException, UseGuards, BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import type { Response as ExpressResponse } from 'express';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AuthGuard, CurrentUser, type AuthUser } from '../common/auth.guard';
import { SupabaseService } from '../common/supabase.service';
import { one } from '../common/crud';
import { discoverPublisherSource, resolveManualPublisherSource, invalidatePublisherFeed, type PodcastIdentity, type PublisherSource } from './podcast-discovery';
import { env } from '../config/env';
import { issuePodcastApproval, podcastIdentityKey, readPodcastApproval } from './podcast-approval';
import { MAX_AUDIO_BYTES, openPublic, publicPublisherUrl, type PublicRequest } from './podcast-public-http';

const active = new Set<string>();
const discoveries = new Map<string, Promise<PublisherSource>>();
const discoveryOwners = new Set<string>();
const cache = new Map<string, { identity: string; source: PublisherSource; expires: number }>();
const budget = new Map<string, { count: number; expires: number }>();
const staleRefreshes = new Map<string,{expires:number}>();
const CACHE_TTL = 24 * 60 * 60_000;
function prune<T extends {expires: number}>(map: Map<string,T>, max: number) {
  for (const [key, entry] of map) if (entry.expires <= Date.now()) map.delete(key);
  while (map.size >= max) map.delete(map.keys().next().value!);
}
export function youtubeIdentity(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port) return null;
    const id = u.hostname === 'youtu.be' ? u.pathname.slice(1) :
      ['youtube.com','www.youtube.com','m.youtube.com'].includes(u.hostname) ?
      u.searchParams.get('v') ?? u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})$/)?.[1] : null;
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

/** Reconnect only to the public enclosure found in a verified publisher RSS.
 * Every redirect is validated and DNS-pinned; no URL from the client is used. */
export class PublisherAudioHttpError extends Error {
  constructor(public readonly status:number, host:string) { super(`Publisher returned HTTP ${status} (${host}).`); }
}
export async function fetchPublisherAudio(source: PublisherSource, signal: AbortSignal, get: PublicRequest = openPublic, range?: string) {
  const result = await (range ? get(source.audioUrl, signal, 'audio/*', undefined, range) : get(source.audioUrl, signal, 'audio/*'));
  const { response } = result;
  const contentType = response.headers['content-type']?.toLowerCase();
  const length = Number(response.headers['content-length']);
  const status = response.statusCode ?? 0;
  const fail = (reason: string): never => { response.destroy(); throw new Error(reason); };
  if (status !== 200 && status !== 206) { response.destroy(); throw new PublisherAudioHttpError(status,result.url.hostname); }
  if (!contentType?.startsWith('audio/')) fail(`Publisher returned ${contentType || 'no content type'}, not audio.`);
  if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') fail('Publisher returned compressed audio transport.');
  if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_AUDIO_BYTES) fail('Publisher audio length is missing, invalid, or exceeds 512 MB.');
  const contentRange = response.headers['content-range'];
  if (status === 206) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange ?? '');
    if (!range || !match) fail('Publisher returned an unexpected partial response.');
    const [, first, last, total] = match!;
    const start = Number(first), end = Number(last), size = Number(total);
    const request = /^bytes=(\d+)-(\d*)$/.exec(range!)!;
    if (![start,end,size].every(Number.isSafeInteger) || start !== Number(request[1]) || end < start || end >= size || size > MAX_AUDIO_BYTES || end-start+1 !== length || (request[2] && end !== Math.min(Number(request[2]),size-1)) || (!request[2] && end !== size-1)) fail('Publisher returned an invalid byte range.');
  }
  // The HTTP representation is authoritative: dynamic podcast ads can change
  // the enclosure's advertised length. Enforce the actual bounded byte count.
  return { response, contentType: contentType!, length, status, contentRange };
}

@Controller('library')
@UseGuards(AuthGuard)
export class PodcastAudioController {
  private readonly logger = new Logger(PodcastAudioController.name);
  constructor(private readonly supabase: SupabaseService) {}

  private async identity(user: AuthUser, id: string): Promise<PodcastIdentity> {
    const db = this.supabase.forUser(user.token);
    type Details = { youtube_url?: string; channel?: string; episode_title?: string; duration_seconds?: number };
    const row = one(await db.from('library_items').select('type,title,creator,podcast_details(youtube_url,channel,episode_title,duration_seconds)').eq('id',id).eq('user_id',user.id).maybeSingle()) as {type:string;title:string;creator?:string;podcast_details?:Details|Details[]};
    const details = Array.isArray(row.podcast_details) ? row.podcast_details[0] : row.podcast_details;
    const videoId = youtubeIdentity(details?.youtube_url ?? '');
    if (row.type !== 'podcast' || !videoId) throw new ForbiddenException('This item is not a saved YouTube podcast.');
    return { videoId, title: details?.episode_title || row.title, channel: details?.channel || '', creator: row.creator || '', duration: details?.duration_seconds || 0 };
  }

  private async resolve(user: AuthUser, id: string, identity: PodcastIdentity, approval?:string, manualFeed?:string, refresh=false): Promise<PublisherSource> {
    const hash = podcastIdentityKey(identity);
    let feed: string | undefined;
    if (manualFeed !== undefined) {
      try { if (typeof manualFeed !== 'string') throw new Error(); feed=publicPublisherUrl(manualFeed).href; }
      catch { throw new BadRequestException('RSS URL must be a public HTTPS publisher feed.'); }
    }
    const key = user.id + ':' + id;
    const previous = cache.get(key);
    if (!refresh && previous?.identity === hash && previous.expires > Date.now() && (!feed || previous.source.feed === feed)) return previous.source;
    const verified=readPodcastApproval(env().INTERNAL_SERVICE_TOKEN,approval,user.id,id,hash);
    if(!refresh && verified && (!feed || verified.feed === feed)){prune(cache,100);cache.set(key,{identity:hash,source:verified,expires:Date.now()+CACHE_TTL});return verified;}
    const discoveryKey=key+':'+hash+':'+(feed??'auto')+':'+refresh;
    const running=discoveries.get(discoveryKey);
    if(running)return running;
    if (discoveryOwners.has(user.id) || discoveries.size >= 4) throw new ServiceUnavailableException('Podcast discovery is busy. Try again shortly.');
    prune(budget, 512);
    const counter = budget.get(user.id) ?? { count: 0, expires: Date.now() + 60_000 };
    if (counter.count >= 4) throw new HttpException('Too many new podcast searches. Try again in a minute.',429);
    counter.count++; budget.set(user.id, counter);
    discoveryOwners.add(user.id);
    const search=(async()=>{
      try {
        const signal = AbortSignal.timeout(50_000);
        if (refresh && feed) invalidatePublisherFeed(feed);
        const guid = verified?.feed === feed ? verified?.guid : undefined;
        const source = feed ? await resolveManualPublisherSource(identity, feed, signal, openPublic, guid) : await discoverPublisherSource(identity, signal);
        prune(cache, 100); cache.set(key, { identity: hash, source, expires: Date.now() + CACHE_TTL });
        return source;
      } catch (e) {
        if (e instanceof Error && /^(No |Episode metadata is incomplete)/.test(e.message))
          throw new NotFoundException('No unique publisher RSS audio found. This episode remains stream-only.');
        const reason = e instanceof Error ? e.message : 'Unknown discovery error';
        this.logger.warn(`Podcast discovery failed: ${reason}`);
        throw new BadGatewayException(reason);
      } finally { discoveries.delete(discoveryKey);discoveryOwners.delete(user.id); }
    })();
    discoveries.set(discoveryKey,search);
    return search;
  }

  @Get(':id/podcast-source')
  async source(@CurrentUser() user: AuthUser, @Param('id') id: string, @Res({ passthrough: true }) res: ExpressResponse, @Headers('x-podcast-approval') approval?:string, @Query('feed') feed?:string, @Query('refresh') refresh?:string) {
    res.setHeader('Cache-Control', 'private, no-store');
    const identity=await this.identity(user,id);
    const source=await this.resolve(user,id,identity,approval,feed,refresh==='1');
    return {...source,approval:issuePodcastApproval(env().INTERNAL_SERVICE_TOKEN,user.id,id,podcastIdentityKey(identity),source)};
  }

  @Get(':id/podcast-audio')
  async audio(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('guid') guid: string, @Res() res: ExpressResponse, @Headers('range') range?: string, @Headers('x-podcast-approval') approval?:string, @Query('feed') feed?:string) {
    if (typeof guid !== 'string' || !guid || guid.length > 1000) throw new ForbiddenException('Audio source not approved.');
    if (range && (!/^bytes=\d{1,12}-\d{0,12}$/.test(range) || Number(range.split('-')[0].slice(6)) >= MAX_AUDIO_BYTES || (range.split('-')[1] && Number(range.split('-')[1]) < Number(range.split('-')[0].slice(6))))) throw new BadRequestException('Only a single forward byte range is supported.');
    if (active.has(user.id) || active.size >= 3) throw new ServiceUnavailableException('One download at a time. Try again shortly.');
    active.add(user.id);
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 20 * 60 * 1000);
    const closed = () => abort.abort(); res.once('close', closed);
    let attempted:PublisherSource|undefined;
    try {
      const identity=await this.identity(user,id);
      const approved = await this.resolve(user, id,identity,approval,feed);
      attempted=approved;
      if (guid !== approved.guid) throw new ForbiddenException('Source does not match your verified episode.');
      const receipt=issuePodcastApproval(env().INTERNAL_SERVICE_TOKEN,user.id,id,podcastIdentityKey(identity),approved);
      if(receipt)res.setHeader('X-Podcast-Approval',receipt);
      abort.signal.throwIfAborted();
      const source = await fetchPublisherAudio(approved, abort.signal, openPublic, range);
      res.status(source.status);
      if (source.contentRange) res.setHeader('Content-Range', source.contentRange);
      if (source.status === 206 || source.response.headers['accept-ranges'] === 'bytes') res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', source.contentType);
      res.setHeader('Content-Length', String(source.length));
      res.setHeader('Cache-Control', 'private, no-store, no-transform');
      let bytes = 0;
      const limit = new Transform({
        transform(chunk, _encoding, cb) { bytes += chunk.length; if (bytes > source.length) cb(new Error('Audio exceeded verified length')); else cb(null, chunk); },
        flush(cb) { cb(bytes === source.length ? null : new Error('Truncated audio')); },
      });
      // Backpressure streams only in-flight bytes; never write to cloud disk,
      // database, object storage or a whole-file server cache.
      await pipeline(source.response, limit, res, { signal: abort.signal });
    } catch (e) {
      // A transfer failure is not a failed episode match. Keep the verified
      // source through timeout, connection loss, cancel, or concurrent play.
      // Only a publisher's explicit missing/gone response warrants rediscovery.
      const staleKey=user.id+':'+id+':'+(attempted?.guid??'')+':'+(attempted?.audioUrl??'');
      prune(staleRefreshes,100);
      const stale=e instanceof PublisherAudioHttpError && (e.status===404||e.status===410) && !staleRefreshes.has(staleKey);
      if(stale){staleRefreshes.set(staleKey,{expires:Date.now()+60_000});cache.delete(user.id+':'+id);if(attempted)invalidatePublisherFeed(attempted.feed);}
      if (!res.headersSent && !res.destroyed) {
        if (e instanceof HttpException) throw e;
        if(stale)throw new ConflictException({message:(e as Error).message,code:'PODCAST_SOURCE_STALE'});
        const reason = e instanceof Error ? e.message : 'Unknown publisher error';
        this.logger.warn(`Podcast audio relay failed: ${reason}`);
        throw new BadGatewayException(`Could not retrieve publisher audio: ${reason}`);
      }
      if (!abort.signal.aborted) this.logger.warn(`Podcast audio interrupted: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.destroyed) res.destroy();
    } finally {
      clearTimeout(timer); res.off('close', closed); abort.abort(); active.delete(user.id);
    }
  }
}
