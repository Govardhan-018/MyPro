import type { PdfOcrRegion } from "@mypro/shared";
export type RegionBox = Pick<PdfOcrRegion, "role" | "box">;
/** Detect uninterrupted gutters before OCR, separating footer and header bands.
 * Ambiguous graphics stay explicitly marked, never guessed into prose. */
export function detectOcrRegions(rgba: Uint8ClampedArray, w: number, h: number): RegionBox[] {
  const dark = new Uint8Array(w * h),
    rows = new Uint32Array(h);
  let total = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      if ((rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3 < 140 && rgba[i + 3] > 128) {
        dark[y * w + x] = 1;
        rows[y]++;
        total++;
      }
    }
  const active = Array.from(rows.keys()).filter((y) => rows[y] > w * 0.007);
  if (!active.length) return [];
  const graphic = (): RegionBox[] => [{ role: "graphic", box: [0, 0, w, h] }];
  if (total / (w * h) > 0.28) return graphic();
  const gaps: [number, number][] = [];
  for (let i = 1; i < active.length; i++)
    if (active[i] - active[i - 1] > 1) gaps.push([active[i - 1], active[i]]);
  const footer = [...gaps]
    .reverse()
    .find(
      ([a, b]) => b > h * 0.8 && b - a > w * 0.011 && active[active.length - 1] - b < h * 0.035,
    );
  let top = active[0],
    bottom = footer ? footer[0] + 1 : active[active.length - 1] + 1;
  const header = gaps.find(([a, b]) => a < h * 0.13 && b - a > w * 0.013 && a - top < h * 0.025);
  if (header) top = header[1];
  const cols = new Uint32Array(w);
  for (let y = top; y < bottom; y++) for (let x = 0; x < w; x++) cols[x] += dark[y * w + x];
  const occupied = Array.from(cols.keys()).filter((x) => cols[x] > 2);
  if (!occupied.length) return graphic();
  const padding = Math.max(3, Math.round(w * 0.004));
  const edges = [Math.max(0, occupied[0] - padding)];
  for (let i = 1; i < occupied.length; i++)
    if (occupied[i] - occupied[i - 1] > w * 0.009)
      edges.push(Math.floor((occupied[i] + occupied[i - 1]) / 2));
  edges.push(Math.min(w, occupied[occupied.length - 1] + padding));
  const widths = edges.slice(1).map((x, i) => x - edges[i]);
  if (widths.length > 3 || Math.min(...widths) < w * 0.06) return graphic();
  const regions: RegionBox[] = widths.map((width, i) => ({
    role:
      widths.length === 2 && width < Math.max(...widths) * 0.55
        ? "margin"
        : widths.length === 3
          ? "index"
          : "body",
    box: [edges[i], Math.max(0, top - padding), edges[i + 1], Math.min(h, bottom + padding)],
  }));
  regions.sort((a, b) => Number(a.role === "margin") - Number(b.role === "margin"));
  if (header)
    regions.push({
      role: "header",
      box: [0, Math.max(0, active[0] - padding), w, Math.min(h, header[0] + padding)],
    });
  if (footer)
    regions.push({
      role: "footer",
      box: [
        0,
        Math.max(0, footer[1] - padding),
        w,
        Math.min(h, active[active.length - 1] + padding),
      ],
    });
  return regions;
}
export interface OcrLine {
  text: string;
  x: number;
  y: number;
  right: number;
  height: number;
}
const median = (nums: number[]) =>
  [...nums].sort((a, b) => a - b)[Math.floor(nums.length / 2)] || 1;
/** Break prose at indentation/leading, not OCR's accidental line breaks. */
export function shapeOcrLines(
  lines: OcrLine[],
  role: PdfOcrRegion["role"],
  evidencedWords: Set<string>,
  knownWord: (word: string) => boolean = () => false,
): { paragraphs: string[]; uncertain: PdfOcrRegion["uncertain"] } {
  if (!lines.length) return { paragraphs: [], uncertain: [] };
  if (role === "index" || role === "graphic" || role === "header" || role === "footer")
    return { paragraphs: lines.map((l) => l.text.trim()).filter(Boolean), uncertain: [] };
  const height = median(lines.map((l) => l.height));
  const leading = median(
    lines
      .slice(1)
      .map((l, i) => l.y - lines[i].y)
      .filter((n) => n > 0),
  );
  const left = [...lines.map((l) => l.x)].sort((a, b) => a - b)[Math.floor(lines.length * 0.2)];
  const right = Math.max(...lines.map((l) => l.right));
  const paragraphs: string[] = [],
    uncertain: PdfOcrRegion["uncertain"] = [];
  let current = "";
  const flush = () => {
    if (current.trim()) paragraphs.push(current.trim());
    current = "";
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      prev = lines[i - 1],
      next = line.text.trim();
    if (!next) continue;
    if (prev && !current.endsWith("-")) {
      const heading =
        prev.text.length > 3 && /[A-Z]/.test(prev.text) && prev.text === prev.text.toUpperCase();
      const indent = line.x - left > height * 0.8 && prev.x - left < height * 0.6;
      const short = prev.right < left + (right - left) * 0.75 && /[.!?]$/.test(prev.text.trim());
      if (line.y - prev.y > leading * 1.45 || heading || (role === "body" && (indent || short)))
        flush();
    }
    if (!current) current = next;
    else {
      const end = current.match(/([\p{L}]+)-$/u),
        start = next.match(/^([\p{Ll}]+)/u);
      if (end && start) {
        const combined = end[1] + start[1];
        const hyphenated = end[1] + "-" + start[1];
        // Remove printed line-wrap hyphens only with independent word evidence.
        if (
          (evidencedWords.has(combined.toLowerCase()) ||
            (knownWord(combined) &&
              !knownWord(hyphenated) &&
              !(knownWord(end[1]) && knownWord(start[1])))) &&
          !evidencedWords.has(hyphenated.toLowerCase()) &&
          !knownWord(hyphenated)
        )
          current = current.slice(0, -1) + next;
        else {
          current += next;
          if (!evidencedWords.has(hyphenated.toLowerCase()))
            uncertain.push({ text: hyphenated, alternative: combined });
        }
      } else current += " " + next;
    }
  }
  flush();
  return { paragraphs, uncertain };
}
