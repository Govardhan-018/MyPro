import { describe, expect, it } from "vitest";
import { resolveExperience, resolvePalette } from "./readerAppearance";
describe("adaptive reading appearance", () => {
  it("uses day and night profiles at precise local-time boundaries", () => {
    expect([0, 5, 6, 12, 18, 19, 23].map(hour => resolveExperience("auto", hour)))
      .toEqual(["folio", "folio", "leaf", "leaf", "leaf", "folio", "folio"]);
  });
  it("keeps all manual experiences and independent palettes available", () => {
    for (const experience of ["leaf", "folio", "river"] as const) {
      expect(resolveExperience(experience, 0)).toBe(experience);
      expect(resolveExperience(experience, 12)).toBe(experience);
      for (const palette of ["original", "sepia", "dark"] as const)
        expect(resolvePalette(palette, experience)).toBe(palette);
    }
    expect(resolvePalette("auto", "folio")).toBe("dark");
    expect(resolvePalette("auto", "leaf")).toBe("original");
  });
});
