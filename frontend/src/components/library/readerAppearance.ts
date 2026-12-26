import type { ReaderTheme } from "../../types/library";

export type ReaderExperience = "leaf" | "folio" | "river";

/** Upgrade the old automatic setting once, without changing a chosen style. */
export function normalizeExperience(value: unknown, legacyTheme?: unknown): ReaderExperience {
  if (value === "leaf" || value === "folio" || value === "river") return value;
  return value === "auto" && legacyTheme === "dark" ? "folio" : "leaf";
}

/** The three original studio designs each own their paper and turn rhythm. */
export const READER_EXPERIENCES = [
  { id: "leaf", label: "Quiet Leaf", hint: "Clear, paper-like pages", theme: "original", turnMs: 220 },
  { id: "folio", label: "The Folio", hint: "Warm book pages · tactile turns", theme: "sepia", turnMs: 350 },
  { id: "river", label: "River Margin", hint: "Flowing text for long reading", theme: "original", turnMs: 300 },
] as const satisfies readonly { id: ReaderExperience; label: string; hint: string; theme: ReaderTheme; turnMs: number }[];

export function appearanceFor(experience: ReaderExperience) {
  return READER_EXPERIENCES.find(option => option.id === experience) ?? READER_EXPERIENCES[0];
}
