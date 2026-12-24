/**
 * The health episode data layer (migration 0040).
 *
 * Records are logged fast while unwell — only the symptom and its start date
 * are required — and filled in later, until 10 days after recovery. The
 * server is the authority on that window (`editable`, `editable_until`); a
 * late edit answers 403 and the list reloads so the card shows Locked.
 *
 * No documents or photos: nothing is uploaded or stored.
 */
import { useCallback, useEffect, useState } from 'react';
import type { HealthRecordInput, HealthRecordRow, HealthUpdateInput } from '@mypro/shared';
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
  recover: (id: string, date: string, latestId: string) => Promise<HealthRecordRow>;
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
  const recover: HealthState['recover'] = (id,date,latest) =>
    store(() => api.health.recover(id,date,latest));
  const removeUpdate: HealthState['removeUpdate'] = (id,updateId) =>
    store(() => api.health.removeUpdate(id,updateId));
  const remove = useCallback(async (id: string) => {
    await api.health.remove(id);
    setRecords(list => list.filter(r => r.id !== id));
  }, []);

  return { configured, loading, error, records, reload, save, continueEpisode, recover, removeUpdate, remove, clearError: () => setError(null) };
}
