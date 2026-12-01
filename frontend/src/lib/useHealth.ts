/**
 * The health data layer (migration 0030).
 *
 * Records are logged fast while unwell — only the symptom and its start date
 * are required — and filled in later, within 10 days of the last edit. The
 * server is the authority on that window (`editable`, `editable_until`); a
 * late edit answers 403 and the list reloads so the card shows Locked.
 *
 * No documents or photos: nothing is uploaded or stored.
 */
import { useCallback, useEffect, useState } from 'react';
import type { HealthRecordInput, HealthRecordRow } from '@mypro/shared';
import { api, ApiError } from './api';
import { isApiConfigured } from './env';

export interface HealthState {
  configured: boolean;
  loading: boolean;
  error: string | null;
  records: HealthRecordRow[];
  reload: () => Promise<void>;
  /** Create (no id) or edit (id). Throws with the server's message. */
  save: (input: HealthRecordInput, id?: string) => Promise<HealthRecordRow>;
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

  const save = useCallback(
    async (input: HealthRecordInput, id?: string) => {
      try {
        const row = id ? await api.health.update(id, input) : await api.health.create(input);
        setRecords((list) => (id ? list.map((r) => (r.id === id ? row : r)) : [row, ...list]));
        return row;
      } catch (err) {
        // The window closed while the form was open: show it as Locked.
        if (err instanceof ApiError && err.status === 403) void reload();
        throw err;
      }
    },
    [reload],
  );

  const remove = useCallback(async (id: string) => {
    await api.health.remove(id);
    setRecords((list) =>
      list
        .filter((r) => r.id !== id)
        // The database unlinks continuations of a deleted record; mirror it.
        .map((r) => (r.parent_record_id === id ? { ...r, parent_record_id: null } : r)),
    );
  }, []);

  return { configured, loading, error, records, reload, save, remove, clearError: () => setError(null) };
}
