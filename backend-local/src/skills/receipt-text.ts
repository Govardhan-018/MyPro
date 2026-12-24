/**
 * What a person reads on a failed receipt card. Pure.
 *
 * Errors carry two audiences. The model needs the whole message, including
 * the steering ("Do not retry this turn — say plainly that…"); the user needs
 * one calm line. Showing them the steering — as the weather card once did —
 * reads like the app talking to itself.
 */

/** Sentences addressed to the model, from the first one on. */
const DIRECTIVE =
  /(?:^|[.;—–]\s*)(?:do not|don't|never|tell the user|say (?:plainly|so|exactly|you)|answer with|then try|try once more|use it|if the user)\b/i;

const REASONS: [RegExp, string][] = [
  [/http_status: 429[^;)]*|\b429\b|rate.?limit/gi, 'rate-limited'],
  [/http_status: 40[13][^;)]*|\b40[13]\b|unauthori[sz]ed|key rejected/gi, 'access refused'],
  [/http_status: 5\d\d[^;)]*/gi, 'service error'],
  [/timeout[^;)]*|timed out/gi, 'timed out'],
  [/dns_failed[^;)]*|network:[^;)]*|fetch failed/gi, 'unreachable'],
  [/http_status: (\d{3})[^;)]*/gi, 'error $1'],
];

/** A failed skill's error, for the receipt card. */
export function forPeople(error: string): string {
  let text = (error ?? '').replace(/\s+/g, ' ').trim();
  const cut = text.search(DIRECTIVE);
  if (cut > 0) text = text.slice(0, cut);
  for (const [pattern, words] of REASONS) text = text.replace(pattern, words);
  text = text.replace(/[\s.;:—–-]+$/, '');
  return (text || 'It did not work this time').slice(0, 240);
}

const FAILED: Record<string, string> = {
  search_library:"Couldn't check your library",
  search_knowledge:"Couldn't check your knowledge base",
  list_events:"Couldn't check your calendar",
  list_tasks:"Couldn't check your tasks",
  list_habits:"Couldn't check your habits",
  list_schedules:"Couldn't check your schedules",
  create_event:"Couldn't add the event",
  update_event:"Couldn't update the event",
  create_task:"Couldn't add the task",
  update_task:"Couldn't update the task",
  send_notification:"Couldn't deliver the notification",
  cancel_notifications:"Couldn't cancel the notification",
  get_weather: "Couldn't get the weather",
  news_search: "Couldn't fetch the news",
  web_search: "Couldn't search the web",
  fetch_page: "Couldn't read that page",
  sports_fixtures: "Couldn't check fixtures",
  search_media: "Couldn't look that title up",
  send_email: "Couldn't send the email",
  list_emails: "Couldn't read your mail",
  search_emails: "Couldn't search your mail",
  list_activities: "Couldn't read your training",
};

/** The receipt title when a skill failed. */
export function failedSummary(skill: string): string {
  return FAILED[skill] ?? 'Could not complete that action';
}
