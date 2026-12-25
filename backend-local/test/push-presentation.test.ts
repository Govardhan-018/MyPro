import { afterEach, describe, expect, it, vi } from 'vitest';
import { PushService, pushPresentation } from '../src/notifications/push.service';

/**
 * Phase 30.2 — a push from the laptop carries the same buttons and header
 * label as the phone's own armed copy, and a habit nudge carries what its
 * "Done" button needs. Pinned here because this package keeps its own copy
 * of the shared `pushPresentation` table.
 */

const TOKEN = 'ExponentPushToken[abc123]';

/** Just enough of the admin client for `send()`: one Android device. */
function fakeSupabase() {
  const result = (data: unknown) => ({ data, error: null });
  const admin = {
    from(table: string) {
      if (table === 'notifications') {
        return {
          insert: () => ({ select: () => ({ single: async () => result({ id: 'n-1' }) }) }),
          update: () => ({ eq: async () => result(null) }),
        };
      }
      if (table === 'device_tokens') {
        return {
          select: () => ({
            eq: async () => result([{ id: 'd-1', channel_type: 'fcm', token: TOKEN, armed_at: null }]),
          }),
        };
      }
      if (table === 'notification_channels') {
        return { select: () => ({ eq: async () => result([]) }) };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { admin } as never;
}

/** Send through the real service and return what went to Expo's gateway. */
async function sentBody(payload: Parameters<PushService['send']>[1]) {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ data: { status: 'ok' } }) };
    }),
  );
  const gateway=new PushService(fakeSupabase()) as unknown as {sendExpoPush(d:unknown,id:string,p:typeof payload):Promise<boolean>};
  expect(await gateway.sendExpoPush({id:'d-1',channel_type:'fcm',token:TOKEN},'n-1',payload)).toBe(true);
  expect(bodies).toHaveLength(1);
  return bodies[0];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pushPresentation (mirror of shared/src/notify.ts)', () => {
  it('only reminders and habit nudges get buttons', () => {
    expect(pushPresentation('ledger_nudge')).toEqual({ categoryId: 'ledger', subtitle: 'Ledger' });
    expect(pushPresentation('habit_nudge')).toEqual({ categoryId: 'habit', subtitle: 'Habit' });
    expect(pushPresentation('reminder')).toEqual({ categoryId: 'event', subtitle: 'Reminder' });
    for (const kind of ['schedule', 'schedule_result', 'pulse:email', 'brief', undefined, null]) {
      expect(pushPresentation(kind)).toEqual({});
    }
  });
});

describe('what a push carries to the phone', () => {
  it('a habit nudge: Done/Open buttons, the label, and the habit and day', async () => {
    const body = await sentBody({
      title: 'Habit nudge: Time for Read',
      body: '3 days in a row. Keep it going.',
      deeplink: '/habits',
      kind: 'habit_nudge',
      data: { habit_id: 'h-1', date: '2026-12-07' },
    });
    expect(body).toMatchObject({
      to: TOKEN,
      channelId: 'reminders',
      categoryId: 'habit',
      subtitle: 'Habit',
      data: { id: 'n-1', deeplink: '/habits', kind: 'habit_nudge', habit_id: 'h-1', date: '2026-12-07' },
    });
  });

  it('a reminder gets Snooze/Open, like the copy the phone arms itself', async () => {
    const body = await sentBody({ title: 'Stand-up', kind: 'reminder', deeplink: '/schedules' });
    expect(body).toMatchObject({ categoryId: 'event', subtitle: 'Reminder' });
  });

  it('everything else is unchanged: no buttons, no label', async () => {
    const body = await sentBody({ title: 'MyPro', body: 'hi', kind: 'schedule', deeplink: '/assistant' });
    expect(body).not.toHaveProperty('categoryId');
    expect(body).not.toHaveProperty('subtitle');
    expect(body.data).toEqual({ id: 'n-1', deeplink: '/assistant', kind: 'schedule' });
  });

  it('extra data can never overwrite the notification’s own id, route or kind', async () => {
    const body = await sentBody({
      title: 't',
      kind: 'habit_nudge',
      deeplink: '/habits',
      data: { id: 'spoof', deeplink: '/settings', kind: 'reminder' },
    });
    expect(body.data).toMatchObject({ id: 'n-1', deeplink: '/habits', kind: 'habit_nudge' });
  });
});
