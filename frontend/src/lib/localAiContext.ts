/** Keep instructions out of input: all labels and values are evidence for the native system prompt. */
export const LOCAL_AI_INPUT_LIMIT=2400;
export interface SourceContext { title:string; creator?:string; type:'book'|'podcast' }
export function sourceContextLabel(source:SourceContext){
  // Metadata is a locator, not the reading evidence. Bound it separately.
  const clean=(value:string,max:number)=>value.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,max);
  return 'Source: '+JSON.stringify({type:source.type,title:clean(source.title,120),creator:source.creator?clean(source.creator,80):null});
}
export function revisionContext(source:SourceContext,material:string,kind:'source'|'draft'){
  const input=sourceContextLabel(source)+'\n'+(kind==='source'?'Reading evidence (labelled by page/time and origin):':'Previously generated section drafts:')+'\n'+material;
  if(input.length>LOCAL_AI_INPUT_LIMIT)throw new Error('Reading context exceeds the local model limit.');
  return input;
}
export function readerLocalContext(source:SourceContext,page:number,chapter:string|null|undefined,passage:string,paragraph:string|undefined){
  // Preserve the selected passage exactly; throw through the caller's normal
  // length validation rather than silently dropping a portion of the selection.
  const core=sourceContextLabel(source)+'\nPage: '+page+'\nSelected passage:\n'+passage;
  if(core.length>LOCAL_AI_INPUT_LIMIT)return core;
  const heading=chapter?'\nChapter: '+chapter.slice(0,100):'';
  let result=core+(core.length+heading.length<=LOCAL_AI_INPUT_LIMIT?heading:'');
  if(paragraph&&paragraph!==passage){
    const label='\nNearby paragraph excerpt (context only):\n';
    const room=LOCAL_AI_INPUT_LIMIT-result.length-label.length;
    if(room>60){
      const index=paragraph.indexOf(passage);
      const start=index<0?0:Math.max(0,index-Math.floor(Math.max(0,room-passage.length)/2));
      result+=label+paragraph.slice(start,start+room);
    }
  }
  return result;
}
