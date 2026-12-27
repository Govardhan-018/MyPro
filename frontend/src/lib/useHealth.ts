/** Health episode data layer. Failed mutations leave the local record intact. */
import { useCallback, useEffect, useState } from 'react';
import type { HealthRecordInput, HealthRecordRow, HealthUpdateInput, HealthTrashRow } from '@mypro/shared';
import { api, ApiError } from './api';
import { isApiConfigured } from './env';

export interface HealthState {
  configured: boolean;
  loading: boolean;
  error: string | null;
  records: HealthRecordRow[];
  reload: () => Promise<void>;
  /** Create (no id) or edit (id). Throws with the server's message. */
  save: (input: HealthRecordInput | (Partial<HealthRecordInput> & { update_id?: string; expected_update_id?: string }), id?: string) => Promise<HealthRecordRow>;
  continueEpisode: (id: string, input: HealthUpdateInput) => Promise<HealthRecordRow>;
  recover: (id: string, date: string, latestId: string, note?: string | null, revision?: number) => Promise<HealthRecordRow>;
  reopen: (id:string, revision?:number) => Promise<HealthRecordRow>;
  editEpisode: (id:string, input:{title:string; started_on:string; expected_revision?:number}) => Promise<HealthRecordRow>;
  trash: () => Promise<HealthTrashRow[]>;
  restore: (id:string) => Promise<HealthRecordRow>;
  restoreUpdate: (id:string, updateId:string) => Promise<HealthRecordRow>;
  removeUpdate: (id: string, updateId: string) => Promise<HealthRecordRow>;
  remove: (id: string) => Promise<void>;
  clearError: () => void;
}

const message = (err: unknown) =>
  err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong';

export function useHealth(): HealthState {
  const configured = isApiConfigured;
  const [records, setRecords] = useState<HealthRecordRow[]>([]);
  const [loading, setLoading] = useState(configured);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!configured) return;
    try {
      setRecords(await api.health.records());
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setLoading(false);
    }
  }, [configured]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const store = useCallback(async (request: () => Promise<HealthRecordRow>) => {
    try {
      const row = await request();
      setRecords(list => list.some(r => r.id === row.id)
        ? list.map(r => r.id === row.id ? row : r) : [row, ...list]);
      return row;
    } catch (err) {
      if (err instanceof ApiError && [403, 409].includes(err.status)) void reload();
      throw err;
    }
  }, [reload]);

  const save: HealthState['save'] = (input, id) =>
    store(() => id ? api.health.update(id, input) : api.health.create(input));
  const continueEpisode: HealthState['continueEpisode'] = (id,input) =>
    store(() => api.health.continue(id,input));
  const recover: HealthState['recover'] = (id,date,latest,note,revision) =>
    store(() => api.health.recover(id,date,latest,note,revision));
  const removeUpdate: HealthState['removeUpdate'] = (id,updateId) =>
    store(() => api.health.removeUpdate(id,updateId));
  const remove = useCallback(async (id: string) => {
    await api.health.remove(id);
    setRecords(list => list.filter(r => r.id !== id));
  }, []);

  return { configured, loading, error, records, reload, save, continueEpisode, recover,
    reopen: (id,revision)=>store(()=>api.health.reopen(id,revision)),
    editEpisode: (id,input)=>store(()=>api.health.editEpisode(id,input)),
    trash: api.health.trash,
    restore: id=>store(()=>api.health.restore(id)),
    restoreUpdate: (id,updateId)=>store(()=>api.health.restoreUpdate(id,updateId)),
    removeUpdate, remove, clearError: () => setError(null) };
}
