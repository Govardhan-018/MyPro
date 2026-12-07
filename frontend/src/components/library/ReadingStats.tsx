import { useEffect, useMemo, useState } from "react";
import { Flame } from "lucide-react";
import {
  computeReadingStats,
  type ReadingSessionRow,
  type StatsBook,
} from "@mypro/shared";
import { api } from "../../lib/api";
import { isApiConfigured } from "../../lib/env";
import { outbox } from "../../lib/outbox";
import type { LibraryItem } from "../../types/library";

/** How far back the stats read sessions — enough for the longest streak to mean something. */
const WINDOW_DAYS = 120;

function minutesLabel(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
}

function dayLabel(key: string, opts: Intl.DateTimeFormatOptions): string {
  // Noon UTC keeps the calendar day whatever the viewer's offset.
  return new Date(`${key}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: "UTC" });
}

function timeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/**
 * Reading stats (Phase 14.4): time read today and this week, pages, the
 * streak, a 14-day chart and, per book, a pace with a finish date. Built from
 * the reading sessions the reader logs; it stays out of the way when there is
 * no backend or the sessions can't be fetched.
 */
export function ReadingStats({ items }: { items: LibraryItem[] }) {
  const [sessions, setSessions] = useState<ReadingSessionRow[] | null>(null);
  const [version, setVersion] = useState(0);

  // A finished sitting reaches the server through the outbox — refresh then.
  useEffect(() => {
    if (!isApiConfigured) return;
    return outbox.onApplied((op) => {
      if (op.kind === "session" && op.table === "reading") setVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    if (!isApiConfigured) return;
    let live = true;
    api.reader
      .recentSessions(WINDOW_DAYS)
      .then((rows) => live && setSessions(rows))
      .catch(() => {
        // Offline or the server is down: keep whatever was shown, add nothing.
      });
    return () => {
      live = false;
    };
  }, [version]);

  const books = useMemo<StatsBook[]>(
    () =>
      items
        .filter((item) => item.type === "Books" && item.id)
        .map((item) => ({
          id: item.id as string,
          title: item.title,
          currentPage: item.currentPage,
          totalPages: item.totalPages,
          completed: item.status === "Completed" || item.progress >= 100,
        })),
    [items],
  );

  const stats = useMemo(
    () => (sessions ? computeReadingStats(sessions, books, { timeZone: timeZone() }) : null),
    [sessions, books],
  );

  if (!stats || (sessions?.length === 0 && books.length === 0)) return null;

  const peak = Math.max(1, ...stats.daily.map((d) => d.minutes));
  const headline = stats.streak
    ? `${stats.streak}-day streak`
    : stats.readingDays
      ? "No streak running"
      : "No reading logged yet";
  const sub = stats.streakAtRisk
    ? "Read a little today to keep it going."
    : stats.streak
      ? stats.longestStreak > stats.streak
        ? `Your longest is ${stats.longestStreak} days.`
        : "Your longest yet."
      : stats.readingDays
        ? "Open a book today and start one."
        : "Open a book and your reading time shows up here.";
  const first = stats.daily[0];
  const tiles = [
    { label: "Today", value: minutesLabel(stats.todayMinutes) },
    { label: "This week", value: minutesLabel(stats.weekMinutes) },
    { label: "Pages this week", value: stats.weekPages.toLocaleString() },
  ];

  return (
    <section className="glass-card reading-stats" aria-label="Reading stats">
      <header className="reading-stats-head">
        <div>
          <span className="section-kicker">YOUR READING</span>
          <h2>
            {stats.streak > 0 && <Flame size={20} aria-hidden="true" className="reading-stats-flame" />}
            {headline}
          </h2>
          <p>{sub}</p>
        </div>
        <ul className="reading-stats-tiles">
          {tiles.map((tile) => (
            <li key={tile.label}>
              <strong>{tile.value}</strong>
              <small>{tile.label}</small>
            </li>
          ))}
        </ul>
      </header>

      <figure className="reading-stats-chart">
        <figcaption>Minutes read · last {stats.daily.length} days</figcaption>
        <div className="reading-stats-bars" aria-hidden="true">
          {stats.daily.map((day, i) => {
            const label = dayLabel(day.date, { weekday: "short", day: "numeric", month: "short" });
            const tip = `${label}: ${minutesLabel(day.minutes)}${day.pages ? ` · ${day.pages} pages` : ""}`;
            return (
              <div
                key={day.date}
                className={`reading-stats-bar${i === stats.daily.length - 1 ? " today" : ""}`}
                title={tip}
              >
                <span
                  className={`reading-stats-fill${day.minutes ? "" : " empty"}`}
                  style={{ height: day.minutes ? `${Math.max(6, (day.minutes / peak) * 100)}%` : undefined }}
                />
                <span className={`reading-stats-tip ${i < stats.daily.length / 2 ? "from-left" : "from-right"}`}>
                  {tip}
                </span>
              </div>
            );
          })}
        </div>
        <div className="reading-stats-axis" aria-hidden="true">
          <span>{first ? dayLabel(first.date, { day: "numeric", month: "short" }) : ""}</span>
          <span>Today</span>
        </div>
        <table className="sr-only">
          <caption>Minutes and pages read per day</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Minutes</th>
              <th scope="col">Pages</th>
            </tr>
          </thead>
          <tbody>
            {stats.daily.map((day) => (
              <tr key={day.date}>
                <th scope="row">{dayLabel(day.date, { weekday: "long", day: "numeric", month: "long" })}</th>
                <td>{Math.round(day.minutes)}</td>
                <td>{day.pages}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figure>

      {stats.paces.length > 0 && (
        <ul className="reading-stats-paces" aria-label="At your current pace">
          {stats.paces.slice(0, 3).map((pace) => (
            <li key={pace.id}>
              <span className="reading-stats-pace-title">{pace.title}</span>
              <span className="reading-stats-pace-meta">
                {pace.pagesPerDay} pages/day · done by{" "}
                {dayLabel(pace.finishDate, { day: "numeric", month: "short" })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
