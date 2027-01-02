import { offlineOwner, offlineGeneration } from './offlineStore';
import { inShell, shellVersion } from './shell';
import { localAiRequest, type LocalAiStatus, type LocalAiResult, type ReaderAction } from './localAi';
import { connectionStatus, isNetworkError } from './networkStatus';

export type AiMode = 'auto' | 'device' | 'cloud';
export type AiSource = 'On-device' | 'Cloud';
const modeKey = () => 'mypro.ai-mode.' + (offlineOwner() ?? 'guest');
export function getAiMode(): AiMode {
  try { const v=localStorage.getItem(modeKey()); if(v==='device'||v==='cloud')return v; } catch {}
  return 'auto';
}
export function setAiMode(mode: AiMode) { try { localStorage.setItem(modeKey(),mode); } catch {} }
export function chooseAiSource(mode:AiMode, online:boolean, ready:boolean):AiSource {
  if(mode==='device') { if(!ready)throw new Error('Download and select a model in Settings → On-device AI.'); return 'On-device'; }
  if(mode==='cloud') { if(!online)throw new Error('Cloud AI needs an internet connection. Switch to On-device or Auto.'); return 'Cloud'; }
  if(ready&&!online)return 'On-device';
  if(online)return 'Cloud';
  throw new Error('You’re offline. Download and select an on-device model when connected.');
}

/** Explicit device mode has no path to the cloud. Auto may fall back from a
 * failed network request, but never uploads after local inference fails. */
export function routedAi(options:{
  mode:AiMode; task:'reader'|'habit'; input:string; inputForLimit?:(limit:number)=>string; readerAction?:ReaderAction;
  cloud:()=>Promise<string>; onSource:(source:AiSource)=>void;
  onChunk?:(text:string)=>void; onPhase?:(phase:string)=>void;
}){
  let stopped=false, cancelNative:(()=>void)|undefined, limit=2400;
  const owner=offlineOwner(), generation=offlineGeneration();
  const guard=()=>{if(stopped||offlineOwner()!==owner||offlineGeneration()!==generation)throw new Error('Request stopped.');};
  const localStatus=async()=>{
    if(!inShell)return false;
    try{
      const req=localAiRequest<LocalAiStatus>('status');cancelNative=req.cancel;
      const status=await req.promise;guard();
      const model=status.models.find(m=>m.id===status.selected&&m.installed&&m.supported);
      limit=model?.maxInputChars??2400;
      return !!model;
    }catch{guard();return false;}
  };
  const device=async()=>{
    guard();if(options.task==='reader'&&options.readerAction&&options.readerAction!=='explain'&&Number(shellVersion)<1.7)throw new Error('Update the Android app for this local AI action.');options.onSource('On-device');options.onPhase?.('Loading model…');
    const input=options.inputForLimit?.(limit)??options.input;
    if(input.length>(options.task==='habit'?600:limit))throw new Error('Select a shorter passage for this model, or choose a larger model in Settings.');
    const req=localAiRequest<LocalAiResult>('infer',{task:options.task,input,readerAction:options.readerAction},(kind,data)=>{
      if(stopped||offlineOwner()!==owner||offlineGeneration()!==generation)return;
      if(kind==='chunk')options.onChunk?.((data as {text:string}).text);
      if(kind==='phase')options.onPhase?.('Thinking…');
    });
    cancelNative=req.cancel;
    const result=await req.promise;guard();return result.text;
  };
  const promise=(async()=>{
    const online=navigator.onLine!==false&&connectionStatus.get()!=='offline';
    const ready=options.mode==='device'||(options.mode==='auto'&&!online)?await localStatus():false;
    guard();
    const source=chooseAiSource(options.mode,online,ready);
    if(source==='On-device')return {text:await device(),source} as const;
    options.onSource('Cloud');options.onPhase?.('Thinking…');
    try { const text=await options.cloud();guard();return {text,source} as const; }
    catch(error){
      guard();
      // Agent unavailable, DNS or transport error: use local when ready.
      if(options.mode==='auto'&&(isNetworkError(error)||(error instanceof Error&&/agent.*offline|assistant.*offline|unreachable|unavailable/i.test(error.message)))&&await localStatus()){
        return {text:await device(),source:'On-device' as const};
      }
      throw error;
    }
  })();
  return {promise,cancel:()=>{stopped=true;cancelNative?.();}};
}
