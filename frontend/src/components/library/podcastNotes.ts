import type { NoteItem, PodcastTimestampSource } from '../../types/library';
import type { OutboxOp } from '../../lib/outbox';
export type EpisodeDraft = { text:string; at:number|null; source?:PodcastTimestampSource; sourceId?:string; editId?:string|null; editText?:string };
export const EMPTY_DRAFT: EpisodeDraft = {text:'',at:null};
export function updateEpisodeDraft(draft:EpisodeDraft,text:string,position:number,source?:PodcastTimestampSource,sourceId?:string):EpisodeDraft {
  return {...draft,text,at:text.length ? draft.at??Math.round(Math.max(0,position)) : null,source:text.length?(draft.source??source):undefined,sourceId:text.length?(draft.sourceId??sourceId):undefined};
}
export function episodeNotesKey(id:string) {
  let user='guest';
  try {user=JSON.parse(localStorage.getItem('mypro.session')??'null')?.user?.id??user;}catch{}
  return `mypro.podcast.${user}.${encodeURIComponent(id)}`;
}
export function readEpisodeValue<T>(key:string,fallback:T):T {
  try {const value=localStorage.getItem(key);return value?JSON.parse(value) as T:fallback;}catch{return fallback;}
}
export function writeEpisodeValue(key:string,value:unknown):boolean {
  try {localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}
}
/** Replay local operations over a fresh server snapshot without losing an offline note. */
export function overlayEpisodeNotes(server:NoteItem[],ops:OutboxOp[]):NoteItem[] {
  let notes=[...server];
  for(const op of ops){
    if(op.blocked) continue;
    if(op.kind==='knowledge.edit') notes=notes.map(n=>n.id===op.annotationId?{...n,text:op.body}:n);
    if(op.kind==='knowledge.delete') notes=notes.filter(n=>n.id!==op.annotationId);
    if(op.kind==='annotation.create'&&op.body.kind==='note'){
      const item:NoteItem={id:op.body.id,page:Number(op.body.page??0),text:String(op.body.body??''),createdAt:op.at,playbackSource:op.body.playback_source==='rss'?'rss':op.body.playback_source==='youtube'?'youtube':undefined,playbackSourceId:typeof op.body.playback_source_id==='string'?op.body.playback_source_id:undefined};
      if(!notes.some(n=>n.id===item.id))notes=[item,...notes];
    }else if(op.kind==='annotation.update')notes=notes.map(n=>n.id===op.annotationId?{...n,text:op.body.body}:n);
    else if(op.kind==='annotation.delete')notes=notes.filter(n=>n.id!==op.annotationId);
  }
  return notes;
}
