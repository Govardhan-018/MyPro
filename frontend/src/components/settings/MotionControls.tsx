import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { shellHaptic } from '../../lib/shell';
import { bytesLabel } from './storageAccounting';
import { AnimatedNumber } from '../ui/AnimatedNumber';

export function tapFeedback(event: MouseEvent<HTMLElement>) {
  const target=(event.target as HTMLElement).closest('button,a[href],summary,input[type="checkbox"],[role="switch"]');
  if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  if(target&&!target.matches(':disabled,[aria-disabled="true"]'))shellHaptic('light');
}
export function Segment<T extends string>({label,value,options,onChange}:{label:string;value:T;options:{value:T;label:string}[];onChange:(value:T)=>void}){
  const index=Math.max(0,options.findIndex(o=>o.value===value));
  return <div className="mypro-segment" role="group" aria-label={label} style={{'--segments':options.length,'--segment-index':index} as CSSProperties}>
    <i aria-hidden="true"/>{options.map(o=><button key={o.value} type="button" aria-pressed={value===o.value} onClick={()=>onChange(o.value)}>{o.label}</button>)}
  </div>;
}
/** Themed disclosure with real buttons, keyboard-accessible without native select. */
export function ChoiceList({label,value,options,onChange,disabled=false,searchable=false}:{label:string;value:string;options:{value:string;label:string;disabled?:boolean}[];onChange:(value:string)=>void;disabled?:boolean;searchable?:boolean}){
  const [open,setOpen]=useState(false),[query,setQuery]=useState('');
  const root=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(!open)return;const close=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[open]);
  return <div ref={root} className="mypro-choice" onKeyDown={e=>{if(e.key==='Escape'&&open){e.stopPropagation();setOpen(false);trigger.current?.focus();}}}>
    <button ref={trigger} className="choice-trigger" type="button" aria-label={label} aria-expanded={open} disabled={disabled} onClick={()=>{setOpen(v=>!v);setQuery('');}}><span>{options.find(o=>o.value===value)?.label??'Choose a model'}</span><ChevronDown size={16}/></button>
    {open&&<div className="choice-options" role="group" aria-label={label+' choices'}>{searchable&&<input autoFocus aria-label={'Search '+label.toLowerCase()} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search…"/>}{options.filter(o=>o.label.toLowerCase().includes(query.toLowerCase())).map(o=><button key={o.value} type="button" disabled={o.disabled} aria-pressed={o.value===value} onClick={()=>{onChange(o.value);setOpen(false);trigger.current?.focus();}}><span>{o.label}</span>{o.value===value&&<Check size={16}/>}</button>)}{!options.some(o=>o.label.toLowerCase().includes(query.toLowerCase()))&&<p>No matching options.</p>}</div>}
  </div>;
}
export { bytesLabel } from './storageAccounting';
export function CountBytes({value}:{value:number}){
  return <AnimatedNumber value={value} format={bytesLabel}/>;
}
