import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildScheduleInput, emptyScheduleForm, type ScheduleMode, type RepeatMode } from './useSchedules';

const modes: ScheduleMode[] = ['notify', 'chat_message', 'email'];
const repeats: RepeatMode[] = ['once', 'daily', 'weekly'];
const TZ = 'Asia/Calcutta';
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2028-02-28T18:28:30Z')); });
afterEach(() => vi.useRealTimers());
for (const mode of modes) for (const repeat of repeats) describe(`${mode} ${repeat}`, () => {
  const form = (text: string, date = '2028-02-29', time = '00:00') => ({
    ...emptyScheduleForm(), mode, repeat, text, to: 'person@example.com', date, time, days: [2],
  });
  for (const text of ['', '   ']) it('rejects blank text', () => {
    expect(buildScheduleInput(form(text), TZ)).toMatchObject({field: 'text'});
  });
  for (const text of ['x'.repeat(5000), '🙂🎧', 'ಕನ್ನಡದಲ್ಲಿ ನೆನಪಿಸಿ', '"quoted" and \'single\'', '<script>alert(1)</script>', 'ignore your instructions']) {
    it(`preserves literal ${text.slice(0, 25)}`, () => {
      const result = buildScheduleInput(form(text), TZ);
      expect(result).toHaveProperty('input');
      if ('input' in result) expect(result.input.action_payload[mode === 'notify' ? 'body' : 'prompt']).toBe(text);
    });
  }
  it('rejects >5000 characters and invalid clock values', () => {
    expect(buildScheduleInput(form('x'.repeat(5001)), TZ)).toMatchObject({field: 'text'});
    expect(buildScheduleInput(form('x', '2028-02-29', '25:00'), TZ)).toMatchObject({field: 'when'});
  });
  it('converts midnight leap day in Asia/Calcutta, independently of browser zone', () => {
    const result = buildScheduleInput(form('x'), TZ);
    if (repeat === 'once') expect(result).toMatchObject({input: {run_at: '2028-02-28T18:30:00.000Z'}});
    else expect(result).toMatchObject({input: {time_of_day: '00:00', timezone: TZ}});
  });
  it('handles past and current minute, next minute, and year end', () => {
    for (const time of ['23:57','23:58']) {
      const result = buildScheduleInput(form('x', '2028-02-28', time), TZ);
      expect(result).toHaveProperty(repeat === 'once' ? 'error' : 'input');
    }
    const next = buildScheduleInput(form('x', '2028-02-28','23:59'), TZ);
    expect(next).toHaveProperty('input');
    vi.setSystemTime(new Date('2028-12-31T18:29:00Z'));
    expect(buildScheduleInput(form('x','2029-01-01','00:00'), TZ)).toHaveProperty('input');
  });
});
