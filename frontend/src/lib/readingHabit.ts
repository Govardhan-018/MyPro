export interface ReadingAnchor {
  page: number;
  paragraph: number;
  offset: number;
  context: string;
  contextOffset: number;
  updatedAt: number;
}
// Keep the existing, device-local key so previously saved exact-line
// positions survive the removal of daily goals. Legacy fields are retained
// verbatim: no goal activity is recorded and no stored history is deleted.
interface SavedReaderPositions {
  anchors: Record<string, ReadingAnchor>;
  [legacyField: string]: unknown;
}
const key = () => {
  try {
    const session = JSON.parse(localStorage.getItem("mypro.session") || "null");
    return `mypro.reading-habit.${session?.user?.id || "guest"}`;
  } catch { return "mypro.reading-habit.guest"; }
};
let memoryKey = "";
let memory: SavedReaderPositions = { anchors: {} };
export function readReadingPositions(): SavedReaderPositions {
  const storageKey = key();
  if (memoryKey !== storageKey) { memoryKey = storageKey; memory = { anchors: {} }; }
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const data = JSON.parse(raw);
      if (data?.anchors && typeof data.anchors === "object") memory = data;
    }
  } catch { /* storage may be blocked */ }
  return memory;
}
export function saveReadingAnchor(id: string, anchor: ReadingAnchor) {
  const positions = readReadingPositions();
  const anchors = { ...positions.anchors, [id]: anchor };
  const sorted = Object.keys(anchors).sort((a, b) => anchors[b].updatedAt - anchors[a].updatedAt);
  for (const old of sorted.slice(150)) delete anchors[old];
  memory = { ...positions, anchors };
  try { localStorage.setItem(key(), JSON.stringify(memory)); } catch { /* session fallback */ }
}
export function passageOffset(text: string, offset: number): Pick<ReadingAnchor, "offset" | "context" | "contextOffset"> {
  const clamped = Math.max(0, Math.min(text.length, offset)), start = Math.max(0, clamped - 24);
  return { offset: clamped, context: text.slice(start, clamped + 40), contextOffset: clamped - start };
}
export function locateOffset(text: string, anchor: ReadingAnchor): number | null {
  if (!anchor.context) return Math.min(text.length, anchor.offset);
  const index = text.indexOf(anchor.context);
  if (index < 0 || text.indexOf(anchor.context, index + 1) !== -1) return null;
  return index + anchor.contextOffset;
}
/** Locate the first visible text line, rather than merely the page number. */
export function captureReadingAnchor(root: HTMLElement, page: number): ReadingAnchor | null {
  const canvas = root.getBoundingClientRect(), y = canvas.top + 24;
  const paras = Array.from(root.querySelectorAll<HTMLElement>(`[data-page="${page}"][data-para]`));
  const element = paras.find(p => p.getBoundingClientRect().bottom > y);
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  const doc = root.ownerDocument as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const px = rect.left + Math.min(8, rect.width / 2), py = Math.max(rect.top + 2, y);
  let offset = 0;
  try {
    const modern = doc.caretPositionFromPoint?.(px, py);
    const legacy = modern ? null : doc.caretRangeFromPoint?.(px, py);
    const node = modern?.offsetNode ?? legacy?.startContainer;
    if (node && element.contains(node)) {
      const before = doc.createRange();
      before.selectNodeContents(element);
      before.setEnd(node, modern?.offset ?? legacy?.startOffset ?? 0);
      offset = before.toString().length;
    }
  } catch { /* paragraph start is a safe fallback */ }
  return { page, paragraph: Number(element.dataset.para), ...passageOffset(element.textContent ?? "", offset), updatedAt: Date.now() };
}
export function restoreReadingAnchor(root: HTMLElement, anchor: ReadingAnchor): boolean {
  const paras = Array.from(root.querySelectorAll<HTMLElement>(`[data-page="${anchor.page}"][data-para]`));
  const preferred = paras.find(p => Number(p.dataset.para) === anchor.paragraph);
  const ordered = preferred ? [preferred, ...paras.filter(p => p !== preferred)] : paras;
  for (const el of ordered) {
    const offset = locateOffset(el.textContent ?? "", anchor);
    if (offset === null) continue;
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (left <= length) {
        const range = el.ownerDocument.createRange();
        range.setStart(node, left);
        range.setEnd(node, Math.min(length, left + 1));
        const rect = range.getBoundingClientRect?.();
        const top = rect?.height ? rect.top : el.getBoundingClientRect().top;
        root.scrollTop += top - root.getBoundingClientRect().top - 24;
        return true;
      }
      left -= length;
    }
  }
  if (!preferred) return false;
  root.scrollTop += preferred.getBoundingClientRect().top - root.getBoundingClientRect().top - 24;
  return true;
}
