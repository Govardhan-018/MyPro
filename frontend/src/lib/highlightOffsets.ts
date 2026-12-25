/** The current server schema anchors highlights by text + paragraph only.
 * Keep exact duplicate-phrase offsets on this device, keyed by permanent UUID.
 * Never write them into user-visible tags or note bodies. */
function key(id: string) {
  try {
    const session = JSON.parse(localStorage.getItem("mypro.session") || "null");
    return `mypro.highlight-offset.${session?.user?.id || "guest"}.${id}`;
  } catch { return null; }
}
export function readHighlightOffset(id: string): number | undefined {
  try {
    const k = key(id), raw = k ? localStorage.getItem(k) : null;
    if (raw === null) return undefined;
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n >= 0) return n;
  } catch { /* storage disabled */ }
  return undefined;
}
export function writeHighlightOffset(id: string, offset: number | undefined) {
  if (offset === undefined) return;
  try { const k = key(id); if (k) localStorage.setItem(k, String(offset)); } catch { /* storage disabled */ }
}
export function removeHighlightOffset(id: string) {
  try { const k = key(id); if (k) localStorage.removeItem(k); } catch { /* storage disabled */ }
}
