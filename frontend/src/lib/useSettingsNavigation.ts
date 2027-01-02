import { useLayoutEffect, useRef, useState } from 'react';
export type SettingsPage='ai'|'storage'|'profile'|'notifications'|'mail'|'privacy';
const pages:SettingsPage[]=['ai','storage','profile','notifications','mail','privacy'];
const notifyShell=(active:boolean)=>{try{window.ReactNativeWebView?.postMessage(JSON.stringify({type:'settings-back-state',active}));}catch{}};
const fromLocation=()=>{
  const hash=window.location.hash;
  if(!hash.startsWith('#settings?'))return null;
  const value=new URLSearchParams(hash.split('?')[1]).get('panel') as SettingsPage;
  return pages.includes(value)?value:null;
};
/** Subpage state commits immediately; animations are never navigation locks.
 * A same-view history entry handles browser/Android back and forward. */
export function useSettingsNavigation(initial:()=>SettingsPage|null){
  const [page,setPage]=useState<SettingsPage|null>(()=>fromLocation()??initial());
  const current=useRef(page),closing=useRef(false),scroll=useRef(Number(window.history.state?.scroll)||0);
  const restore=useRef<number|null>(null);
  const getScroll=()=>document.querySelector<HTMLElement>('.view-scroll');
  const set=(next:SettingsPage|null)=>{current.current=next;notifyShell(!!next);setPage(next);};
  const open=(next:SettingsPage)=>{
    if(closing.current||current.current===next)return;
    if(!current.current){scroll.current=getScroll()?.scrollTop??0;window.history.pushState({myproSettings:true,scroll:scroll.current},'', '#settings?panel='+next);}
    else if(next==='ai'||next==='storage'){
      // A full subpage over an expanded settings panel has its own Back entry.
      window.history.replaceState({...window.history.state,restoreScroll:getScroll()?.scrollTop??0},'');
      window.history.pushState({myproSettings:true,scroll:scroll.current},'','#settings?panel='+next);
    }else window.history.replaceState({myproSettings:true,scroll:scroll.current},'', '#settings?panel='+next);
    set(next);
  };
  const close=()=>{
    if(closing.current||!current.current)return;
    if(window.history.state?.myproSettings){closing.current=true;window.history.back();}
    else {window.history.replaceState(null,'','#settings');set(null);}
  };
  useLayoutEffect(()=>{
    // A notification/deep-link opening should also have a parent entry.
    if(current.current&&!fromLocation()){
      scroll.current=getScroll()?.scrollTop??0;
      window.history.pushState({myproSettings:true,scroll:scroll.current},'','#settings?panel='+current.current);
    }
    const pop=()=>{closing.current=false;if(!window.location.hash.startsWith('#settings'))return;const next=fromLocation();if(next&&typeof window.history.state?.scroll==='number')scroll.current=window.history.state.scroll;restore.current=typeof window.history.state?.restoreScroll==='number'?window.history.state.restoreScroll:next?null:scroll.current;set(next);};
    const back=(event:Event)=>{if((event as CustomEvent).detail?.type==='settings-back')close();};
    notifyShell(!!current.current);
    window.addEventListener('popstate',pop);window.addEventListener('mypro-shell',back);
    return()=>{window.removeEventListener('popstate',pop);window.removeEventListener('mypro-shell',back);notifyShell(false);};
  },[]);
  useLayoutEffect(()=>{
    const el=getScroll();if(!el)return;
    if(restore.current!==null){el.scrollTop=restore.current;restore.current=null;}
    else if(page==='ai'||page==='storage')el.scrollTop=0;
    else if(!page)el.scrollTop=scroll.current;
  },[page]);
  return {page,open,close};
}
