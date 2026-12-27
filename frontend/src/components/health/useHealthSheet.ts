import { useEffect, useRef } from "react";
import { healthRequestId } from "./healthModel";

// A reload creates a new document: an older sentinel may lead to a full page
// navigation instead of popstate. Only reuse sentinels from this document.
const documentToken=healthRequestId();

/** A same-URL history entry lets the Android WebView's hardware Back reach
 * Health without changing the route or other sections' navigation. */
export function useHealthSheet(open: boolean, close: () => boolean) {
  const closeRef = useRef(close); closeRef.current = close;
  const openRef = useRef(open); openRef.current = open;
  const marker = useRef<string|null>(window.history.state?.myproHealthSheet===documentToken ? window.location.href : null);
  const pushMarker = () => {
    if (window.history.state?.myproHealthSheet!==documentToken) {
      if(window.history.state?.myproHealthSheet)window.history.replaceState({...window.history.state,myproHealthSheet:null},"");
      window.history.pushState({...window.history.state,myproHealthSheet:documentToken},"");
    }
    marker.current=window.location.href;
  };
  // Keep one sentinel through consecutive sheet opens and closes. Calling
  // history.back() during a React cleanup races the very next sheet open.
  // A Back with no sheet skips the same-URL sentinel, restoring normal navigation.
  useEffect(() => {
    const back = () => {
      if (!marker.current || window.history.state?.myproHealthSheet===documentToken) return;
      const sameUrl=window.location.href===marker.current;
      marker.current=null;
      if (!sameUrl) return;
      if (openRef.current) {
        if (closeRef.current()) pushMarker();
      } else {
        window.history.back();
      }
    };
    const key = (e: KeyboardEvent) => {
      if (openRef.current && e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeRef.current(); }
    };
    window.addEventListener("popstate",back);window.addEventListener("keydown",key);
    return()=>{window.removeEventListener("popstate",back);window.removeEventListener("keydown",key);};
  },[]);
  useEffect(() => {
    if (!open) return;
    pushMarker();
    const viewport = window.visualViewport;
    const fit = () => {
      document.documentElement.style.setProperty("--health-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
      document.documentElement.style.setProperty("--health-viewport-top", `${viewport?.offsetTop ?? 0}px`);
    };
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const scroll = document.querySelector<HTMLElement>(".view-scroll");
    const prevScroll = scroll?.style.overflow;
    if (scroll) scroll.style.overflow = "hidden";
    return () => {
      viewport?.removeEventListener("resize", fit); viewport?.removeEventListener("scroll", fit);
      document.documentElement.style.removeProperty("--health-viewport-height");
      document.documentElement.style.removeProperty("--health-viewport-top");
      document.body.style.overflow = prev;
      if (scroll) scroll.style.overflow = prevScroll ?? "";
    };
  }, [open]);
}

/** Requesting close is shared by buttons, scrim, Escape and hardware Back.
 * Medical drafts intentionally stay in memory, never in localStorage. */
export const requestHealthClose = () => window.dispatchEvent(new Event("health:close", {cancelable:true}));
export function useHealthDraftGuard(dirty:boolean, busy:boolean) {
  useEffect(() => {
    const guard = (e:Event) => {
      if (busy || (dirty && !window.confirm("Discard unsaved health changes?"))) e.preventDefault();
    };
    const unload = (e:BeforeUnloadEvent) => {
      if (dirty || busy) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("health:close",guard);
    window.addEventListener("beforeunload",unload);
    return () => { window.removeEventListener("health:close",guard); window.removeEventListener("beforeunload",unload); };
  },[dirty,busy]);
}
