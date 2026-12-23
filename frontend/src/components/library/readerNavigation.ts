// Use a line in the reading viewport, rather than the fraction of an entire
// sheet that is visible. A tall page can fill the screen and still have an
// intersection ratio below 0.1. The sorted sheets make this O(log n).
export function pageAtReadingLine(root: HTMLElement, sheets: readonly HTMLElement[]): number | null {
  if (!sheets.length || !root.clientHeight) return null;
  if (root.scrollTop <= 1) return Number(sheets[0].dataset.sheetPage);
  // At the very end a short last sheet may sit below the reading line.
  if (root.scrollHeight > root.clientHeight &&
      root.scrollTop + root.clientHeight >= root.scrollHeight - 1) {
    return Number(sheets[sheets.length - 1].dataset.sheetPage);
  }
  const line = root.getBoundingClientRect().top + root.clientHeight * 0.4;
  let lo = 0;
  let hi = sheets.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (sheets[mid].getBoundingClientRect().bottom < line) lo = mid + 1;
    else hi = mid;
  }
  const next = sheets[lo];
  const nextTop = next.getBoundingClientRect().top;
  // In the gap between two pages, choose the closer sheet.
  if (lo > 0 && nextTop > line) {
    const previous = sheets[lo - 1];
    if (line - previous.getBoundingClientRect().bottom <= nextTop - line) {
      return Number(previous.dataset.sheetPage);
    }
  }
  return Number(next.dataset.sheetPage);
}

export function swipeDirection(distance: number, velocity: number, width: number): 1 | -1 | 0 {
  // A deliberate drag, or a shorter flick in the same direction.
  const enoughDistance = Math.abs(distance) >= Math.min(width * 0.25, 110);
  const flick = Math.abs(distance) >= 36 && Math.abs(velocity) >= 0.55 &&
    Math.sign(distance) === Math.sign(velocity);
  // The sheet follows the finger: left reveals the next page, right the previous.
  return enoughDistance || flick ? (distance < 0 ? 1 : -1) : 0;
}
