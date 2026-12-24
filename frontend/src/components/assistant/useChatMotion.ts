import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { motionTiming } from "../../lib/motion";
import { prefersReducedMotion } from "../ui";

/** Track the reader's intent, not intermediate positions of our own scroll.
 * One cancellable animation owns scrollTop; resize only retargets it. */
export function usePinnedChatScroll(content: unknown, thinking: boolean, hasMessages: boolean) {
  const conversationRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const frame = useRef(0);
  const target = useRef(-1);
  const previous = useRef<HTMLDivElement | null>(null);
  const cancel = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    target.current = -1;
  }, []);
  const scrollToBottom = useCallback(
    (smooth = true) => {
      const el = conversationRef.current;
      if (!el || !el.clientHeight) return;
      const end = Math.max(0, el.scrollHeight - el.clientHeight);
      atBottom.current = true;
      setShowJump(false);
      if (frame.current && target.current === end && smooth) return;
      cancel();
      if (!smooth || prefersReducedMotion() || Math.abs(end - el.scrollTop) < 2) {
        el.scrollTop = end;
        return;
      }
      target.current = end;
      const start = el.scrollTop;
      const duration = motionTiming(el).duration;
      const started = performance.now();
      const step = (time: number) => {
        if (conversationRef.current !== el || !atBottom.current || !el.clientHeight) {
          cancel();
          return;
        }
        const t = Math.min(1, Math.max(0, (time - started) / duration));
        el.scrollTop = start + (end - start) * (1 - (1 - t) ** 3);
        if (t < 1) frame.current = requestAnimationFrame(step);
        else {
          frame.current = 0;
          target.current = -1;
        }
      };
      frame.current = requestAnimationFrame(step);
    },
    [cancel],
  );

  const onConversationScroll = useCallback(() => {
    const el = conversationRef.current;
    if (!el || frame.current || !el.clientHeight) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottom.current = near;
    setShowJump(!near);
  }, []);
  const interrupt = useCallback(() => {
    if (!frame.current) return;
    cancel();
    onConversationScroll();
  }, [cancel, onConversationScroll]);

  useLayoutEffect(() => {
    const el = conversationRef.current;
    if (!el) {
      previous.current = null;
      cancel();
      return;
    }
    const first = previous.current !== el;
    if (el.clientHeight) previous.current = el;
    if (atBottom.current) scrollToBottom(!first);
    else setShowJump(true);
  }, [content, thinking, cancel, scrollToBottom]);

  useEffect(() => {
    const el = conversationRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current && el.clientHeight) {
        const first = previous.current !== el;
        previous.current = el;
        scrollToBottom(!first);
      }
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [hasMessages, scrollToBottom]);
  useEffect(() => cancel, [cancel]);

  const resetScroll = useCallback(() => {
    cancel();
    atBottom.current = true;
    setShowJump(false);
  }, [cancel]);
  return {
    conversationRef,
    resetScroll,
    showJump,
    scrollToBottom,
    onConversationScroll,
    interrupt,
  };
}

/** Measure once per draft change; keep the width observer alive. Resize from
 * keyboard/viewport changes commits immediately rather than moving the field
 * while the keyboard itself is moving. */
export function useComposerMotion(value: string) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const surfaceRef = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | null>(null);
  const headerAnimation = useRef<Animation | null>(null);
  const resize = useCallback((animate: boolean) => {
    const el = composerRef.current;
    const field = el?.parentElement;
    if (!el || !field || !el.isConnected) return;
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 23.2;
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const header = field.parentElement?.querySelector<HTMLElement>(".chat-composer-header");
    const oldHeaderTop = header?.getBoundingClientRect().top;
    const oldHeight = el.style.height;
    const surface = surfaceRef.current;
    const oldSurface = surface?.getBoundingClientRect().height ?? 0;
    el.style.height = "auto";
    const height = `${Math.min(el.scrollHeight, line * 5 + padding)}px`;
    el.style.height = height;
    if (!animate || height !== oldHeight) {
      animation.current?.cancel();
      animation.current = null;
      headerAnimation.current?.cancel();
      headerAnimation.current = null;
    }
    const newSurface = surface?.getBoundingClientRect().height ?? 0;
    if (
      animate &&
      oldHeight &&
      height !== oldHeight &&
      oldSurface &&
      newSurface &&
      surface &&
      typeof surface.animate === "function" &&
      !prefersReducedMotion()
    ) {
      animation.current = surface.animate(
        [{ transform: `scaleY(${oldSurface / newSurface})` }, { transform: "scaleY(1)" }],
        { ...motionTiming(surface, "small") },
      );
      if (header && oldHeaderTop !== undefined && typeof header.animate === "function") {
        const delta = oldHeaderTop - header.getBoundingClientRect().top;
        if (Math.abs(delta) >= 1)
          headerAnimation.current = header.animate(
            [{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
            motionTiming(header, "small"),
          );
      }
    }
  }, []);
  useLayoutEffect(() => resize(true), [value, resize]);
  useLayoutEffect(() => {
    const field = composerRef.current?.parentElement;
    let width = field?.clientWidth ?? 0;
    const onResize = () => {
      resize(false);
    };
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    const observer =
      field && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (field.clientWidth !== width) {
              width = field.clientWidth;
              if (width) resize(false);
            }
          })
        : null;
    if (field) observer?.observe(field);
    return () => {
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
      observer?.disconnect();
      animation.current?.cancel();
      headerAnimation.current?.cancel();
    };
  }, [resize]);
  return { composerRef, surfaceRef };
}
