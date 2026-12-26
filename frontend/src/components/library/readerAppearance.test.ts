import { describe, expect, it } from "vitest";
import { appearanceFor, normalizeExperience, READER_EXPERIENCES } from "./readerAppearance";

describe("original studio appearances", () => {
  it("offers only the three original presets, with their own paper and timing", () => {
    expect(READER_EXPERIENCES.map(({ label, theme, turnMs }) => [label, theme, turnMs])).toEqual([
      ["Quiet Leaf", "original", 220],
      ["The Folio", "sepia", 350],
      ["River Margin", "original", 300],
    ]);
    expect(appearanceFor("folio").theme).toBe("sepia");
  });
  it("upgrades old automatic modes once and ignores legacy manual palettes", () => {
    expect(normalizeExperience("auto", "dark")).toBe("folio");
    expect(normalizeExperience("auto", "original")).toBe("leaf");
    expect(normalizeExperience(undefined)).toBe("leaf");
    expect(normalizeExperience("invalid")).toBe("leaf");
    for (const { id } of READER_EXPERIENCES) {
      expect(normalizeExperience(id, "dark")).toBe(id);
      expect(normalizeExperience(id, "original")).toBe(id);
    }
  });
});
