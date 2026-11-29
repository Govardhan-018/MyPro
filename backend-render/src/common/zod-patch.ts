import { z } from 'zod';

/**
 * The PATCH form of a create schema: every field optional, and **no
 * defaults**.
 *
 * Why not `.partial()`: in zod 4, `.default()` still fires inside an optional
 * field, so `create.partial().parse({ title: 'x' })` comes back with every
 * defaulted field filled in — `status: 'open'`, `interest_level: 3`,
 * `active: true` — and a PATCH meant to rename a task would reset everything
 * else about it. A PATCH must carry only what the client sent.
 */
export function patchOf<T extends z.ZodObject>(schema: T): ReturnType<T['partial']> {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
    let inner: z.ZodType = field;
    // Peel defaults (possibly nested under optional/nullable wrappers' siblings).
    while (inner instanceof z.ZodDefault || inner instanceof z.ZodPrefault) {
      inner = inner.unwrap() as z.ZodType;
    }
    shape[key] = inner.optional();
  }
  return z.object(shape) as unknown as ReturnType<T['partial']>;
}
