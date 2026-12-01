/**
 * A tiny in-memory stand-in for the PostgREST query builder, enough for the
 * service tests: select/insert/upsert/update/delete with eq/in filters and
 * single/maybeSingle. Not a database — just what the services call.
 */
export type Row = Record<string, unknown>;

export function fakeDb(tables: Record<string, Row[]>) {
  let seq = 0;
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
    let payload: Row | Row[] | null = null;
    let single = false;
    let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
    const rows = () => (tables[table] ??= []);
    // Embedded child tables, as PostgREST's `select('*, child(*)')` returns them.
    const withChildren = (r: Row) => {
      if (table === 'habits') {
        return { ...r, habit_days: (tables.habit_days ?? []).filter((d) => d.habit_id === r.id) };
      }
      if (table === 'health_records') {
        const of = (t: string) => (tables[t] ?? []).filter((d) => d.health_record_id === r.id);
        return { ...r, health_symptoms: of('health_symptoms'), health_medications: of('health_medications') };
      }
      return { ...r };
    };

    const exec = () => {
      const match = (r: Row) => filters.every((f) => f(r));
      if (op === 'insert' || op === 'upsert') {
        const list = Array.isArray(payload) ? payload : [payload as Row];
        const out: Row[] = [];
        for (const p of list) {
          if (op === 'upsert' && upsertOpts.onConflict) {
            const keys = upsertOpts.onConflict.split(',');
            const hit = rows().find((r) => keys.every((k) => r[k] === p[k]));
            if (hit) {
              if (!upsertOpts.ignoreDuplicates) Object.assign(hit, p);
              continue;
            }
          }
          if (op === 'upsert' && table === 'habit_insights') {
            const hit = rows().find((r) => r.habit_id === p.habit_id);
            if (hit) {
              Object.assign(hit, p);
              continue;
            }
          }
          const row = { id: p.id ?? `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, archived: false, sort_order: 0, created_at: 'x', ...p };
          rows().push(row);
          out.push(row);
        }
        return { data: single ? out[0] ?? null : out, error: null };
      }
      if (op === 'update') {
        rows().filter(match).forEach((r) => Object.assign(r, payload));
        return { data: null, error: null };
      }
      if (op === 'delete') {
        tables[table] = rows().filter((r) => !match(r));
        return { data: null, error: null };
      }
      const found = rows().filter(match).map(withChildren);
      return { data: single ? found[0] ?? null : found, error: null };
    };

    const b: Record<string, unknown> = {
      select: () => b,
      insert: (p: Row | Row[]) => ((op = 'insert'), (payload = p), b),
      upsert: (p: Row, o: typeof upsertOpts = {}) => ((op = 'upsert'), (payload = p), (upsertOpts = o), b),
      update: (p: Row) => ((op = 'update'), (payload = p), b),
      delete: () => ((op = 'delete'), b),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b),
      order: () => b,
      range: () => b,
      single: () => ((single = true), b),
      maybeSingle: () => ((single = true), b),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(exec()).then(res, rej),
    };
    return b;
  };
  return { from };
}

