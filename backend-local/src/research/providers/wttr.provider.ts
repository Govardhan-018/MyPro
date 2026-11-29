import type { ResearchHttpService } from '../http.service';
import type { WeatherDay, WeatherProvider, WeatherQuery, WeatherReport } from '../provider.types';

/**
 * wttr.in — the keyless second weather tier.
 *
 * Why it exists: Open-Meteo limits requests per IP, and on Render's free tier
 * the outbound IP is shared with everyone else's free services, so it answers
 * 429 often enough to matter ("every weather provider failed" for a simple
 * question about Jayanagar). wttr.in is a different service on different
 * infrastructure that also needs no key, and it geocodes place names itself,
 * so a fallback costs one request.
 *
 * It forecasts three days. Asked for more, it returns what it has rather than
 * failing: three days of truth beats sixteen days of nothing.
 */
export class WttrProvider implements WeatherProvider {
  readonly id = 'wttr';
  readonly kind = 'weather' as const;
  readonly free = true;
  readonly note = 'wttr.in: current conditions + 3-day forecast. No key. Fallback for Open-Meteo.';

  constructor(private readonly http: ResearchHttpService) {}

  configured(): boolean {
    return true;
  }

  async forecast(query: WeatherQuery): Promise<WeatherReport> {
    const where =
      typeof query.latitude === 'number' && typeof query.longitude === 'number'
        ? `${query.latitude.toFixed(4)},${query.longitude.toFixed(4)}`
        : (query.place ?? '').trim();
    if (!where) throw new Error('No place or coordinates given for the forecast');

    // The place is a path segment: encoded, so it cannot change the path.
    const data = await this.http.fetchJson<WttrResponse>(
      `https://wttr.in/${encodeURIComponent(where)}`,
      { query: { format: 'j1' }, accept: 'application/json', api: true, timeoutMs: 8_000 },
    );

    return mapWttr(data, query, this.id);
  }
}

interface Text {
  value?: string;
}

export interface WttrResponse {
  current_condition?: {
    temp_C?: string;
    windspeedKmph?: string;
    precipMM?: string;
    weatherDesc?: Text[];
  }[];
  nearest_area?: {
    areaName?: Text[];
    region?: Text[];
    country?: Text[];
    latitude?: string;
    longitude?: string;
  }[];
  weather?: {
    date?: string;
    maxtempC?: string;
    mintempC?: string;
    hourly?: { chanceofrain?: string; precipMM?: string; windspeedKmph?: string; weatherDesc?: Text[] }[];
  }[];
}

const num = (v?: string): number | undefined => {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const text = (list?: Text[]): string | undefined => list?.[0]?.value?.trim() || undefined;

/** Map a wttr.in `format=j1` response. Exported for tests. */
export function mapWttr(data: WttrResponse, query: WeatherQuery, provider: string): WeatherReport {
  const area = data.nearest_area?.[0];
  const current = data.current_condition?.[0];
  const days = (data.weather ?? []).slice(0, Math.max(1, query.days));
  if (!current && !days.length) throw new Error('wttr.in returned no forecast');

  const place =
    query.place?.trim() ||
    [text(area?.areaName), text(area?.region), text(area?.country)].filter(Boolean).join(', ') ||
    'that location';

  return {
    place,
    latitude: num(area?.latitude) ?? query.latitude ?? 0,
    longitude: num(area?.longitude) ?? query.longitude ?? 0,
    timezone: query.timezone ?? 'UTC',
    now: current
      ? {
          temperature_c: num(current.temp_C),
          wind_kph: num(current.windspeedKmph),
          precipitation_mm: num(current.precipMM),
          summary: text(current.weatherDesc)?.toLowerCase(),
        }
      : undefined,
    days: days
      .filter((d) => d.date)
      .map((d): WeatherDay => {
        const hourly = d.hourly ?? [];
        const max = (pick: (h: (typeof hourly)[number]) => string | undefined) => {
          const values = hourly.map((h) => num(pick(h))).filter((n): n is number => n !== undefined);
          return values.length ? Math.max(...values) : undefined;
        };
        const sum = hourly
          .map((h) => num(h.precipMM))
          .filter((n): n is number => n !== undefined)
          .reduce((a, b) => a + b, 0);
        // Midday is the representative condition for a day.
        const midday = hourly[Math.floor(hourly.length / 2)];
        return {
          date: d.date as string,
          min_c: num(d.mintempC),
          max_c: num(d.maxtempC),
          precipitation_mm: hourly.length ? Math.round(sum * 10) / 10 : undefined,
          precipitation_chance: max((h) => h.chanceofrain),
          wind_kph: max((h) => h.windspeedKmph),
          summary: text(midday?.weatherDesc)?.toLowerCase(),
        };
      }),
    provider,
    fetched_at: new Date().toISOString(),
  };
}
