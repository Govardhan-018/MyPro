import { useEffect, useRef, useState } from "react";
import { MOTION, reducedMotion } from "../../lib/experienceMotion";

/** Exposes the final value to assistive technology; visual interpolation only. */
export function AnimatedNumber({ value, format=String }: { value: number; format?:(value:number)=>string }) {
  const [shown,setShown] = useState(value);
  const previous=useRef(0);
  useEffect(()=>{
    if(reducedMotion() || !Number.isFinite(value)){previous.current=value;setShown(value);return;}
    const from=previous.current, start=performance.now();
    let frame=0;
    const tick=(now:number)=>{
      const t=Math.min(1,(now-start)/MOTION.panel);
      const current=Math.round(from+(value-from)*(1-Math.pow(1-t,3)));
      previous.current=current;setShown(current);
      if(t<1)frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return()=>cancelAnimationFrame(frame);
  },[value]);
  return <span aria-label={format(value)}><span aria-hidden="true">{format(shown)}</span></span>;
}
