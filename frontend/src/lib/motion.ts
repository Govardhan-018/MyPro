/** Shared with styles/tokens.css; CSS owns the values in a real browser. */
export function motionTiming(element: HTMLElement, kind: "press" | "small" | "panel" = "panel") {
  const style = getComputedStyle(element);
  const duration = parseFloat(style.getPropertyValue(`--motion-${kind}`));
  return {
    duration: Number.isFinite(duration) ? duration : { press: 150, small: 200, panel: 280 }[kind],
    easing: style.getPropertyValue("--motion-ease").trim() || "cubic-bezier(0.22, 1, 0.36, 1)",
  };
}
