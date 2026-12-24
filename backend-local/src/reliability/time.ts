import { DateTime } from 'luxon';

/** MyPro's personal calendar and the assistant share this zone. UTC is storage only. */
export const ASSISTANT_ZONE = 'Asia/Kolkata';
export function localTime(instant: Date | string, dateOnly = false): string {
  const dt = typeof instant === 'string' ? DateTime.fromISO(instant, { setZone: true }) : DateTime.fromJSDate(instant);
  if (!dt.isValid) return 'Date/time unconfirmed';
  const local = dt.setZone(ASSISTANT_ZONE).setLocale('en-GB');
  return dateOnly ? local.toFormat("ccc, dd LLL yyyy") + ' (time TBC)' :
    local.toFormat("ccc, dd LLL yyyy, HH:mm") + ' IST';
}
export function timeContext(now: Date): string {
  return `Current date and time: ${localTime(now)} (Asia/Kolkata). Interpret today/tomorrow in this timezone. Use supplied local display times; never convert them again.`;
}
export function localDayWindow(now: Date, offsetDays = 0) {
  const start = DateTime.fromJSDate(now).setZone(ASSISTANT_ZONE).plus({ days: offsetDays }).startOf('day');
  return { from: start.toUTC().toISO()!, to: start.plus({ days: 1 }).toUTC().toISO()! };
}
export function isInstant(value: unknown): value is string {
  return typeof value === 'string' && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    DateTime.fromISO(value, { setZone: true }).isValid;
}
/** Add display fields without changing the stored UTC values or arbitrary text. */
export function withLocalTimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withLocalTimes);
  if (!value || typeof value !== 'object') return value;
  const row = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, data] of Object.entries(row)) {
    out[key] = withLocalTimes(data);
    if (/^(starts_at|ends_at|due_at|run_at|next_run_at|accessed_at|published_at|fetched_at|created_at|internal_date|start_date|last_run_at|completed_at)$/.test(key) && isInstant(data)) {
      out[`${key}_local`] = key==='starts_at'&&row.all_day===true?localTime(data,true).replace(' (time TBC)',' (all day)'):localTime(data,key==='starts_at'&&row.time_unknown===true);
    }
  }
  return out;
}
