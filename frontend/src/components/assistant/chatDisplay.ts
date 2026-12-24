/** UI-only deadlines. The API and agent keep their existing request behavior. */
export const HISTORY_TIMEOUT_MS = 30_000;
export const REPLY_TIMEOUT_MS = 5 * 60_000;

export class ChatTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatTimeoutError";
  }
}

export async function withChatDeadline<T>(
  work: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ChatTimeoutError(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Local calendar day, not UTC, so midnight separators match the visible time. */
export function chatDay(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function chatDayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  if (chatDay(iso) === chatDay(now.toISOString())) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (chatDay(iso) === chatDay(yesterday.toISOString())) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** The scheduler currently writes exactly this marker into user messages. */
export function scheduledInstruction(text: string): string | null {
  const prefix = "⏰ Scheduled task:";
  return text.startsWith(prefix) ? text.slice(prefix.length).trimStart() : null;
}
