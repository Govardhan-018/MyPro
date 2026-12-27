import { useCallback,useEffect,useRef,useState } from 'react';
/** Native HTMLAudioElement for downloaded audio; never use a YouTube URL here. */
export function useLocalAudio(url:string|null,startAt:number,rate:number){
  const ref=useRef<HTMLAudioElement|null>(null),start=useRef(startAt);start.current=startAt;
  const [ready,setReady]=useState(false),[playing,setPlaying]=useState(false),[ended,setEnded]=useState(false),[currentTime,setCurrentTime]=useState(0),[duration,setDuration]=useState(0),[error,setError]=useState<string|null>(null);
  useEffect(()=>{
    setReady(false);setPlaying(false);setEnded(false);setCurrentTime(0);setDuration(0);setError(null);
    if(!url)return;
    const a=new Audio();ref.current=a;a.preload='metadata';a.setAttribute('playsinline','');a.style.display='none';document.body.appendChild(a);a.playbackRate=rate;
    const loaded=()=>{if(Number.isFinite(a.duration)){setDuration(a.duration);a.currentTime=Math.min(start.current,a.duration);setReady(true);setCurrentTime(a.currentTime);}};
    const time=()=>setCurrentTime(a.currentTime);
    const onPlay=()=>{setPlaying(true);setEnded(false);};
    const onPause=()=>setPlaying(false);
    const onEnd=()=>{setEnded(true);setPlaying(false);time();};
    const failed=()=>setError('RSS audio could not be played.');
    a.addEventListener('loadedmetadata',loaded);a.addEventListener('timeupdate',time);a.addEventListener('seeked',time);
    a.addEventListener('play',onPlay);a.addEventListener('pause',onPause);a.addEventListener('ended',onEnd);a.addEventListener('error',failed);
    a.src=url;
    return()=>{a.removeEventListener('loadedmetadata',loaded);a.removeEventListener('timeupdate',time);a.removeEventListener('seeked',time);a.removeEventListener('play',onPlay);a.removeEventListener('pause',onPause);a.removeEventListener('ended',onEnd);a.removeEventListener('error',failed);a.pause();a.removeAttribute('src');a.load();a.remove();ref.current=null;};
  },[url]);
  const play=useCallback(()=>{void ref.current?.play().catch(()=>setError('Tap play again to start audio.'));},[]);
  const pause=useCallback(()=>ref.current?.pause(),[]);
  const toggle=useCallback(()=>{if(ref.current?.paused)play();else pause();},[pause,play]);
  const seekTo=useCallback((seconds:number)=>{const a=ref.current;if(!a||!Number.isFinite(a.duration))return;a.currentTime=Math.max(0,Math.min(seconds,a.duration));setCurrentTime(a.currentTime);setEnded(false);},[]);
  const skip=useCallback((delta:number)=>{if(ref.current)seekTo(ref.current.currentTime+delta);},[seekTo]);
  const setRate=useCallback((r:number)=>{if(ref.current)ref.current.playbackRate=r;},[]);
  const setVolume=useCallback((volume:number,muted:boolean)=>{if(ref.current){ref.current.volume=Math.max(0,Math.min(1,volume/100));ref.current.muted=muted;}},[]);
  return {ready,playing,ended,currentTime,duration,error,play,pause,toggle,seekTo,skip,setRate,setVolume};
}
