/**
 * The habit picker's vocabulary: which icons and accents exist. The server
 * stores only the keys (`icon`, `accent_color`), so adding one here is the
 * whole change — the API validates the accent list in
 * backend-render/src/habits/habits.module.ts (HABIT_ACCENTS).
 */
import {
  Activity,
  Apple,
  BedDouble,
  Bike,
  BookOpen,
  Brain,
  Code,
  Droplets,
  Dumbbell,
  Flame,
  Footprints,
  Headphones,
  Heart,
  Languages,
  Leaf,
  Moon,
  Mountain,
  PenLine,
  Pill,
  Salad,
  Sparkles,
  Sprout,
  Sun,
  Target,
  Wind,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { HabitFrequencyType } from "@mypro/shared";

export const HABIT_ICONS: { key: string; label: string; Icon: LucideIcon }[] = [
  { key: "footprints", label: "Walk", Icon: Footprints },
  { key: "dumbbell", label: "Strength", Icon: Dumbbell },
  { key: "activity", label: "Cardio", Icon: Activity },
  { key: "bike", label: "Ride", Icon: Bike },
  { key: "mountain", label: "Hike", Icon: Mountain },
  { key: "wind", label: "Breathe", Icon: Wind },
  { key: "brain", label: "Meditate", Icon: Brain },
  { key: "book", label: "Read", Icon: BookOpen },
  { key: "pen", label: "Journal", Icon: PenLine },
  { key: "languages", label: "Language", Icon: Languages },
  { key: "code", label: "Code", Icon: Code },
  { key: "headphones", label: "Listen", Icon: Headphones },
  { key: "droplets", label: "Water", Icon: Droplets },
  { key: "salad", label: "Eat well", Icon: Salad },
  { key: "apple", label: "Fruit", Icon: Apple },
  { key: "pill", label: "Vitamins", Icon: Pill },
  { key: "bed", label: "Sleep", Icon: BedDouble },
  { key: "moon", label: "Wind down", Icon: Moon },
  { key: "sun", label: "Sunlight", Icon: Sun },
  { key: "leaf", label: "Outdoors", Icon: Leaf },
  { key: "sprout", label: "Grow", Icon: Sprout },
  { key: "heart", label: "Gratitude", Icon: Heart },
  { key: "target", label: "Focus", Icon: Target },
  { key: "zap", label: "Energy", Icon: Zap },
  { key: "flame", label: "Habit", Icon: Flame },
  { key: "sparkles", label: "Anything", Icon: Sparkles },
];

export function habitIcon(key: string): LucideIcon {
  return HABIT_ICONS.find((i) => i.key === key)?.Icon ?? Sparkles;
}

/**
 * The app's own palette (the sidebar and calendar use these same hexes).
 * Shown under Color Mode; Monochrome keeps habits white. Keys are what the
 * server stores — `lime` is kept as a key and shows as teal.
 */
export const HABIT_ACCENTS = [
  { key: "lavender", label: "Lavender", hex: "#b69af5" },
  { key: "mint", label: "Mint", hex: "#83d9b0" },
  { key: "amber", label: "Gold", hex: "#f1c477" },
  { key: "lime", label: "Teal", hex: "#70dce5" },
  { key: "sky", label: "Blue", hex: "#71b7f5" },
  { key: "coral", label: "Rose", hex: "#f49aa6" },
] as const;

export type HabitAccent = (typeof HABIT_ACCENTS)[number]["key"];

/** The one-tap frequencies, plus Custom. */
export const FREQUENCY_PRESETS: {
  id: string;
  label: string;
  frequency_type: HabitFrequencyType;
  interval_days: number;
}[] = [
  { id: "daily", label: "Daily", frequency_type: "daily", interval_days: 1 },
  { id: "every2", label: "Every 2 days", frequency_type: "every_n_days", interval_days: 2 },
  { id: "every3", label: "Every 3 days", frequency_type: "every_n_days", interval_days: 3 },
  { id: "weekly", label: "Weekly", frequency_type: "weekly", interval_days: 7 },
  { id: "every10", label: "Every 10 days", frequency_type: "every_n_days", interval_days: 10 },
  { id: "perweek", label: "Times a week", frequency_type: "times_per_week", interval_days: 1 },
  { id: "custom", label: "Custom", frequency_type: "custom", interval_days: 1 },
];

/** Monday-first, as the calendar shows the week. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const WEEKDAY_LETTER = ["S", "M", "T", "W", "T", "F", "S"];
