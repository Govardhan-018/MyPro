import { describe, it, expect } from 'vitest';
import { ReaderController, ReaderService, SESSIONS_LIMIT, sessionsWindow } from '../src/library/reader.module';

/** Phase 14.4 — the read behind the Library's reading stats. */

function recordingDb(rows: Record<string, unknown>[]) {
  const calls: [string, ...unknown[]][] = [];
  const builder = {
    select: (cols: string) => (calls.push(['select', cols]), builder),
    gte: (col: string, v: string) => (calls.push(['gte', col, v]), builder),
    order: (col: string, o: unknown) => (calls.push(['order', col, o]), builder),
    limit: async (n: number) => (calls.push(['limit', n]), { data: rows, error: null }),
  };
  return { db: { from: (t: string) => (calls.push(['from', t]), builder) }, calls };
}

describe('sessionsWindow', () => {
  it('defaults to 120 days and accepts 1–400', () => {
    expect(sessionsWindow.parse(undefined)).toBe(120);
    expect(sessionsWindow.parse('30')).toBe(30);
    expect(sessionsWindow.safeParse('0').success).toBe(false);
    expect(sessionsWindow.safeParse('401').success).toBe(false);
    expect(sessionsWindow.safeParse('abc').success).toBe(false);
    expect(sessionsWindow.safeParse('2.5').success).toBe(false);
  });
});

describe('ReaderService.recentSessions', () => {
  it('reads only your recent sessions, oldest first, bounded', async () => {
    const { db, calls } = recordingDb([{ id: 's1' }]);
    const service = new ReaderService({ forUser: () => db } as never);
    const rows = await service.recentSessions(
      { id: 'u', token: 't' } as never,
      7,
      new Date('2026-12-08T00:00:00Z'),
    );
    expect(rows).toEqual([{ id: 's1' }]);
    expect(calls).toContainEqual(['from', 'reading_sessions']);
    expect(calls).toContainEqual(['gte', 'started_at', '2026-12-01T00:00:00.000Z']);
    expect(calls).toContainEqual(['order', 'started_at', { ascending: true }]);
    expect(calls).toContainEqual(['limit', SESSIONS_LIMIT]);
  });
});

describe('GET /reading/sessions', () => {
  it('rejects a bad window with a 400 instead of querying', () => {
    let queried = false;
    const controller = new ReaderController({
      recentSessions: async () => ((queried = true), []),
    } as never);
    let status = 0;
    try {
      controller.readingSessions({} as never, '9999');
    } catch (err) {
      status = (err as { getStatus(): number }).getStatus();
    }
    expect(status).toBe(400);
    expect(queried).toBe(false);
  });

  it('passes the default window through', async () => {
    let seen = 0;
    const controller = new ReaderController({
      recentSessions: async (_u: unknown, d: number) => ((seen = d), []),
    } as never);
    await controller.readingSessions({} as never, undefined);
    expect(seen).toBe(120);
  });
});

describe('listening sessions (week/month "Listened")', () => {
  it('reads only your recent listening, oldest first, bounded', async () => {
    const { db, calls } = recordingDb([{ id: 'l1' }]);
    const service = new ReaderService({ forUser: () => db } as never);
    const rows = await service.recentListening(
      { id: 'u', token: 't' } as never,
      7,
      new Date('2026-12-08T00:00:00Z'),
    );
    expect(rows).toEqual([{ id: 'l1' }]);
    expect(calls).toContainEqual(['from', 'listening_sessions']);
    expect(calls).toContainEqual(['select', 'id, library_item_id, started_at, ended_at, start_seconds, end_seconds, playback_source, playback_source_id']);
    expect(calls).toContainEqual(['gte', 'started_at', '2026-12-01T00:00:00.000Z']);
    expect(calls).toContainEqual(['limit', SESSIONS_LIMIT]);
  });

  it('GET /listening/sessions rejects a bad window and defaults to 120', async () => {
    let seen = 0;
    const controller = new ReaderController({
      recentListening: async (_u: unknown, d: number) => ((seen = d), []),
    } as never);
    let status = 0;
    try {
      controller.listeningSessions({} as never, '0');
    } catch (err) {
      status = (err as { getStatus(): number }).getStatus();
    }
    expect(status).toBe(400);
    expect(seen).toBe(0);
    await controller.listeningSessions({} as never, undefined);
    expect(seen).toBe(120);
  });
});
