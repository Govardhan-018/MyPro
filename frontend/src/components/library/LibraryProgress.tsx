import { useMemo, useState } from "react";
import { BookOpen, CheckCircle2, FileText, Headphones, type LucideIcon } from "lucide-react";
import { computePeriodStats, ringAgainst, type PeriodItem, type StatsPeriod } from "@mypro/shared";
import { ConcentricRings } from "../ui/ConcentricRings";
import { isApiConfigured } from "../../lib/env";
import { useLibrarySessions } from "../../lib/useLibrarySessions";
import type { LibraryItem } from "../../types/library";

type View = StatsPeriod | "overall";

const VIEWS: { id: View; label: string }[] = [
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "overall", label: "Overall" },
];
const VIEW_KEY = "mypro.library.progressView";

function savedView(): View {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "week" || v === "month" ? v : "overall";
  } catch {
    return "overall";
  }
}

function timeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** "2h 22m", "45m", "0m" — one unit: a line never breaks inside it. */
function listenedLabel(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h\u00a0${minutes % 60}m` : `${minutes}m`;
}

interface Stat {
  tone: number;
  icon: LucideIcon;
  value: string;
  label: string;
  detail: string;
  ring: number;
}

/**
 * The Library's progress card: four rings for what is in progress, what is
 * finished, the pages read and the time listened. "Overall" is each as a
 * share of what there is to read or hear; "Week" and "Month" count what you
 * did in this calendar period, each ring filling as you catch up with the
 * last one.
 */
export function LibraryProgress({ items }: { items: LibraryItem[] }) {
  const [view, setView] = useState<View>(savedView);
  const choose = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private mode: the choice lasts the visit.
    }
  };
  // Periods need the server's sessions; without a backend there is only "overall".
  const periodsAvailable = isApiConfigured;
  const active: View = periodsAvailable ? view : "overall";
  const sessions = useLibrarySessions(active !== "overall");

  const periodItems = useMemo<PeriodItem[]>(
    () =>
      items.flatMap((item) =>
        item.id
          ? [
              {
                id: item.id,
                kind: item.type === "Books" ? "book" : item.type === "Podcasts" ? "podcast" : "other",
                totalPages: item.totalPages,
                durationSeconds: item.durationSeconds,
              } satisfies PeriodItem,
            ]
          : [],
      ),
    [items],
  );
  const period = useMemo(
    () =>
      active !== "overall" && sessions.reading
        ? computePeriodStats(sessions.reading, sessions.listening ?? [], periodItems, {
            period: active,
            timeZone: timeZone(),
          })
        : null,
    [active, sessions.reading, sessions.listening, periodItems],
  );

  // ---- Overall: exactly the card as it always was ----
  const books = items.filter((item) => item.type === "Books");
  const podcasts = items.filter((item) => item.type === "Podcasts");
  const total = items.length;
  const inProgress = items.filter(
    (item) => item.status === "In Progress" || (item.progress > 0 && item.progress < 100),
  ).length;
  const completed = items.filter((item) => item.progress === 100 || item.status === "Completed").length;
  const pagesRead = books.reduce((sum, item) => sum + (item.currentPage || 0), 0);
  const pagesTotal = books.reduce((sum, item) => sum + Math.max(item.totalPages || 0, item.currentPage || 0), 0);
  const secondsListened = podcasts.reduce((sum, item) => sum + (item.currentTimeSeconds || 0), 0);
  const secondsTotal = podcasts.reduce(
    (sum, item) => sum + Math.max(item.durationSeconds || 0, item.currentTimeSeconds || 0),
    0,
  );
  const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
  const listened = listenedLabel(secondsListened);
  const overallStats: Stat[] = [
    { tone: 1, icon: BookOpen, value: String(inProgress), label: "In progress", detail: `of ${total} items`, ring: share(inProgress, total) },
    { tone: 2, icon: CheckCircle2, value: String(completed), label: "Completed", detail: `of ${total} items`, ring: share(completed, total) },
    { tone: 3, icon: FileText, value: pagesRead.toLocaleString(), label: "Pages read", detail: pagesTotal ? `of ${pagesTotal.toLocaleString()}` : "no page counts yet", ring: share(pagesRead, pagesTotal) },
    { tone: 4, icon: Headphones, value: listened, label: "Listened", detail: secondsTotal ? `of ${Math.round(secondsTotal / 60)}m` : "nothing played yet", ring: share(secondsListened, secondsTotal) },
  ];
  const overall = Math.round((overallStats.reduce((sum, stat) => sum + stat.ring, 0) / overallStats.length) * 100);

  // ---- Week / month ----
  const word = active === "month" ? "month" : "week";
  let stats = overallStats;
  let heading = total ? `${completed} of ${total} finished` : "Nothing here yet";
  let summary = total
    ? `${pagesRead.toLocaleString()} pages read and ${listened} listened so far.`
    : "Add a book or a podcast and your progress shows up here.";
  let centerValue = `${overall}%`;
  let centerLabel = "OVERALL";

  if (active !== "overall") {
    if (period) {
      const { current: now, previous: before } = period;
      const last = `last ${word}`;
      stats = [
        { tone: 1, icon: BookOpen, value: String(now.opened), label: "Opened", detail: `${last} ${before.opened}`, ring: ringAgainst(now.opened, before.opened) },
        { tone: 2, icon: CheckCircle2, value: String(now.finished), label: "Completed", detail: `${last} ${before.finished}`, ring: ringAgainst(now.finished, before.finished) },
        { tone: 3, icon: FileText, value: now.pages.toLocaleString(), label: "Pages read", detail: `${last} ${before.pages.toLocaleString()}`, ring: ringAgainst(now.pages, before.pages) },
        { tone: 4, icon: Headphones, value: listenedLabel(now.listenedSeconds), label: "Listened", detail: `${last} ${listenedLabel(before.listenedSeconds)}`, ring: ringAgainst(now.listenedSeconds, before.listenedSeconds) },
      ];
      heading = now.finished
        ? `${now.finished} finished this ${word}`
        : now.opened
          ? `${now.opened} ${now.opened === 1 ? "thing" : "things"} on the go`
          : `A quiet ${word} so far`;
      const hadLast = before.pages || before.listenedSeconds;
      const days = `${now.activeDays} of ${period.elapsedDays} ${period.elapsedDays === 1 ? "day" : "days"}`;
      summary =
        `${now.pages.toLocaleString()} pages read, ${listenedLabel(now.listenedSeconds)} listened — active ${days} so far. ` +
        (hadLast
          ? `Last ${word}: ${before.pages.toLocaleString()} pages, ${listenedLabel(before.listenedSeconds)}.`
          : `Nothing logged last ${word} to compare with.`);
      // The hole in the middle fits about seven letters; the sentence above
      // carries the "of N days".
      centerValue = String(now.activeDays);
      centerLabel = now.activeDays === 1 ? "DAY" : "DAYS";
    } else {
      stats = overallStats.map((stat, i) => ({
        ...stat,
        label: i === 0 ? "Opened" : stat.label,
        value: "–",
        detail: sessions.failed ? "offline" : "counting…",
        ring: 0,
      }));
      heading = `This ${word}`;
      summary = sessions.failed
        ? `Can’t reach your reading history right now — Overall still works offline.`
        : `Counting your ${word}…`;
      centerValue = "–";
      centerLabel = "DAYS";
    }
  }

  return (
    <section className="glass-card library-rings" aria-label="Library progress">
      <div className="library-rings-copy">
        <div className="library-rings-top">
          <span className="section-kicker">YOUR PROGRESS</span>
          {periodsAvailable && (
            <div className="library-rings-switch" role="radiogroup" aria-label="Progress period" data-no-tab-swipe>
              {VIEWS.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active === id}
                  className={active === id ? "selected" : undefined}
                  onClick={() => choose(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
        <h2>{heading}</h2>
        <p aria-live="polite">{summary}</p>
      </div>
      <ConcentricRings
        rings={stats.map((stat) => ({ value: stat.ring, tone: stat.tone, label: stat.label }))}
        centerValue={centerValue}
        centerLabel={centerLabel}
      />
      <ul className="library-rings-legend">
        {stats.map(({ tone, icon: Icon, value, label, detail }) => (
          <li key={tone} className={`rings-tone-${tone}`}>
            <span className="library-rings-icon">
              <Icon size={16} />
            </span>
            <span>
              <strong>{value}</strong>
              <small>{label}</small>
              <small className="library-rings-detail">{detail}</small>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
