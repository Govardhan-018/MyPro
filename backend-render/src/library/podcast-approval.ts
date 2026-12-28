import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PodcastIdentity, PublisherSource } from './podcast-discovery';
import { MAX_AUDIO_BYTES, publicPublisherUrl } from './podcast-public-http';

// Server-signed metadata only, not an audio URL supplied by the client. Bound
// to the authenticated account and saved item; valid across Render restarts.
// Duration can change by a few seconds when YouTube reports its real length;
// it is used during initial matching, but is not a durable identity field.
export function podcastIdentityKey(identity: PodcastIdentity) {
  return createHash('sha256').update(JSON.stringify([identity.videoId,identity.title,identity.channel,identity.creator])).digest('base64url');
}
const TTL=7*24*60*60_000;
const MAX_APPROVAL_LENGTH=6000; // keep comfortably within HTTP header limits
const signature=(payload:string,secret:string)=>createHmac('sha256',secret).update('mypro:podcast-source:v1\n'+payload).digest('base64url');
export function issuePodcastApproval(secret:string,userId:string,itemId:string,identity:string,source:PublisherSource,now=Date.now()):string|undefined {
  // Select fields explicitly; never include an incoming proof in a new proof.
  const {feed,guid,title,audioUrl,bytes,duration}=source;
  const payload=Buffer.from(JSON.stringify({v:1,userId,itemId,identity,expires:now+TTL,source:{feed,guid,title,audioUrl,bytes,duration}})).toString('base64url');
  const approval=payload+'.'+signature(payload,secret);
  return approval.length<=MAX_APPROVAL_LENGTH?approval:undefined;
}
export function readPodcastApproval(secret:string,approval:unknown,userId:string,itemId:string,identity:string,now=Date.now()):PublisherSource|null {
  if(typeof approval!=='string'||approval.length>MAX_APPROVAL_LENGTH)return null;
  const parts=approval.split('.');if(parts.length!==2||!parts.every(p=>/^[A-Za-z0-9_-]+$/.test(p)))return null;
  const [payload,sig]=parts,expected=signature(payload,secret);
  if(sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))return null;
  try{
    const data=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
    if(data.v!==1||data.userId!==userId||data.itemId!==itemId||data.identity!==identity||!Number.isSafeInteger(data.expires)||data.expires<=now)return null;
    const s=data.source as PublisherSource;
    if(!s||typeof s.guid!=='string'||!s.guid||s.guid.length>1000||typeof s.title!=='string'||typeof s.feed!=='string'||typeof s.audioUrl!=='string'||!(s.bytes===null||Number.isSafeInteger(s.bytes)&&s.bytes>0&&s.bytes<=MAX_AUDIO_BYTES)||!Number.isFinite(s.duration)||s.duration<0)return null;
    publicPublisherUrl(s.feed);publicPublisherUrl(s.audioUrl);
    return s;
  }catch{return null;}
}
