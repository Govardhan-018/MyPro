import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { RevisionService } from '../src/assistant/revision.service';
import { REVISION_FORMAT_VERSION } from '../src/assistant/revision-composer';
import type { SupabaseService } from '../src/common/supabase.service';
import type { LlmService } from '../src/llm/llm.service';

vi.mock('../src/config/env', () => ({ env: () => ({ REVISION_CONCURRENCY: 2 }) }));

const user = { id: 'user1', token: 'fixture' };
const itemId = 'book1';
const fingerprint = 'source-v1';
const snapshot = {
  itemId, type: 'book', title: 'Test Book', creator: null, position: 12,
  contentVersion: 'v1', pdfPath: null, annotations: [], bookmarks: [],
  state: { annotations: {}, bookmarks: {}, contentVersion: 'v1' }, fingerprint,
};
const prose = 'The source explains how choosing priorities thoughtfully can help readers focus their effort on meaningful work. This is the complete saved reading note.';
const answer = '<section>' + prose + '</section><continuity>Choosing priorities.</continuity>';

function fixture(initial: Record<string, unknown> = {}, options: {failPromotion?: boolean} = {}) {
  let failPromotion = Boolean(options.failPromotion);
  let row: Record<string, unknown> = {
    id: 'revision1', library_item_id: itemId, source_type: 'book', content: '',
    source_fingerprint: null, processed_state: {}, processed_position: 0,
    revision_version: 0, generation_status: 'idle', generation_started_at: null,
    pending_fingerprint: null, last_error: null, last_successful_update_at: null,
    ...initial,
  };
  const rpc = vi.fn(async () => {
    if (row.generation_status === 'generating' && Date.now() - Date.parse(String(row.generation_started_at)) < 600000) {
      return { data: false, error: null };
    }
    row = { ...row, generation_status: 'generating', generation_started_at: new Date().toISOString(), pending_fingerprint: fingerprint, last_error: null };
    return { data: true, error: null };
  });
  const db = {
    rpc,
    from: () => ({
      update: (patch: Record<string, unknown>) => {
        const conditions: Record<string, unknown> = {};
        const apply = () => {
          const matches = Object.entries(conditions).every(([key, value]) => row[key] === value);
          if (matches && patch.generation_status === 'complete' && failPromotion) {
            failPromotion = false; return {data:null,error:{message:'database save failed'}};
          }
          if (matches) row = { ...row, ...patch };
          return { data: matches ? { id: row.id } : null, error: null };
        };
        const query = {
          eq: (key: string, value: unknown) => { conditions[key] = value; return query; },
          select: () => query,
          maybeSingle: async () => apply(),
          then: (resolve: (value: unknown) => unknown) => Promise.resolve(apply()).then(resolve),
        };
        return query;
      },
    }),
  };
  const service = new RevisionService({ forUser: () => db } as unknown as SupabaseService, {} as LlmService);
  const internal = service as unknown as {
    snapshot: () => Promise<typeof snapshot>;
    revisionRow: () => Promise<Record<string, unknown>>;
    units: () => Promise<{ label: string; text: string; priority: number }[]>;
    revisionModelCall: () => Promise<string>;
  };
  vi.spyOn(internal, 'snapshot').mockResolvedValue(snapshot);
  vi.spyOn(internal, 'revisionRow').mockImplementation(async () => structuredClone(row));
  const units = vi.spyOn(internal, 'units').mockResolvedValue([{ label: 'Page 12', text: 'Focus on meaningful work.', priority: 2 }]);
  const model = vi.spyOn(internal, 'revisionModelCall');
  return { service, model, rpc, units, row: () => row };
}

describe('revision generation acknowledgement and recovery', () => {
  it('returns while the model is still pending, deduplicates and saves after its completion', async () => {
    const { service, model, rpc } = fixture();
    let resolve!: (text: string) => void;
    model.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
    const accepted = service.generate(user, itemId);
    expect(service.generate(user, itemId, true)).toBe(accepted);
    expect(await accepted).toMatchObject({ generating: true, revision: null });
    expect(await service.status(user, itemId)).toMatchObject({ generating: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1));
    resolve(answer);
    await vi.waitFor(async () => expect(await service.status(user, itemId)).toMatchObject({
      generating: false, revision: { content: prose, version: 1, status: 'complete' },
    }));
  });

  it('reports a failed model without a lost promise or lost saved note and supports a retry', async () => {
    const { service, model } = fixture({
      content: 'Previous saved note', revision_version: 1, source_fingerprint: fingerprint,
      generation_status: 'complete', processed_state: snapshot.state, processed_position: 12, format_version: REVISION_FORMAT_VERSION,
    });
    model.mockRejectedValue(new Error('Forced model failure'));
    expect(await service.generate(user, itemId, true)).toMatchObject({ generating: true, revision: { content: 'Previous saved note' } });
    await vi.waitFor(async () => expect(await service.status(user, itemId)).toMatchObject({
      generating: false, generation_error: expect.any(String), revision: { content: 'Previous saved note', status: 'failed' },
    }));
    model.mockResolvedValue(answer);
    expect(await service.generate(user, itemId)).toMatchObject({ generating: true });
    await vi.waitFor(async () => expect(await service.status(user, itemId)).toMatchObject({
      generating: false, generation_error: null, revision: { content: prose, version: 2 },
    }));
  });

  it('does not regenerate automatically without changes; force reuses prior note', async () => {
    const { service, model, rpc, units } = fixture({
      content: 'Previous saved note', revision_version: 1, source_fingerprint: fingerprint,
      generation_status: 'complete', processed_state: snapshot.state, processed_position: 12, format_version: REVISION_FORMAT_VERSION,
    });
    expect(await service.generate(user,itemId)).toMatchObject({generating:false});
    expect(rpc).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    model.mockResolvedValue(answer);
    await service.generate(user,itemId,true);
    await vi.waitFor(() => expect(units).toHaveBeenCalledWith(user, snapshot, expect.any(Object), false));
    await vi.waitFor(async () => expect(await service.status(user,itemId)).toMatchObject({generating:false,revision:{version:2}}));
  });

  it('keeps the old note on failed promotion and resumes saving without repeating AI calls', async () => {
    const { service, model, row } = fixture({
      content: 'Previous saved note', revision_version: 1, source_fingerprint: fingerprint,
      generation_status: 'complete', processed_state: snapshot.state, processed_position: 12, format_version: REVISION_FORMAT_VERSION,
    }, {failPromotion:true});
    model.mockResolvedValue(answer);
    await service.generate(user,itemId,true);
    await vi.waitFor(() => expect(row().generation_status).toBe('failed'));
    expect(row().content).toBe('Previous saved note');
    expect(model).toHaveBeenCalledTimes(1);
    await service.generate(user,itemId);
    await vi.waitFor(() => expect(row().generation_status).toBe('complete'));
    expect(row().content).toBe(prose);
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('refreshes the durable lease while the client is gone and a model is slow', async () => {
    vi.useFakeTimers();
    try {
      const {service,model,row} = fixture();
      let finish!: (text:string)=>void;
      model.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
      await service.generate(user,itemId);
      await vi.waitFor(()=>expect(model).toHaveBeenCalledTimes(1));
      const initialLease=Date.parse(String(row().generation_started_at));
      // No status request from the app during this period.
      await vi.advanceTimersByTimeAsync(26_000);
      expect(Date.parse(String(row().generation_started_at))).toBeGreaterThan(initialLease);
      finish(answer);
      await vi.waitFor(()=>expect(row().generation_status).toBe('complete'));
      expect(row().content).toBe(prose);
    } finally {vi.useRealTimers();}
  });

  it('surfaces an expired job after an agent restart and allows it to be claimed again', async () => {
    const { service, model } = fixture({
      generation_status: 'generating', generation_started_at: new Date(Date.now() - 125000).toISOString(),
      pending_fingerprint: fingerprint,
    });
    expect(await service.status(user, itemId)).toMatchObject({ generating: false, generation_error: expect.stringContaining('interrupted') });
    model.mockResolvedValue(answer);
    expect(await service.generate(user, itemId)).toMatchObject({ generating: true });
    await vi.waitFor(async () => expect(await service.status(user, itemId)).toMatchObject({
      revision: { content: prose }, generating: false,
    }));
  });
});
