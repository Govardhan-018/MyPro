import { describe, it, expect } from 'vitest';
import { kindOf, relativeTime, swipeThreshold } from './NotificationCard';

describe('notification cards', () => {
  it('a release past 90px — or 35% of a narrow card — marks read', () => {
    expect(swipeThreshold(400)).toBe(90);
    expect(swipeThreshold(200)).toBe(70);
  });

  it('times read naturally', () => {
    const now = Date.parse('2026-11-29T12:00:00Z');
    expect(relativeTime('2026-11-29T11:59:30Z', now)).toBe('Just now');
    expect(relativeTime('2026-11-29T11:45:00Z', now)).toBe('15m ago');
    expect(relativeTime('2026-11-29T09:00:00Z', now)).toBe('3h ago');
    expect(relativeTime('not a date', now)).toBe('');
  });

  it('kinds map to an icon family', () => {
    expect(kindOf('reminder').label).toBe('Reminder');
    expect(kindOf('pulse:email').label).toBe('Mail');
    expect(kindOf('pulse:silence').label).toBe('MyPro');
    expect(kindOf('pulse:morning').label).toBe('Brief');
    expect(kindOf('pulse:discovery').label).toBe('For you');
    expect(kindOf('pulse:interest').label).toBe('Following');
    expect(kindOf(null).label).toBe('Notification');
  });
});
