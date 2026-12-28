import { useCallback,useEffect,useRef,useState } from 'react';
import { inShell, shellVersion } from './shell';

export const nativePodcastAvailable = inShell && Number(shellVersion??0)>=1.1;
type AudioState={ready:boolean;playing:boolean;ended:boolean;currentTime:number;duration:number;error:string|null};
const initial:AudioState={ready:false,playing:false,ended:false,currentTime:0,duration:0,error:null};
type Meta={title:string;artist:string;artwork?:string;duration:number};
type Reply={type:string;request?:string;id?:string;ok?:boolean;error?:string;stopped?:boolean}&Partial<AudioState>;
let sequence=0;
/** Native owns RSS transport. Transfer an existing IndexedDB Blob in bounded
 * acknowledged chunks; never resolve or forward a YouTube URL to native. */
export function useNativePodcastAudio(url:string|null,startAt:number,rate:number,meta:Meta){
  const [state,setState]=useState(initial);
  const activeUrl=useRef<string|null>(null);
  const id=useRef('');const ref=useRef({url,startAt,rate,meta});ref.current={url,startAt,rate,meta};
  const current=useRef(state);current.current=state;
  const started=useRef(false);const busy=useRef(false);const wanted=useRef(false);const position=useRef(startAt);const volume=useRef(1);
  const prepareTimer=useRef<number|undefined>(undefined);
  const pending=useRef(new Map<string,{resolve:()=>void;reject:(e:Error)=>void}>());
  const command=useCallback((action:string,args:Record<string,unknown>={},owner=id.current)=>new Promise<void>((resolve,reject)=>{
    const request='media-'+(++sequence);
    const timer=window.setTimeout(()=>{pending.current.delete(request);reject(new Error("Android playback did not respond."));},15000);
    pending.current.set(request,{resolve:()=>{clearTimeout(timer);resolve();},reject:(e)=>{clearTimeout(timer);reject(e);}});
    window.ReactNativeWebView?.postMessage(JSON.stringify({type:'podcast-command',action,id:owner,args,request}));
  }),[]);
  useEffect(()=>{
    if(!nativePodcastAvailable)return;
    const handler=(e:Event)=>{
      const d=(e as CustomEvent<Reply>).detail;
      if(d.type==='podcast-reply'&&d.request){
        const p=pending.current.get(d.request);pending.current.delete(d.request);
        if(d.ok)p?.resolve();else p?.reject(new Error(d.error??'Android playback failed.'));
      }
      if(d.type==='podcast-state'&&d.id===id.current){
        if(d.ready||d.error||d.stopped)window.clearTimeout(prepareTimer.current);
        setState(s=>({...s,ready:d.stopped||d.error?Boolean(ref.current.url):d.ready??s.ready,playing:d.playing??s.playing,ended:d.ended??s.ended,currentTime:d.stopped?s.currentTime:d.currentTime??s.currentTime,duration:d.stopped?s.duration:(d.duration||s.duration),error:d.error??(d.stopped||!d.ready?s.error:null)}));
        if(d.error || d.stopped){started.current=false;position.current=current.current.currentTime;}
      }
    };
    window.addEventListener('mypro-shell',handler);
    return()=>{window.removeEventListener('mypro-shell',handler);pending.current.forEach(p=>p.reject(new Error('Player closed.')));pending.current.clear();};
  },[]);
  useEffect(()=>{
    activeUrl.current=url;
    const owner='podcast-'+Date.now()+'-'+(++sequence);
    id.current=owner;started.current=false;busy.current=false;wanted.current=false;position.current=startAt;
    setState({...initial,ready:Boolean(url),currentTime:startAt,duration:meta.duration});
    return()=>{window.clearTimeout(prepareTimer.current);wanted.current=false;if(url&&nativePodcastAvailable)window.ReactNativeWebView?.postMessage(JSON.stringify({type:'podcast-command',action:'stop',id:owner,args:{},request:'cleanup'}));};
  },[url,command]);
  const play=useCallback(async()=>{
    if(!ref.current.url||busy.current)return;
    if(started.current){await command('play').catch(e=>setState(s=>({...s,error:e.message})));return;}
    const owner=id.current;busy.current=true;wanted.current=true;setState(s=>({...s,error:null,ready:false}));
    try{
      const value=ref.current;
      let source=value.url!;
      if(source.startsWith('blob:')){
        const blob=await fetch(source).then(r=>r.blob());
        if(blob.size>512*1024*1024)throw Error('Downloaded audio is too large for the Android playback cache.');
        for(let offset=0;offset<blob.size;offset+=192*1024){
          if(id.current!==owner||!wanted.current)return;
          const bytes=new Uint8Array(await blob.slice(offset,offset+192*1024).arrayBuffer());
          let binary='';for(let i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);
          await command('chunk',{data:btoa(binary),first:offset===0},owner);
        }
        source='download';
      }
      if(id.current!==owner||!wanted.current)return;
      prepareTimer.current=window.setTimeout(()=>{if(id.current===owner)setState(s=>({...s,ready:true,error:'Android audio preparation timed out.'}));},30000);
      await command('play-source',{source,title:value.meta.title,artist:value.meta.artist,artwork:value.meta.artwork??'',position:position.current,rate:value.rate,volume:volume.current},owner);
      if(id.current===owner)started.current=true;

    }catch(e){window.clearTimeout(prepareTimer.current);if(id.current===owner)setState(s=>({...s,ready:true,error:e instanceof Error?e.message:'Could not start Android playback.'}));}
    finally{if(id.current===owner)busy.current=false;}
  },[command]);
  const send=useCallback((action:string,value?:number)=>{if(started.current)void command(action,value===undefined?{}:{value}).catch(e=>setState(s=>({...s,error:e.message})));},[command]);
  const pause=useCallback(()=>{wanted.current=false;send('pause');},[send]);
  const toggle=useCallback(()=>{if(current.current.playing)pause();else void play();},[pause,play]);
  const seekTo=useCallback((value:number)=>{position.current=Math.max(0,value);if(started.current)send('seek',position.current);else setState(s=>({...s,currentTime:position.current}));},[send]);
  const skip=useCallback((delta:number)=>seekTo(current.current.currentTime+delta),[seekTo]);
  const setRate=useCallback((value:number)=>send('rate',value),[send]);
  const setVolume=useCallback((value:number,muted:boolean)=>{volume.current=muted?0:value/100;send('volume',volume.current);},[send]);
  return {...state,ready:activeUrl.current===url&&state.ready,error:activeUrl.current===url?state.error:null,play:()=>void play(),pause,toggle,seekTo,skip,setRate,setVolume};
}
