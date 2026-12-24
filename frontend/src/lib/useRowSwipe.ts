import { useRef, type PointerEvent, type MouseEvent } from "react";
import { animateChange, reducedMotion } from "./experienceMotion";

export function decideRowSwipe(dx:number,dy:number):"x"|"y"|null {
  if(Math.max(Math.abs(dx),Math.abs(dy))<8)return null;
  return Math.abs(dx)>Math.abs(dy)*1.5?"x":"y";
}

/** An intentional swipe opens a non-destructive action. Explicit edit/delete
 * buttons remain available to keyboard, AT and touch; scroll stays native. */
export function useRowSwipe(action: (element:HTMLElement, direction:1|-1)=>void) {
  const gesture=useRef<{el:HTMLElement;id:number;x:number;y:number;axis:"x"|"y"|null;dx:number}|null>(null);
  const swallowed=useRef(false);
  const finish=(cancel:boolean)=>{
    const g=gesture.current;if(!g)return;
    gesture.current=null;
    g.el.style.removeProperty("transform");
    if(g.axis==="x"){
      animateChange(g.el,[{transform:`translateX(${Math.max(-60,Math.min(60,g.dx))}px)`},{transform:"none"}]);
      if(!cancel&&Math.abs(g.dx)>=65)action(g.el,g.dx>0?1:-1);
      swallowed.current=true;
    }
  };
  return {
    onPointerDown:(e:PointerEvent<HTMLElement>)=>{
      swallowed.current=false;
      if(e.button!==0||(e.target as Element).closest("button,input,textarea,a,[contenteditable=true]"))return;
      gesture.current={el:e.currentTarget,id:e.pointerId,x:e.clientX,y:e.clientY,axis:null,dx:0};
    },
    onPointerMove:(e:PointerEvent<HTMLElement>)=>{
      const g=gesture.current;if(!g||g.id!==e.pointerId)return;
      const dx=e.clientX-g.x,dy=e.clientY-g.y;
      g.axis??=decideRowSwipe(dx,dy);
      if(g.axis==="x"){
        g.dx=dx;e.currentTarget.setPointerCapture?.(e.pointerId);
        if(!reducedMotion())g.el.style.transform=`translateX(${Math.max(-60,Math.min(60,dx))}px)`;
      }
    },
    onPointerUp:()=>finish(false),onPointerCancel:()=>finish(true),onLostPointerCapture:()=>finish(true),
    onClickCapture:(e:MouseEvent<HTMLElement>)=>{if(swallowed.current){swallowed.current=false;e.preventDefault();e.stopPropagation();}},
    "data-no-tab-swipe": true as const,
  };
}
