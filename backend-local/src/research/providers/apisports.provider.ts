import { env } from '../../config/env';
import type { ResearchHttpService } from '../http.service';
import type { FixtureDoc, SportsProvider, SportsQuery, SportsResult } from '../provider.types';

/**
 * API-Sports (football) — live scores and today's fixtures.
 *
 * Learned by calling it with a free key, and the reason this provider looks
 * the way it does:
 *
 *   - `teams?search=` works.
 *   - `fixtures?live=all` works — real live scores, every league.
 *   - `fixtures?date=YYYY-MM-DD` works — every fixture worldwide that day.
 *   - `fixtures?team=…&season=<current>` answers *"Free plans do not have
 *     access to this season"*, and `next=` is refused outright. The free plan
 *     cannot ask "what is next for this team" directly.
 *   - 100 requests a day.
 *
 * So it reads by **date** (yesterday through a few days ahead, clipped to the
 * window asked for) and **live**, filters by the resolved team id, and keeps
 * each day's list in memory: the date list is the same for every team, so
 * one fetch answers every question about that day until it expires.
 *
 * Football only. Asked about cricket or anything else it answers empty, so
 * the chain moves on to TheSportsDB without a wasted request.
 *
 * An `errors` object in a 200 response (plan limits, the daily cap) is thrown,
 * never read as "no fixtures": that confusion is exactly what made the agent
 * once announce a team had no matches.
 */

const BASE = 'https://v3.football.api-sports.io';
/** A whole day of world football can run past a megabyte on a Saturday. */
const DATE_MAX_BYTES = 8_000_000;
const DATE_TTL_MS = 30 * 60_000;
const LIVE_TTL_MS = 60_000;
const TEAM_TTL_MS = 24 * 3600_000;
/** Days read around today. Each is one request on a cold cache. */
const DAYS_BACK = 1;
const DAYS_AHEAD = 3;

const FOOTBALL = new Set(['football', 'soccer', 'association football']);

interface ApiEnvelope<T> {
  errors?: Record<string, string> | string[];
  response?: T[];
}

export interface ApiFixture {
  fixture?: {
    id?: number;
    date?: string;
    venue?: { name?: string | null; city?: string | null };
    status?: { short?: string; long?: string; elapsed?: number | null };
  };
  league?: { name?: string; country?: string; round?: string };
  teams?: { home?: { id?: number; name?: string }; away?: { id?: number; name?: string } };
  goals?: { home?: number | null; away?: number | null };
}

interface ApiTeam {
  team?: { id?: number; name?: string; country?: string; national?: boolean };
}

export class ApiSportsProvider implements SportsProvider {
  readonly id = 'api-sports';
  readonly kind = 'sports' as const;
  readonly free = false;
  readonly note = 'Football live scores and fixtures by date. Free key: 100 requests/day.';
  readonly quota = { host: 'v3.football.api-sports.io', perDay: 100 };

  private readonly memo = new Map<string, { at: number; ttl: number; value: unknown }>();

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return Boolean(env().API_SPORTS_KEY);
  }

  async fixtures(query: SportsQuery): Promise<SportsResult> {
    const tried: string[] = [];
    if (!query.team) return { fixtures: [], resolved: null, tried };

    if (query.sport && !FOOTBALL.has(query.sport.trim().toLowerCase())) {
      tried.push(`api-sports: football only, not ${query.sport}`);
      return { fixtures: [], resolved: null, tried };
    }

    const team = await this.resolveTeam(query.team, tried);
    if (!team) return { fixtures: [], resolved: null, tried };

    const now = Date.now();
    const from = query.from ? Date.parse(query.from) : now;
    const to = query.to ? Date.parse(query.to) : now + 30 * 86_400_000;

    const byId = new Map<number, FixtureDoc>();
    for (const day of datesToRead(from, to, now)) {
      for (const f of await this.day(day)) {
        if (involves(f, team.id)) byId.set(f.fixture?.id ?? byId.size, toFixture(f, this.id));
      }
    }

    // Live last, so a running score overrides the morning's "scheduled".
    if (from <= now && to >= now - 3 * 3600_000) {
      for (const f of await this.live()) {
        if (involves(f, team.id)) byId.set(f.fixture?.id ?? byId.size, toFixture(f, this.id));
      }
    }

    const fixtures = [...byId.values()]
      .filter((f) => {
        if (!f.starts_at) return true;
        const at = Date.parse(f.starts_at);
        // A match that started up to three hours before the window is still
        // being played; keep it.
        return at >= from - 3 * 3600_000 && at <= to;
      })
      .sort((a, b) => (a.starts_at ?? '').localeCompare(b.starts_at ?? ''))
      .slice(0, query.limit);

    return {
      fixtures,
      resolved: { kind: 'team', name: team.name, team: team.name, sport: 'Football' },
      tried,
    };
  }

  // ---- the three reads ------------------------------------------------

  private async resolveTeam(
    name: string,
    tried: string[],
  ): Promise<{ id: number; name: string } | undefined> {
    // The search endpoint accepts letters, digits and spaces only.
    const term = name.replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
    tried.push(`api-sports team "${term}"`);
    if (term.length < 3) return undefined;

    const teams = await this.cached(`team:${term.toLowerCase()}`, TEAM_TTL_MS, () =>
      this.get<ApiTeam>('/teams', { search: term }),
    );

    const wanted = term.toLowerCase();
    const exact = teams.find((t) => t.team?.name?.toLowerCase() === wanted);
    // "India" should mean the national side, not "India Club" of somewhere.
    const national = teams.find((t) => t.team?.national && t.team.name?.toLowerCase() === wanted);
    const pick = national ?? exact ?? teams[0];
    if (!pick?.team?.id || !pick.team.name) return undefined;

    return { id: pick.team.id, name: pick.team.name };
  }

  private day(date: string): Promise<ApiFixture[]> {
    return this.cached(`date:${date}`, DATE_TTL_MS, () =>
      this.get<ApiFixture>('/fixtures', { date }, DATE_MAX_BYTES),
    );
  }

  private live(): Promise<ApiFixture[]> {
    return this.cached('live', LIVE_TTL_MS, () =>
      this.get<ApiFixture>('/fixtures', { live: 'all' }, DATE_MAX_BYTES),
    );
  }

  private async get<T>(
    path: string,
    query: Record<string, string>,
    maxBytes?: number,
  ): Promise<T[]> {
    const data = await this.http.fetchJson<ApiEnvelope<T>>(`${BASE}${path}`, {
      query,
      headers: { 'x-apisports-key': env().API_SPORTS_KEY as string },
      accept: 'application/json',
      api: true,
      timeoutMs: env().RESEARCH_API_TIMEOUT_MS,
      maxBytes,
    });

    const errors = apiErrors(data.errors);
    if (errors) throw new Error(`api-sports refused: ${errors}`);
    return data.response ?? [];
  }

  private async cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const hit = this.memo.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value as T;
    const value = await load();
    // Drop whatever has expired before adding: a day's fixture list is large,
    // and yesterday's must not sit in memory until the count cap evicts it.
    const now = Date.now();
    for (const [k, entry] of this.memo) if (now - entry.at >= entry.ttl) this.memo.delete(k);
    this.memo.set(key, { at: now, ttl, value });
    if (this.memo.size > 200) {
      // Oldest first; Map iteration is insertion order.
      const oldest = this.memo.keys().next().value;
      if (oldest !== undefined) this.memo.delete(oldest);
    }
    return value;
  }
}

/** The plan/limit message out of an `errors` field, or '' when there is none. */
export function apiErrors(errors: ApiEnvelope<unknown>['errors']): string {
  if (!errors) return '';
  const values = Array.isArray(errors) ? errors : Object.values(errors);
  return values.filter(Boolean).map(String).join('; ');
}

/**
 * The UTC dates worth reading for a window: never more than a few days around
 * today, because the free plan has 100 requests and each date is one.
 */
export function datesToRead(from: number, to: number, now: number): string[] {
  const day = 86_400_000;
  const floor = (t: number) => Math.floor(t / day) * day;
  const start = Math.max(floor(Number.isFinite(from) ? from : now), floor(now) - DAYS_BACK * day);
  const end = Math.min(floor(Number.isFinite(to) ? to : now), floor(now) + DAYS_AHEAD * day);
  const out: string[] = [];
  for (let t = start; t <= end; t += day) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

const involves = (f: ApiFixture, teamId: number): boolean =>
  f.teams?.home?.id === teamId || f.teams?.away?.id === teamId;

/** Map one API-Sports fixture. Exported for tests. */
export function toFixture(f: ApiFixture, provider: string): FixtureDoc {
  const short = (f.fixture?.status?.short ?? '').toUpperCase();
  const status = statusOf(short, f.fixture?.status?.long);
  const hasScore = f.goals?.home != null && f.goals?.away != null;
  const venue = [f.fixture?.venue?.name, f.fixture?.venue?.city].filter(Boolean).join(', ');
  const parsed = f.fixture?.date ? Date.parse(f.fixture.date) : Number.NaN;

  return {
    sport: 'Football',
    league: [f.league?.name, f.league?.country].filter(Boolean).join(' · ') || undefined,
    home: f.teams?.home?.name ?? 'TBD',
    away: f.teams?.away?.name ?? 'TBD',
    starts_at: Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined,
    time_unknown: short === 'TBD' ? true : undefined,
    venue: venue || undefined,
    status:
      status === 'live' && f.fixture?.status?.elapsed != null
        ? `live ${f.fixture.status.elapsed}'`
        : status,
    score: hasScore && status !== 'scheduled' ? `${f.goals?.home}-${f.goals?.away}` : undefined,
    provider,
  };
}

function statusOf(short: string, long?: string): string {
  if (['NS', 'TBD'].includes(short)) return 'scheduled';
  if (['1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE', 'INT'].includes(short)) return 'live';
  if (['FT', 'AET', 'PEN'].includes(short)) return 'finished';
  if (['PST', 'CANC', 'ABD', 'AWD', 'WO', 'SUSP'].includes(short)) {
    return (long ?? short).toLowerCase();
  }
  return 'unknown';
}
