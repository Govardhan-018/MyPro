export const SEEK_DRAG_PX = 8;
export type SeekAxis = 'pending' | 'horizontal' | 'vertical';
export function seekAxis(axis: SeekAxis, dx: number, dy: number): SeekAxis {
  if (axis !== 'pending') return axis;
  const x = Math.abs(dx), y = Math.abs(dy);
  if (x >= SEEK_DRAG_PX && x > y * 1.25) return 'horizontal';
  if (y >= SEEK_DRAG_PX) return 'vertical';
  return 'pending';
}
export function seekPosition(x: number, left: number, width: number, duration: number): number {
  return Math.round(Math.max(0, Math.min(1, (x-left)/Math.max(1,width))) * Math.max(0,duration));
}
export function formatPlaybackTime(seconds: number): string {
  const s=Math.max(0,Math.floor(seconds)), h=Math.floor(s/3600), m=Math.floor(s%3600/60), n=s%60;
  return h ? `${h}:${String(m).padStart(2,'0')}:${String(n).padStart(2,'0')}` : `${m}:${String(n).padStart(2,'0')}`;
}
