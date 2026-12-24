import { motionTiming } from "./motion";

export const reducedMotion = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
export const MOTION = { press: 150, small: 200, panel: 280, reward: 700, ease: "cubic-bezier(0.22, 1, 0.36, 1)" } as const;

const changes = new WeakMap<Element, Animation>();
export function animateChange(el: HTMLElement | SVGElement, frames: Keyframe[], duration: number = MOTION.small) {
  if (reducedMotion() || typeof el.animate !== "function") return;
  changes.get(el)?.cancel();
  const animation = el.animate(frames,{duration,easing:MOTION.ease});
  changes.set(el,animation);
  return animation;
}

const LISTS = ".habit-bars,.habit-strip,.knowledge-list,.podcast-notes-list,.learning-list,.hl-cards,.agenda-list,.notif-history-list";
const DETAILS = ".hw-sheet:not(.hl-timeline-sheet),.hsheet,.event-modal,.mypro-podcast-modal:not(.collapsed),.book-options-modal,.article-reader-modal,.habit-detail,.revision-reading-card";
const CARDS = ".habit-orb,.habit-bar,.knowledge-group-card,.book-row,.learning-card,.library-card,.knowledge-card";

/** Only direct list children are measured, and only on DOM additions/removals.
 * Moving real nodes retains focus, selection and event handlers. */
export function installExperienceMotion() {
  if (typeof MutationObserver === "undefined") return () => {};
  let frame = 0;
  const dirty = new Set<HTMLElement>();
  let source: { rect: DOMRect; at: number } | null = null;
  const snapshots = new Map<HTMLElement, Map<HTMLElement, DOMRect>>();
  const active = new WeakMap<HTMLElement, Animation>();
  const seen = new WeakSet<Element>();
  const measure = () => {
    frame = 0;
    const lists = Array.from(document.querySelectorAll<HTMLElement>(LISTS));
    for (const root of snapshots.keys()) if (!root.isConnected) snapshots.delete(root);
    for (const root of lists) {
      const before = snapshots.get(root);
      if(before && !dirty.has(root))continue;
      const after = new Map<HTMLElement, DOMRect>();
      Array.from(root.children).slice(0, 80).forEach((node, i) => {
        if (!(node instanceof HTMLElement)) return;
        const old = before?.get(node);
        const parentTop=root.getBoundingClientRect().top;
        const rect = node.getBoundingClientRect();
        after.set(node, new DOMRect(rect.left,rect.top-parentTop,rect.width,rect.height));
        if (reducedMotion() || rect.bottom < 0 || rect.top > innerHeight) return;
        const delta = old ? old.top - (rect.top-parentTop) : 0;
        const timing = motionTiming(node, "small");
        if (Math.abs(delta) > 1 && !active.get(node)?.playState.includes("running")) {
          active.get(node)?.cancel();
          active.set(node, node.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }], timing));
        } else if (!old && i < 8) {
          active.set(node, node.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }], { ...timing, delay: Math.min(i * 20, 100), fill: "backwards" }));
        }
      });
      snapshots.set(root, after);
    }
    dirty.clear();
    for (const el of document.querySelectorAll<HTMLElement>(DETAILS)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (source && performance.now() - source.at < 500 && !reducedMotion()) {
        const target = el.getBoundingClientRect();
        const { rect } = source;
        if (target.width && target.height && rect.width && rect.height) {
          animateChange(el, [{ opacity: .55, transformOrigin: "top left", transform: `translate(${rect.left-target.left}px,${rect.top-target.top}px) scale(${Math.max(.25,rect.width/target.width)},${Math.max(.2,rect.height/target.height)})` }, { opacity: 1, transformOrigin: "top left", transform: "none" }], MOTION.panel);
        }
        source = null;
      }
    }
  };
  const click = (e: MouseEvent) => {
    const item = (e.target as Element | null)?.closest(CARDS);
    if (item) source = { rect: item.getBoundingClientRect(), at: performance.now() };
    else source = null;
  };
  const observer = new MutationObserver(records => {
    const external = records.filter(record => !(record.target instanceof Element && record.target.closest("[data-motion-owned]")));
    for(const record of external){
      const el=record.target instanceof HTMLElement?record.target:null;
      if(el?.matches(LISTS))dirty.add(el);
    }
    if (external.some(r => r.addedNodes.length || r.removedNodes.length) && !frame) frame = requestAnimationFrame(measure);
  });
  document.addEventListener("click", click, true);
  observer.observe(document.body, { childList: true, subtree: true });
  measure();
  return () => { observer.disconnect(); document.removeEventListener("click", click, true); cancelAnimationFrame(frame); };
}
