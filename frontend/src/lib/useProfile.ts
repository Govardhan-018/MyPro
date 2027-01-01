import {readSnapshotFirst, onOfflineResume, offlineOwner, putSnapshot} from './offlineStore';
/**
 * Your profile row (`/me`): display name, timezone, locale and whether Color
 * Mode is on. The row is created on first read by the API, so there is no
 * separate "set up your profile" step.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { isApiConfigured } from './env';

export interface Profile {
  display_name: string;
  timezone: string;
  locale: string;
  color_mode: boolean;
}

const EMPTY: Profile = { display_name: '', timezone: '', locale: '', color_mode: false };

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function toProfile(row: Record<string, unknown>): Profile {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    display_name: str(row.display_name),
    timezone: str(row.timezone) || browserTimezone(),
    locale: str(row.locale),
    color_mode: Boolean(row.color_mode),
  };
}

export interface ProfileState {
  savedAt?: string | null;
  profile: Profile;
  loading: boolean;
  saving: boolean;
  error: string | null;
  /** True once the server's copy has been read at least once. */
  loaded: boolean;
  save: (patch: Partial<Profile>) => Promise<void>;
}

export function useProfile(enabled: boolean, ownerId: string | null = null): ProfileState {
  const active = isApiConfigured && enabled;
  const [profile, setProfile] = useState<Profile>(EMPTY);
  const [stateOwner, setStateOwner] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(active);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      setStateOwner(null); setProfile(EMPTY); setLoaded(false); setSavedAt(null);
      setLoading(false);
      return;
    }
    let alive = true;
    readSnapshotFirst("profile", async () => toProfile(await api.profile.get()), ({value,savedAt}) => {
        if (!alive) return;
        setProfile(value); setStateOwner(ownerId); setLoaded(true); setSavedAt(savedAt); setLoading(false);
      })
      .then((row) => {
        if (!alive) return;
        setProfile(row); setStateOwner(ownerId);
        setLoaded(true); setSavedAt(null); setError(null);
      })
      .catch((caught) => {
        if (!alive) return;
        setError(caught instanceof ApiError ? caught.message : 'Could not load your profile.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    const stop = onOfflineResume(() => setRefresh(n=>n+1));
    return () => {
      alive = false; stop();
    };
  }, [active, ownerId, refresh]);

  const save = useCallback(
    async (patch: Partial<Profile>) => {
      if (!active || offlineOwner() !== ownerId) throw new Error("Sign in to save account settings.");
      setSaving(true);
      setError(null);
      try {
        const result = await api.profile.update(patch as Record<string, unknown>);
        if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Profile save could not be confirmed");
        const value = toProfile(result as Record<string, unknown>);
        if (offlineOwner() !== ownerId) throw new Error("Account changed");
        setProfile(value); setStateOwner(ownerId); setSavedAt(null);
        await putSnapshot("profile", value).catch(() => undefined);
      } catch (caught) {
        setError(caught instanceof ApiError ? caught.message : 'Could not save that.');
        throw caught;
      } finally {
        setSaving(false);
      }
    },
    [active, ownerId],
  );

  const sameOwner = active && stateOwner === ownerId;
  return { profile: sameOwner ? profile : EMPTY, loading, saving, error, loaded: sameOwner && loaded, savedAt: sameOwner ? savedAt : null, save };
}
