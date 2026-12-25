/** The four ordinary tab slots are a moving window on this circular order. */
export const SWIPE_TABS = ["today", "calendar", "library", "habits", "knowledge", "health", "ledger", "schedules"] as const;
export type SwipeTab = (typeof SWIPE_TABS)[number];
export type SwipeDirection = 1 | -1;
export const WINDOW_SIZE = 4;
const count = SWIPE_TABS.length;

export const ringIndex = (index: number) => ((index % count) + count) % count;
export const tabAt = (index: number): SwipeTab => SWIPE_TABS[ringIndex(index)];
export const isSwipeTab = (view: string): view is SwipeTab => (SWIPE_TABS as readonly string[]).includes(view);

export function swipeTarget(view: string, direction: SwipeDirection): SwipeTab | null {
  return isSwipeTab(view) ? tabAt(SWIPE_TABS.indexOf(view) + direction) : null;
}

/** Keep tabs still whenever possible. Start is deliberately unbounded:
 * crossing the end of the ring moves by one slot, never jumps back to zero. */
export function windowStartForView(start: number, view: string): number {
  if (!isSwipeTab(view)) return start;
  const relative = ringIndex(SWIPE_TABS.indexOf(view) - start);
  if (relative < WINDOW_SIZE) return start;
  const forward = relative - WINDOW_SIZE + 1;
  const backward = relative - count;
  return start + (forward <= -backward ? forward : backward);
}
