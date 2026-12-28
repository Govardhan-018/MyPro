import { describe, it, expect } from "vitest";
import { detectOcrRegions, shapeOcrLines } from "./pdfOcrLayout";
const raster = (columns: [number, number][]) => {
  const w = 1000,
    h = 1300,
    data = new Uint8ClampedArray(w * h * 4).fill(255);
  const ink = (x1: number, x2: number, y1: number, y2: number) => {
    for (let y = y1; y < y2; y++)
      for (let x = x1; x < x2; x++) {
        const i = (y * w + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
  };
  for (const [l, r] of columns) for (let y = 140; y < 1080; y += 22) ink(l, r, y, y + 11);
  ink(700, 800, 1115, 1125);
  return detectOcrRegions(data, w, h);
};
describe("layout first OCR", () => {
  it("detects a narrow left sidebar without interleaving", () => {
    const regions = raster([
      [120, 245],
      [270, 850],
    ]);
    expect(regions.map((r) => r.role)).toEqual(["body", "margin", "footer"]);
    expect(regions[0].box[0]).toBeGreaterThan(regions[1].box[0]);
  });
  it("detects a right sidebar", () =>
    expect(
      raster([
        [100, 680],
        [700, 850],
      ]).map((r) => r.role),
    ).toEqual(["body", "margin", "footer"]));
  it("preserves three columns independently", () =>
    expect(
      raster([
        [100, 340],
        [360, 600],
        [620, 860],
      ]).map((r) => r.role),
    ).toEqual(["index", "index", "index", "footer"]));
  it("joins wrapped prose and only repairs evidenced hyphens", () => {
    const lines = [
      { text: "An exam-", x: 0, y: 0, right: 100, height: 10 },
      { text: "ple of prose.", x: 0, y: 14, right: 100, height: 10 },
      { text: "A well-", x: 0, y: 28, right: 100, height: 10 },
      { text: "known example.", x: 0, y: 42, right: 100, height: 10 },
    ];
    expect(shapeOcrLines(lines, "body", new Set(["example", "well-known"])).paragraphs).toEqual([
      "An example of prose. A well-known example.",
    ]);
    expect(shapeOcrLines(lines, "body", new Set()).uncertain).toContainEqual({
      text: "exam-ple",
      alternative: "example",
    });
  });
});
