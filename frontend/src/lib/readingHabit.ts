import { useEffect, useState } from "react";

export interface ReadingAnchor {
  page: number;
  paragraph: number;
  offset: number;
  context: string;
  contextOffset: number;
  updatedAt: number;
}
export interface HabitDay { seconds: number; goal: number }
export interface ReadingHabit { goal: number; days: Record<string, HabitDay>; anchors: Record<string, ReadingAnchor> }
const EVENT = "mypro:reading-habit";
export const IDLE_MS = 120_000;
export const emptyHabit = (): ReadingHabit => ({ goal: 10, days: {}, anchors: {} });
const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const key = () => {
  try {
    const session = JSON.parse(localStorage.getItem("mypro.session") || "null");
    return `mypro.reading-habit.${session?.user?.id || "guest"}`;
  } catch { return "mypro.reading-habit.guest"; }
};
let memoryKey = "";
let memory = emptyHabit();
export function readHabit(): ReadingHabit {
  const storageKey = key();
  if (memoryKey !== storageKey) { memoryKey = storageKey; memory = emptyHabit(); }
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const data = JSON.parse(raw);
      if (data?.days && data?.anchors && Number.isFinite(data.goal)) memory = data;
    }
  } catch { /* storage may be blocked */ }
  return memory;
}
function writeHabit(next: ReadingHabit) {
  memory = next;
  try { localStorage.setItem(key(), JSON.stringify(next)); } catch { /* session fallback */ }
  window.dispatchEvent(new Event(EVENT));
}
export const todayReading = (habit: ReadingHabit, date = new Date()): HabitDay =>
  habit.days[dayKey(date)] ?? { seconds: 0, goal: habit.goal };
export function changeGoal(goal: number) {
  if (!Number.isFinite(goal)) return;
  goal = Math.max(1, Math.min(180, Math.round(goal)));
  const habit = readHabit(), day = dayKey(), today = todayReading(habit);
  writeHabit({ ...habit, goal, days: { ...habit.days, [day]: { ...today, goal } } });
}
export function addReadingSeconds(habit: ReadingHabit, seconds: number, date = new Date()): ReadingHabit {
  if (!Number.isFinite(seconds) || seconds <= 0) return habit;
  const day = dayKey(date), current = todayReading(habit, date);
  const days = { ...habit.days, [day]: { ...current, seconds: current.seconds + seconds } };
  // Keep history needed for streaks without unbounded writes.
  const keys = Object.keys(days).sort();
  for (const old of keys.slice(0, Math.max(0, keys.length - 400))) delete days[old];
  return { ...habit, days };
}
export function countReading(seconds: number, date = new Date()): boolean {
  const previous = readHabit(), before = todayReading(previous, date);
  const next = addReadingSeconds(previous, seconds, date);
  if (next === previous) return false;
  writeHabit(next);
  return before.seconds < before.goal * 60 && todayReading(next, date).seconds >= before.goal * 60;
}
export function saveReadingAnchor(id: string, anchor: ReadingAnchor) {
  const habit = readHabit();
  const anchors = { ...habit.anchors, [id]: anchor };
  const sorted = Object.keys(anchors).sort((a, b) => anchors[b].updatedAt - anchors[a].updatedAt);
  for (const old of sorted.slice(150)) delete anchors[old];
  writeHabit({ ...habit, anchors });
}
function weekKey(date: Date) {
  const monday = new Date(date);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  return dayKey(monday);
}
/** One missed calendar day per Monday–Sunday week may bridge completed days. */
export function readingStreak(habit: ReadingHabit, now = new Date()): number {
  const date = new Date(now);
  const done = (d: Date) => {
    const day = habit.days[dayKey(d)];
    return !!day && day.seconds >= day.goal * 60;
  };
  if (!done(date)) date.setDate(date.getDate() - 1);
  const rests = new Set<string>();
  let count = 0;
  const first = Object.keys(habit.days).sort()[0];
  for (let i = 0; first && i < 401 && dayKey(date) >= first; i++, date.setDate(date.getDate() - 1)) {
    if (done(date)) count++;
    else {
      const week = weekKey(date);
      if (rests.has(week)) break;
      rests.add(week);
    }
  }
  return count;
}
export function activeTick(elapsedMs: number, idleMs: number, visible: boolean, reading: boolean) {
  return visible && reading && idleMs < IDLE_MS && elapsedMs > 0 && elapsedMs <= 2200 ? elapsedMs / 1000 : 0;
}
export function estimatedFinish(minutes: number, goal: number, alreadyRead: number, date = new Date()): Date {
  const remainingToday = Math.max(0, goal - alreadyRead);
  const days = Math.ceil(Math.max(0, minutes - remainingToday) / goal);
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}
export function useReadingHabit() {
  const [habit, setHabit] = useState(readHabit);
  useEffect(() => {
    const refresh = () => setHabit(readHabit());
    window.addEventListener(EVENT, refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener(EVENT, refresh);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
      clearInterval(timer);
    };
  }, []);
  return habit;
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
