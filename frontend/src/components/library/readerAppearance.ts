import type { ReaderTheme } from "../../types/library";
export type ReaderExperience = "auto" | "leaf" | "folio" | "river";
export type ReaderPalette = "auto" | ReaderTheme;
export type ActiveExperience = Exclude<ReaderExperience, "auto">;

/** Local time is sampled only when the book opens (or Auto is selected).
 * Do not change the paper tone in the middle of a session. */
export function resolveExperience(value: ReaderExperience, hour: number): ActiveExperience {
  return value === "auto" ? (hour >= 19 || hour < 6 ? "folio" : "leaf") : value;
}
export function resolvePalette(palette: ReaderPalette, experience: ActiveExperience): ReaderTheme {
  return palette === "auto" ? (experience === "folio" ? "dark" : "original") : palette;
}
export const READER_EXPERIENCES: { id: ReaderExperience; label: string; hint: string }[] = [
  { id: "auto", label: "Automatic", hint: "Quiet Leaf by day · Folio at night" },
  { id: "leaf", label: "Quiet Leaf", hint: "Clear, paper-like pages" },
  { id: "folio", label: "The Folio", hint: "Warm night pages · tactile turns" },
  { id: "river", label: "River Margin", hint: "Flowing text for long reading" },
];
