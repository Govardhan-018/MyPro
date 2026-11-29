import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { patchOf } from '../src/common/zod-patch';

/**
 * zod 4 applies `.default()` inside `.partial()`, so a PATCH built that way
 * fills every omitted field with its default and overwrites stored values.
 * `patchOf` must return only what was sent.
 */
const createTask = z.object({
  title: z.string().min(1),
  notes: z.string().optional(),
  status: z.enum(['open', 'done', 'dropped']).default('open'),
  priority: z.number().int().default(0),
  tags: z.array(z.string()).default([]),
});

describe('patchOf', () => {
  it('returns only the fields the client sent — no defaults', () => {
    expect(patchOf(createTask).parse({ title: 'Renamed' })).toEqual({ title: 'Renamed' });
    expect(patchOf(createTask).parse({})).toEqual({});
  });

  it('this is exactly what .partial() gets wrong under zod 4', () => {
    expect(createTask.partial().parse({ title: 'Renamed' })).toMatchObject({ status: 'open', priority: 0 });
  });

  it('still validates what was sent', () => {
    expect(() => patchOf(createTask).parse({ status: 'archived' })).toThrow();
    expect(() => patchOf(createTask).parse({ title: '' })).toThrow();
    expect(patchOf(createTask).parse({ status: 'done' })).toEqual({ status: 'done' });
  });

  it('composes with omit and extend', () => {
    const p = patchOf(createTask).omit({ tags: true }).extend({ position_at: z.string().optional() });
    expect(p.parse({ priority: 2, position_at: 'x' })).toEqual({ priority: 2, position_at: 'x' });
  });
});
