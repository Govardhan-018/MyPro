import { useRef, useState } from 'react';
import { seekAxis, seekPosition, formatPlaybackTime, type SeekAxis } from './seekGesture';

/** Scroll and taps never seek. Horizontal movement previews; release commits. */
export function DeliberateSeekBar({current, duration, disabled, onSeek}: {
  current:number; duration:number; disabled?:boolean; onSeek:(value:number)=>void;
}) {
  const gesture=useRef<{id:number;x:number;y:number;axis:SeekAxis}|null>(null);
  const [preview,setPreview]=useState<number|null>(null);
  const value=preview??current;
  const reset=()=>{gesture.current=null;setPreview(null);};
  const fraction=duration>0 ? Math.max(0,Math.min(1,value/duration)) : 0;
  const at=(x:number,el:HTMLElement)=>{const r=el.getBoundingClientRect();return seekPosition(x,r.left,r.width,duration);};
  return (
    <div className="deliberate-seek" data-no-tab-swipe role="slider" aria-label="Seek"
      aria-valuemin={0} aria-valuemax={duration||0} aria-valuenow={Math.round(value)}
      aria-valuetext={formatPlaybackTime(value)} aria-disabled={Boolean(disabled||!duration)}
      tabIndex={disabled||!duration?-1:0}
      onPointerDown={e=>{
        if(disabled||!duration||e.button!==0||e.isPrimary===false||gesture.current)return;
        gesture.current={id:e.pointerId,x:e.clientX,y:e.clientY,axis:'pending'};
        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.stopPropagation();
      }}
      onPointerMove={e=>{
        const g=gesture.current;if(!g||g.id!==e.pointerId)return;
        g.axis=seekAxis(g.axis,e.clientX-g.x,e.clientY-g.y);
        if(g.axis==='horizontal'){setPreview(at(e.clientX,e.currentTarget));e.stopPropagation();}
      }}
      onPointerUp={e=>{
        const g=gesture.current;if(!g||g.id!==e.pointerId)return;
        const target=g.axis==='horizontal'?at(e.clientX,e.currentTarget):null;
        reset();if(target!==null&&!disabled)onSeek(target);
        e.stopPropagation();
      }}
      onPointerCancel={reset} onLostPointerCapture={reset}
      onKeyDown={e=>{
        if(disabled||!duration)return;
        const target=e.key==='ArrowLeft'||e.key==='ArrowDown'?current-5:e.key==='ArrowRight'||e.key==='ArrowUp'?current+5:e.key==='Home'?0:e.key==='End'?duration:null;
        if(target!==null){e.preventDefault();onSeek(Math.max(0,Math.min(duration,target)));}
      }}>
      <div className="deliberate-track">
        <div className="deliberate-fill" style={{transform:`scaleX(${fraction})`}}/>
        <span className="deliberate-thumb" style={{left:`${fraction*100}%`}}/>
      </div>
      {preview!==null&&<span className="seek-preview" style={{left:`${Math.min(88,Math.max(12,fraction*100))}%`}}>{formatPlaybackTime(preview)}</span>}
    </div>
  );
}
