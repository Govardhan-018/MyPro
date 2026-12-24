import { describe, expect, it, vi } from "vitest";
import { decideRowSwipe } from "./useRowSwipe";
import { animateChange, MOTION } from "./experienceMotion";

describe("shared experience motion",()=>{
  it("uses short, bounded transition durations",()=>{
    expect([MOTION.press,MOTION.small,MOTION.panel].every(n=>n>=150&&n<=350)).toBe(true);
    expect(MOTION.reward).toBeLessThanOrEqual(800);
  });
  it("does not claim taps or vertical/diagonal scrolls",()=>{
    expect(decideRowSwipe(4,3)).toBeNull();
    expect(decideRowSwipe(8,22)).toBe("y");
    expect(decideRowSwipe(20,19)).toBe("y");
    expect(decideRowSwipe(-30,5)).toBe("x");
  });
  it("skips Web Animations under reduced motion",()=>{
    const matchMedia=vi.fn(()=>({matches:true}));
    vi.stubGlobal("window",{matchMedia});
    const animate=vi.fn();
    const el={animate} as unknown as HTMLElement;
    animateChange(el,[{opacity:0},{opacity:1}]);
    expect(animate).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
