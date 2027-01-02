import type { Annotation, AnnotationColor } from "../../types/library";

export interface PassagePart {
  page: number;
  paragraph: number;
  text: string;
  start: number;
}

/** The native Range may span text nodes, existing marks, and PDF sheets.
 * Store exactly the selected portion of each real body paragraph. */
export function selectedPassages(range: Range, root: HTMLElement): PassagePart[] {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return [];
  const parts: PassagePart[] = [];
  for (const p of root.querySelectorAll<HTMLElement>("[data-page][data-para]")) {
    if (!range.intersectsNode(p)) continue;
    const clipped = p.ownerDocument.createRange();
    clipped.selectNodeContents(p);
    if (p.contains(range.startContainer)) clipped.setStart(range.startContainer, range.startOffset);
    if (p.contains(range.endContainer)) clipped.setEnd(range.endContainer, range.endOffset);
    const raw = clipped.toString(), text = raw.trim();
    if (text) {
      const prefix = p.ownerDocument.createRange();
      prefix.selectNodeContents(p);
      prefix.setEnd(clipped.startContainer, clipped.startOffset);
      const start = prefix.toString().length + (raw.length - raw.trimStart().length);
      parts.push({ page: Number(p.dataset.page), paragraph: Number(p.dataset.para), text, start });
    }
  }
  return parts;
}

export function highlightSegments(text: string, highlights: readonly Annotation[]): { text: string; color?: AnnotationColor }[] {
  // Ranges are derived against the complete original paragraph, never against
  // an already split segment. Newest annotation wins within an overlap.
  const ranges = highlights.flatMap((hl) => {
    if (!hl.anchorText) return [];
    const start = hl.anchorStart !== undefined && text.slice(hl.anchorStart, hl.anchorStart + hl.anchorText.length) === hl.anchorText ? hl.anchorStart : text.indexOf(hl.anchorText);
    return start < 0 ? [] : [{ start, end: start + hl.anchorText.length, color: hl.color ?? "yellow" as AnnotationColor }];
  });
  const cuts = [...new Set([0, text.length, ...ranges.flatMap(({ start, end }) => [start, end])])].sort((a, b) => a - b);
  const out: { text: string; color?: AnnotationColor }[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const start = cuts[i - 1], end = cuts[i];
    const color = ranges.find((r) => r.start <= start && r.end >= end)?.color;
    const last = out[out.length - 1];
    if (last && last.color === color) last.text += text.slice(start, end);
    else out.push({ text: text.slice(start, end), color });
  }
  return out;
}

/** For AI questions only, include an incomplete edge word caused by the OS's
 * character-based handles. Preserve the exact Range for saved highlights. */
export function completePassageWords(part:PassagePart, paragraph:string):PassagePart {
  if(paragraph.slice(part.start,part.start+part.text.length)!==part.text)return part;
  const word=(c:string)=>/[\p{L}\p{M}\p{N}]/u.test(c);
  let start=part.start,end=start+part.text.length;
  while(start>0&&word(paragraph[start-1])&&word(paragraph[start]))start--;
  while(end<paragraph.length&&word(paragraph[end-1])&&word(paragraph[end]))end++;
  return {...part,start,text:paragraph.slice(start,end)};
}
