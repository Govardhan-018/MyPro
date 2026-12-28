import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib';
import { Logger } from '@nestjs/common';

export const MAX_AUDIO_BYTES = 512 * 1024 * 1024;
const BLOCKED = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|googlevideo\.com|ytimg\.com|youtubei\.googleapis\.com|youtube\.googleapis\.com)$/i;

/** No client-supplied relay target: even catalog and feed-provided URLs are
 * untrusted. Reject non-HTTPS, credentials, nonstandard ports and literal IPs. */
export function publicPublisherUrl(raw: string): URL {
  const url = new URL(raw);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.hostname !== host || !host.includes('.') || isIP(host) || host.includes(':') ||
      /(^|\.)(localhost|local|internal|lan|onion|test|invalid|home|arpa)$/.test(host) || BLOCKED.test(host) ||
      raw.length > 8192) throw new Error('Unapproved public publisher URL');
  return url;
}

/** Only globally routable DNS answers. Block special-use and mapped/tunnel
 * addresses, including ranges not covered by older ipaddr.js tables. */
export function isPublicAddress(raw: string): boolean {
  try {
    const address = ipaddr.parse(raw);
    if (address.range() !== 'unicast') return false;
    if (address.kind() === 'ipv4') {
      const v = address as ipaddr.IPv4;
      return !v.match(ipaddr.IPv4.parse('198.18.0.0'), 15) &&
        !v.match(ipaddr.IPv4.parse('192.0.0.0'), 24);
    }
    const v = address as ipaddr.IPv6;
    return v.match(ipaddr.IPv6.parse('2000::'), 3) &&
      !v.match(ipaddr.IPv6.parse('2001::'), 23) &&
      !v.match(ipaddr.IPv6.parse('3fff::'), 20);
  } catch { return false; }
}

export type PublicResponse = { url: URL; response: IncomingMessage; redirects?: number; elapsedMs?: number };
const logger = new Logger('PodcastPublisher');
export type PublicRequest = (url: string, signal: AbortSignal, accept: string, allowedHosts?: readonly string[], range?: string) => Promise<PublicResponse>;

type Address = {address: string; family: number};
type Resolve = (host: string) => Promise<Address[]>;
type Connect = (url: URL, selected: Address, signal: AbortSignal, accept: string, range?: string) => Promise<IncomingMessage>;
function pinnedRequest(url: URL, selected: Address, signal: AbortSignal, accept: string, range?: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: 'GET', signal, agent: false, family: selected.family,
      lookup: (_hostname, _options, cb) => cb(null, selected.address, selected.family),
      headers: { Accept: accept, 'Accept-Encoding': 'identity', 'User-Agent': 'MyPro-Podcast/1.0', ...(range ? { Range: range } : {}) },
      maxHeaderSize: 16 * 1024, timeout: 15_000,
    }, resolve);
    req.on('timeout', () => req.destroy(new Error('Publisher request timed out')));
    req.on('error', reject);
    req.end();
  });
}

/** Manual redirects are validated and independently DNS-pinned on every hop.
 * The directory request additionally limits redirects to its own hostname. */
export function createPublicRequest(resolve: Resolve = host => lookup(host, { all: true, verbatim: true }), connect: Connect = pinnedRequest): PublicRequest {
 return async (raw, signal, accept, allowedHosts, range) => {
  let url = publicPublisherUrl(raw);
  const started = Date.now();
  for (let hop = 0; hop < 12; hop++) {
    if (allowedHosts && !allowedHosts.includes(url.hostname)) throw new Error('Unexpected directory host');
    if (accept === 'audio/*' && /(^|\.)(apple\.com|mzstatic\.com)$/.test(url.hostname)) throw new Error('Directory previews are not publisher audio');
    signal.throwIfAborted();
    const addresses = await resolve(url.hostname);
    signal.throwIfAborted();
    if (!addresses.length || addresses.some(a => !isPublicAddress(a.address) || ![4,6].includes(a.family))) throw new Error('Publisher DNS is not public');
    // Connecting to the checked address, not looking up the hostname again,
    // prevents DNS rebinding. TLS still verifies the original hostname.
    const selected = addresses.find(a => a.family === 4) ?? addresses[0];
    const response = await (range ? connect(url, selected, signal, accept, range) : connect(url, selected, signal, accept));
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
      const location = response.headers.location;
      response.destroy();
      if (!location) throw new Error('Missing publisher redirect');
      url = publicPublisherUrl(new URL(location, url).href);
      continue;
    }
    return { url, response, redirects: hop, elapsedMs: Date.now() - started };
  }
  throw new Error('Too many publisher redirects');
 };
}
export const openPublic = createPublicRequest();

export class PublisherMetadataError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

export async function readPublicText(result: PublicResponse, max: number, step = 'Publisher metadata'): Promise<string> {
  const { response, url } = result;
  const status = response.statusCode ?? 0;
  const encoding = (response.headers['content-encoding'] || 'identity').toLowerCase();
  const declared = Number(response.headers['content-length'] ?? 0);
  const diagnostic = `${step} (${url.hostname}): HTTP ${status}; encoding=${encoding}; content-type=${response.headers['content-type'] ?? 'unknown'}; content-length=${declared || 'unknown'}; redirects=${result.redirects ?? 0}; headersMs=${result.elapsedMs ?? 'unknown'}`;
  const started = Date.now();
  if (status !== 200 || declared > max) {
    response.destroy(); logger.warn(diagnostic);
    throw new PublisherMetadataError(status !== 200 ? `${step}: publisher HTTP ${status} (${url.hostname})` : `${step}: response exceeds ${max} bytes (${url.hostname})`, status);
  }
  const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : null;
  if (encoding !== 'identity' && !decoder) {
    response.destroy(); logger.warn(diagnostic);
    throw new PublisherMetadataError(`${step}: unsupported content encoding ${encoding} (${url.hostname})`);
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  const forwardError = (error: Error) => decoder?.destroy(error);
  if (decoder) response.on('error', forwardError);
  try {
    for await (const chunk of decoder ? response.pipe(decoder) : response) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += b.length;
      if (bytes > max) throw new PublisherMetadataError(`${step}: decoded response exceeds ${max} bytes (${url.hostname})`);
      chunks.push(b);
    }
    logger.log(`${diagnostic}; decodedBytes=${bytes}; totalMs=${(result.elapsedMs ?? 0)+Date.now()-started}`);
    return Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    logger.warn(`${diagnostic}; read failed after ${bytes} bytes: ${error instanceof Error ? error.message : 'unknown error'}`);
    throw error;
  } finally { response.off('error', forwardError); decoder?.destroy(); response.destroy(); }
}
