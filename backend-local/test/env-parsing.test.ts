/** Boot-time env parsing: blanks, defaults, switches, and loud failure on a bad value. */
import { it, expect, vi } from 'vitest';
const base = { CORS_ORIGINS: 'http://a, http://b', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_xxxxxxxxxxxxxxxx', SUPABASE_SECRET_KEY: 'sb_secret_xxxxxxxxxxxxxxxxxxxx', INTERNAL_SERVICE_TOKEN: 'x'.repeat(40), GROQ_API_KEY: 'k'.repeat(12) };
async function load(extra: Record<string, string>) {
  vi.resetModules();
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, base, extra);
  return (await import('../src/config/env')).env();
}
it('defaults, blanks and coercion', async () => {
  const e = await load({ CURRENTS_API_KEY: '', PUBLIC_BASE_URL: '', SCHEDULER_ENABLED: '', RENDER_API_URL: 'core.onrender.com', DEFAULT_NEWS_COUNTRY: 'in', PORT: '9000' });
  expect(e.CURRENTS_API_KEY).toBeUndefined();
  expect(e.PUBLIC_BASE_URL).toBeUndefined();
  expect(e.SCHEDULER_ENABLED).toBe(true);
  expect(e.GOOGLE_NEWS_RSS_ENABLED).toBe(true);
  expect(e.ENABLE_PROACTIVE_AGENT).toBe(true);
  expect(e.DEFAULT_NEWS_COUNTRY).toBe('IN');
  expect(e.DEFAULT_NEWS_LANGUAGE).toBe('en');
  expect(e.PROACTIVE_MAX_DAILY_MESSAGES).toBe(4);
  expect(e.RENDER_API_URL).toBe('https://core.onrender.com');
  expect(e.CORS_ORIGINS).toEqual(['http://a', 'http://b']);
  expect(e.PORT).toBe(9000);
});
it('false switches', async () => {
  const e = await load({ SCHEDULER_ENABLED: 'false', ENABLE_PROACTIVE_AGENT: 'false', GOOGLE_NEWS_RSS_ENABLED: 'false' });
  expect([e.SCHEDULER_ENABLED, e.ENABLE_PROACTIVE_AGENT, e.GOOGLE_NEWS_RSS_ENABLED]).toEqual([false, false, false]);
});
it('still refuses a broken required value', async () => {
  await expect(load({ SUPABASE_URL: 'not a url' })).rejects.toThrow(/SUPABASE_URL/);
  await expect(load({ PROACTIVE_MAX_DAILY_MESSAGES: '999' })).rejects.toThrow(/PROACTIVE_MAX_DAILY_MESSAGES/);
});
