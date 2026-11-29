import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../common/supabase.service';
import { env } from '../config/env';
import type { ProviderKind } from './provider.types';

/**
 * The research cache and the usage ledger.
 *
 * Why cache at all: free tiers are measured in requests per day, the same
 * question gets asked twice (once by the user, once by the Pulse), and a
 * cached answer costs nothing and arrives instantly. Why record usage: when a
 * provider starts failing or a quota runs out, the only way to know is to have
 * been counting.
 *
 * Both tables are **service-role only** — RLS is on with no policies, so a
 * user's JWT can read neither. The cache holds public web content keyed by
 * query, and this is a single-person system, but the queries themselves are
 * personal, so nothing hands them back out through the API.
 *
 * Every method swallows its own failures. A cache that is down must degrade to
 * a cache miss, never to a failed answer.
 *
 * Two levels. An in-process map (`SEARCH_CACHE_TTL_SECONDS`, 15 min by
 * default) answers repeats without a database round trip — the burst when a
 * cold Render instance wakes into several questions at once, or the Pulse and
 * a chat turn asking the same thing minutes apart. Behind it, the Supabase
 * table keeps answers for hours and survives restarts.
 */

/** Entries held in memory. Payloads are small JSON; this is a few MB at most. */
const L1_MAX_ENTRIES = 300;

export interface UsageRecord {
  provider: string;
  kind: ProviderKind;
  ok: boolean;
  durationMs: number;
  /** True when the answer came from the cache and no provider was called. */
  cached?: boolean;
  error?: string;
  userId?: string;
}

@Injectable()
export class ResearchCacheService {
  private readonly logger = new Logger(ResearchCacheService.name);

  /** cacheKey → payload and when it stops being served. Insertion-ordered. */
  private readonly l1 = new Map<string, { expires: number; payload: unknown }>();

  constructor(private readonly supabase: SupabaseService) {}

  /**
   * A stable key for a request.
   *
   * Content-addressed so the same question always lands on the same row
   * whichever provider answers it: a cached Tavily result is still the answer
   * to the question when Brave is next in the chain. Values are normalised
   * (trimmed, lowercased, key-sorted) so trivial differences do not miss.
   */
  key(kind: ProviderKind, parts: Record<string, unknown>): string {
    const normalised = Object.keys(parts)
      .sort()
      .map((k) => {
        const value = parts[k];
        if (value === undefined || value === null || value === '') return '';
        const text = typeof value === 'string' ? value.trim().toLowerCase() : String(value);
        return `${k}=${text}`;
      })
      .filter(Boolean)
      .join('&');

    return createHash('sha256').update(`${kind}:${normalised}`).digest('hex');
  }

  /** The cached payload, or null on a miss, an expiry or any failure. */
  async get<T>(cacheKey: string): Promise<T | null> {
    const hot = this.l1.get(cacheKey);
    if (hot) {
      if (hot.expires > Date.now()) return hot.payload as T;
      this.l1.delete(cacheKey);
    }

    if (env().RESEARCH_CACHE_TTL_MINUTES <= 0) return null;
    try {
      const { data, error } = await this.supabase.admin
        .from('research_cache')
        .select('payload, expires_at')
        .eq('cache_key', cacheKey)
        .maybeSingle();

      if (error || !data) return null;
      const row = data as { payload: unknown; expires_at: string };
      const expires = Date.parse(row.expires_at);
      if (expires <= Date.now()) return null;

      this.remember(cacheKey, row.payload, expires);
      return row.payload as T;
    } catch (err) {
      this.logger.debug(`cache read failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Store a payload. `ttlMinutes` defaults to the configured TTL. */
  async put(params: {
    cacheKey: string;
    kind: ProviderKind;
    provider: string;
    payload: unknown;
    ttlMinutes?: number;
  }): Promise<void> {
    const ttl = params.ttlMinutes ?? env().RESEARCH_CACHE_TTL_MINUTES;
    if (ttl <= 0) return;

    this.remember(params.cacheKey, params.payload, Date.now() + ttl * 60_000);

    try {
      await this.supabase.admin.from('research_cache').upsert(
        {
          cache_key: params.cacheKey,
          kind: params.kind,
          provider: params.provider,
          payload: params.payload as Record<string, unknown>,
          expires_at: new Date(Date.now() + ttl * 60_000).toISOString(),
          created_at: new Date().toISOString(),
        },
        { onConflict: 'cache_key' },
      );
    } catch (err) {
      this.logger.debug(`cache write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Hold a payload in memory for the shorter of the L1 TTL and its own. */
  private remember(cacheKey: string, payload: unknown, expires: number): void {
    const l1Ms = env().SEARCH_CACHE_TTL_SECONDS * 1_000;
    if (l1Ms <= 0) return;
    this.l1.delete(cacheKey);
    this.l1.set(cacheKey, { payload, expires: Math.min(expires, Date.now() + l1Ms) });
    while (this.l1.size > L1_MAX_ENTRIES) {
      const oldest = this.l1.keys().next().value;
      if (oldest === undefined) break;
      this.l1.delete(oldest);
    }
  }

  /** One row per provider call — the quota and reliability record. */
  async record(usage: UsageRecord): Promise<void> {
    try {
      await this.supabase.admin.from('research_usage').insert({
        provider: usage.provider,
        kind: usage.kind,
        user_id: usage.userId ?? null,
        ok: usage.ok,
        cached: usage.cached ?? false,
        duration_ms: Math.round(usage.durationMs),
        error: usage.error?.slice(0, 500) ?? null,
      });
    } catch (err) {
      this.logger.debug(`usage write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Calls per provider since a cutoff — what a quota readout reads. */
  async usageSince(sinceMs: number): Promise<{ provider: string; kind: string; calls: number }[]> {
    try {
      const { data } = await this.supabase.admin
        .from('research_usage')
        .select('provider, kind')
        .gte('created_at', new Date(sinceMs).toISOString())
        .eq('cached', false)
        .limit(5_000);

      const counts = new Map<string, { provider: string; kind: string; calls: number }>();
      for (const row of (data ?? []) as { provider: string; kind: string }[]) {
        const key = `${row.provider}:${row.kind}`;
        const entry = counts.get(key) ?? { provider: row.provider, kind: row.kind, calls: 0 };
        entry.calls += 1;
        counts.set(key, entry);
      }
      return [...counts.values()].sort((a, b) => b.calls - a.calls);
    } catch {
      return [];
    }
  }
}
