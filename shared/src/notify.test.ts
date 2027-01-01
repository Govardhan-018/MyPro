import { describe, it, expect } from 'vitest';
import {
  notificationChannelFor,
  notificationHash,
  hashFromDeeplink,
  notificationLabel,
  notificationCategoryFor,
  pushPresentation,
  habitDoneHash,
  parseHabitDone,
  NOTIFICATION_ACTIONS,
} from './notify';
import type { ScheduleOccurrence } from './types';

/**
 * How each armed notification looks and where a tap lands (Feature: proper
 * native notifications). Pure mapping, so pinned directly.
 */
function occ(patch: Partial<ScheduleOccurrence>): ScheduleOccurrence {
  return {
    id: 'x',
    schedule_id: 's',
    name: 'n',
    action_type: 'notify',
    title: 't',
    body: null,
    at: '2026-01-01T00:00:00.000Z',
    ...patch,
  };
}

describe('notificationChannelFor', () => {
  it('routes briefs/reports to their own channel', () => {
    expect(notificationChannelFor(occ({ action_type: 'report' }))).toBe('briefs');
  });
  it('routes everything else to reminders', () => {
    expect(notificationChannelFor(occ({ action_type: 'notify' }))).toBe('reminders');
    expect(notificationChannelFor(occ({ action_type: 'chat_message' }))).toBe('reminders');
    expect(notificationChannelFor(occ({ kind: 'calendar', action_type: 'notify' }))).toBe('reminders');
  });
});

describe('notificationHash (tap → the right place)', () => {
  it('opens Today as the empty hash', () => {
    expect(notificationHash(occ({ deeplink: 'today' }))).toBe('');
  });

  it('opens the assistant for a report', () => {
    expect(notificationHash(occ({ action_type: 'report', deeplink: 'assistant' }))).toBe('assistant');
  });

  it('opens a calendar reminder focused on its event and day', () => {
    const hash = notificationHash(
      occ({
        kind: 'calendar',
        deeplink: 'calendar',
        deeplink_id: 'event-123',
        deeplink_at: '2026-03-04T09:00:00.000Z',
      }),
    );
    expect(hash.startsWith('calendar?')).toBe(true);
    const params = new URLSearchParams(hash.split('?')[1]);
    expect(params.get('event')).toBe('event-123');
    expect(params.get('at')).toBe('2026-03-04T09:00:00.000Z');
  });

  it('falls back to the plain calendar hash when no event id is carried', () => {
    expect(notificationHash(occ({ deeplink: 'calendar' }))).toBe('calendar');
  });

  it('falls back to the action-type heuristic when no deeplink is set', () => {
    expect(notificationHash(occ({ action_type: 'report' }))).toBe('assistant');
    expect(notificationHash(occ({ action_type: 'notify' }))).toBe('');
  });
});

describe('hashFromDeeplink (server push paths → router hash)', () => {
  it('keeps a valid calendar event and occurrence timestamp from a server push', () => {
    const hash=hashFromDeeplink('/calendar?event=00000000-0000-4000-8000-000000000001&at=2026-12-29T12:00:00Z');
    expect(hash).toContain('calendar?event=00000000-0000-4000-8000-000000000001');
    expect(new URLSearchParams(hash.split('?')[1]).get('at')).toBe('2026-12-29T12:00:00Z');
    expect(hashFromDeeplink('/calendar?event=not-a-uuid&at=bad')).toBe('calendar');
  });

  it('maps a known path, stripping the leading slash', () => {
    expect(hashFromDeeplink('/assistant')).toBe('assistant');
    expect(hashFromDeeplink('calendar')).toBe('calendar');
  });

  it('treats home / today / empty as the empty hash', () => {
    expect(hashFromDeeplink('/')).toBe('');
    expect(hashFromDeeplink('/today')).toBe('');
    expect(hashFromDeeplink('')).toBe('');
    expect(hashFromDeeplink(null)).toBe('');
    expect(hashFromDeeplink(undefined)).toBe('');
  });

  it('rejects an unknown target rather than guessing', () => {
    expect(hashFromDeeplink('/evil')).toBe('');
  });
});

describe('notificationLabel / notificationCategoryFor (how it looks)', () => {
  it('labels a brief and gives it the Read button', () => {
    expect(notificationLabel(occ({ action_type: 'report' }))).toBe('Brief');
    expect(notificationCategoryFor(occ({ action_type: 'report' }))).toBe('brief');
  });
  it('labels a calendar reminder and lets it snooze', () => {
    expect(notificationLabel(occ({ kind: 'calendar' }))).toBe('Calendar');
    expect(notificationCategoryFor(occ({ kind: 'calendar' }))).toBe('event');
  });
  it('labels a standing schedule as a reminder', () => {
    expect(notificationLabel(occ({ kind: 'schedule' }))).toBe('Reminder');
    expect(notificationLabel(occ({}))).toBe('Reminder');
  });
});

describe('Phase 30.2 — pushed notifications and the habit "Done" button', () => {
  const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

  it('gives pushes the same buttons and label as the phone’s own copy, and nothing else any', () => {
    expect(pushPresentation('habit_nudge')).toEqual({ categoryId: 'habit', label: 'Habit' });
    expect(pushPresentation('reminder')).toEqual({ categoryId: 'event', label: 'Reminder' });
    for (const kind of ['schedule', 'schedule_result', 'pulse:email', 'assistant', '', null, undefined]) {
      expect(pushPresentation(kind)).toEqual({});
    }
    expect(NOTIFICATION_ACTIONS.done).toBe('done');
  });

  it('builds the Done route only from a well-formed id and date', () => {
    expect(habitDoneHash(ID, '2026-12-07')).toBe(`habits?done=${ID}&date=2026-12-07`);
    expect(habitDoneHash('not-an-id', '2026-12-07')).toBe('habits');
    expect(habitDoneHash(`${ID}&evil=1`, '2026-12-07')).toBe('habits');
    expect(habitDoneHash(ID, '7 Dec')).toBe('habits');
    expect(habitDoneHash(undefined, undefined)).toBe('habits');
    expect(habitDoneHash(42, '2026-12-07')).toBe('habits');
  });

  it('reads the request back on the web, rejecting anything malformed', () => {
    const query = habitDoneHash(ID, '2026-12-07').split('?')[1];
    expect(parseHabitDone(query)).toEqual({ habitId: ID, date: '2026-12-07' });
    expect(parseHabitDone(`habit=${ID}`)).toBeNull();
    expect(parseHabitDone(`done=${ID}`)).toBeNull();
    expect(parseHabitDone(`done=x&date=2026-12-07`)).toBeNull();
    expect(parseHabitDone('')).toBeNull();
  });

  it('a habit push tapped on its body still opens Habits', () => {
    expect(hashFromDeeplink('/habits')).toBe('habits');
  });
});

describe("ledger notification actions", () => {
  it("accepts only a UUID and supported action", async () => {
    const { ledgerReminderHash, parseLedgerReminder, pushPresentation } = await import("./notify");
    const id = "00000000-0000-4000-8000-000000000001";
    expect(parseLedgerReminder(ledgerReminderHash(id, "done").split("?")[1])).toEqual({
      jobId: id,
      action: "done",
    });
    expect(parseLedgerReminder("job=bad&action=done")).toBeNull();
    expect(ledgerReminderHash(id, "delete")).toBe("ledger");
    expect(pushPresentation("ledger_nudge")).toEqual({ categoryId: "ledger", label: "Ledger" });
  });
});

import {nativeOccurrencePlan} from './notify';
describe('native occurrence reconciliation',()=>{
  const now=Date.parse('2027-01-02T00:00:00Z');
  const at='2027-01-02T01:00:00Z';
  it('deduplicates stable IDs and rejects expired, unsupported and far-future jobs',()=>{
    const calendar=occ({id:'a',kind:'calendar',action_type:'notify',at});
    const report=occ({id:'b',kind:'schedule',action_type:'report',at});
    expect(nativeOccurrencePlan([calendar,calendar,report,
      occ({id:'c',kind:'schedule',action_type:'notify',at}),
      occ({id:'d',action_type:'email',at}),
      occ({id:'e',action_type:'chat_message',at}),
      {...calendar,id:'expired',at:'2027-01-01T00:00:00Z'},
      {...report,id:'outside',at:'2027-02-01T00:00:00Z'},null,{id:'bad'}],now).map(o=>o.id)).toEqual(['a','b']);
  });
});
