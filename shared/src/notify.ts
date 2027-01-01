/**
 * Notification presentation — the pure logic the native clock leans on.
 *
 * The phone arms one OS notification per {@link ScheduleOccurrence} the server
 * returns (`/schedules/upcoming`). *How* each one looks and *where* a tap lands
 * is decided here, not in the device code, so it is one testable place rather
 * than scattered through `expo-notifications` calls:
 *
 *  - {@link notificationChannelFor} picks the Android channel, so the user can
 *    tune event reminders and briefs separately — the way a well-behaved app
 *    lets you.
 *  - {@link notificationHash} builds the in-app route a tap should open,
 *    down to the specific calendar event, matching the web app's hash router.
 *
 * None of this imports a platform module, so it runs in a plain Node test.
 */
import type { ScheduleOccurrence } from './types';

/**
 * The app sections a notification may point at. The single source of truth for
 * both the web (service-worker deep links) and the native shell (tap routing),
 * because the value always originates from a notification payload and a bare
 * whitelist is the whole validation. `today` is the home view.
 */
export const NOTIFICATION_VIEWS = [
  'today',
  'calendar',
  'library',
  'knowledge',
  'health',
  'ledger',
  'schedules',
  'habits',
  'assistant',
  'settings',
] as const;

export type NotificationView = (typeof NOTIFICATION_VIEWS)[number];

/**
 * Turn a server-set deeplink path (e.g. `/assistant`, used by push payloads)
 * into the web app's router hash. Today/home is the empty hash. An unknown
 * target falls back to home rather than guessing.
 */
export function hashFromDeeplink(deeplink: string | null | undefined): string {
  if (!deeplink) return '';
  const seg = deeplink.replace(/^[#/]+/, '').split(/[?#]/)[0];
  if (seg === 'calendar') {
    const params = new URLSearchParams(deeplink.split('?')[1] ?? '');
    const event = params.get('event'), at = params.get('at');
    if (event && UUID_RE.test(event) && at && Number.isFinite(Date.parse(at))) {
      return 'calendar?' + new URLSearchParams({event,at}).toString();
    }
  }
  if (seg === '' || seg === 'today' || seg === 'home') return '';
  return (NOTIFICATION_VIEWS as readonly string[]).includes(seg) ? seg : '';
}

/** The Android notification channels the app defines. */
export type NotificationChannel = 'reminders' | 'briefs';

type OccurrenceLike = Pick<
  ScheduleOccurrence,
  'kind' | 'action_type' | 'deeplink' | 'deeplink_id' | 'deeplink_at'
>;

/**
 * Which channel a moment belongs to. A generated brief/report is its own
 * channel ("Briefs & messages") so it can be muted without losing event
 * reminders, and vice versa.
 */
export function notificationChannelFor(o: Pick<OccurrenceLike, 'action_type'>): NotificationChannel {
  return o.action_type === 'report' ? 'briefs' : 'reminders';
}

/**
 * The web-router hash a tap should open — the "go to the right place" rule.
 *
 *  - a calendar reminder opens Calendar, focused on that event
 *    (`calendar?event=<id>&at=<iso>`), so the day is right and the event sheet
 *    can open;
 *  - a brief/report opens the assistant;
 *  - anything else opens Today (the empty hash).
 *
 * The section is always one of the known views, because the value ultimately
 * came from a notification payload.
 */
export function notificationHash(o: OccurrenceLike): string {
  const section = o.deeplink ?? (o.action_type === 'report' ? 'assistant' : 'today');
  if (section === 'calendar' && o.deeplink_id) {
    const params = new URLSearchParams({ event: o.deeplink_id });
    if (o.deeplink_at) params.set('at', o.deeplink_at);
    return `calendar?${params.toString()}`;
  }
  // Today is the app's home — the empty hash, not the string "today".
  return section === 'today' ? '' : section;
}

/**
 * The action-button sets the phone registers (Android notification
 * categories). Kept here so the arming code and the push sender agree on ids.
 *
 *  - `event`: a calendar or standing reminder — "Snooze 10 min" and "Open".
 *  - `brief`: a generated brief — a single "Read" that opens the assistant.
 *  - `habit`: a habit nudge (pushed by the laptop) — "Done" and "Open".
 */
export type NotificationCategory = 'event' | 'brief' | 'habit' | 'ledger';

/** Ids of the buttons inside the categories above. */
export const NOTIFICATION_ACTIONS = { snooze: 'snooze', open: 'open', done: 'done' } as const;

/** How long "Snooze" pushes a reminder back. */
export const SNOOZE_MINUTES = 10;

/**
 * The small header line Android shows beside the app name
 * ("MyPro · Calendar · now"), so a glance says what kind of thing arrived
 * before the title is read.
 */
export function notificationLabel(o: Pick<OccurrenceLike, 'action_type' | 'kind'>): string {
  if (o.action_type === 'report') return 'Brief';
  if (o.kind === 'calendar') return 'Calendar';
  return 'Reminder';
}

/** Which button set a moment gets. */
export function notificationCategoryFor(o: Pick<OccurrenceLike, 'action_type'>): NotificationCategory {
  return o.action_type === 'report' ? 'brief' : 'event';
}

/**
 * How a notification *pushed* by the laptop is presented, by its `kind`: the
 * same button set and header label the phone gives its own armed copy, so a
 * reminder looks and acts the same however it arrived (Phase 30.2).
 *
 * Deliberately narrow: only kinds whose buttons are known to work get any.
 * Everything else arrives exactly as before, with no buttons.
 *
 * backend-local cannot import this package; `push.service.ts` carries the
 * same table (`pushPresentation`) and its test pins the two together.
 */
export function pushPresentation(
  kind: string | null | undefined,
): { categoryId?: NotificationCategory; label?: string } {
  if (kind === 'ledger_nudge') return { categoryId: 'ledger', label: 'Ledger' };
  if (kind === 'habit_nudge') return { categoryId: 'habit', label: 'Habit' };
  if (kind === 'reminder') return { categoryId: 'event', label: 'Reminder' };
  return {};
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The route a habit nudge's "Done" opens: `habits?done=<id>&date=<day>`. The
 * web app marks that habit done for that day and drops the query. Both values
 * come from a push payload, so anything malformed just opens Habits — never a
 * route built from unchecked text.
 */
export function habitDoneHash(habitId: unknown, date: unknown): string {
  if (typeof habitId !== 'string' || !UUID_RE.test(habitId)) return 'habits';
  if (typeof date !== 'string' || !DATE_RE.test(date)) return 'habits';
  return `habits?${new URLSearchParams({ done: habitId, date }).toString()}`;
}

/** The web side of {@link habitDoneHash}: the request in a hash query, if valid. */
export function parseHabitDone(query: string): { habitId: string; date: string } | null {
  const params = new URLSearchParams(query);
  const habitId = params.get('done');
  const date = params.get('date');
  if (!habitId || !UUID_RE.test(habitId) || !date || !DATE_RE.test(date)) return null;
  return { habitId, date };
}

export type LedgerReminderRoute = {jobId:string; action:'done'|'snooze'};
export function ledgerReminderHash(jobId:unknown,action:unknown):string {
  if(typeof jobId!=='string'||!UUID_RE.test(jobId)||(action!=='done'&&action!=='snooze'))return 'ledger';
  return 'ledger?'+new URLSearchParams({job:jobId,action}).toString();
}
export function parseLedgerReminder(query:string):LedgerReminderRoute|null {
  const p=new URLSearchParams(query),jobId=p.get('job'),action=p.get('action');
  return jobId&&UUID_RE.test(jobId)&&(action==='done'||action==='snooze')?{jobId,action}:null;
}


/** Native arms derive exclusively from the server's native-owned occurrence
 * list. Never schedule execution results (email/chat), stale instants, or
 * duplicate IDs. This is not a policy override for server-owned reminders. */
export function nativeOccurrencePlan(list: unknown[], now: number): ScheduleOccurrence[] {
  const unique = new Map<string, ScheduleOccurrence>();
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const o = value as Partial<ScheduleOccurrence>;
    if (typeof o.id !== 'string' || !o.id || o.id.length > 200 ||
        typeof o.schedule_id !== 'string' || typeof o.at !== 'string' ||
        typeof o.title !== 'string' || typeof o.name !== 'string') continue;
    const at = Date.parse(o.at);
    if (!Number.isFinite(at) || at <= now + 1000 || at > now + 168 * 3600_000) continue;
    if (!(o.kind === 'calendar' && o.action_type === 'notify' || o.kind !== 'calendar' && o.action_type === 'report')) continue;
    if (!unique.has(o.id)) unique.set(o.id, o as ScheduleOccurrence);
  }
  return [...unique.values()].sort((a,b) => Date.parse(a.at)-Date.parse(b.at) || a.id.localeCompare(b.id));
}
