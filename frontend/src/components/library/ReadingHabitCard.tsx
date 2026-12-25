import { useRef, useState } from "react";
import type { LibraryItem } from "../../types/library";
import { changeGoal, readingStreak, todayReading, useReadingHabit, type ReadingAnchor } from "../../lib/readingHabit";
import { uuid } from "../../lib/outbox";
import { useSchedules, rowToInput, type ScheduleInput } from "../../lib/useSchedules";

export function ReadingRibbon({ progress }: { progress: number }) {
  return <span className="reading-ribbon" aria-hidden="true"><i style={{ height: `${Math.min(100, Math.max(0, progress * 100))}%` }} /></span>;
}
const REMINDER = "MyPro daily reading";
function ReadingReminder() {
  const [open, setOpen] = useState(false);
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const requestId = useRef<string | null>(null);
  const schedules = useSchedules(open);
  const existing = schedules.items.find(row => row.action_type === "notify" && row.name === REMINDER);
  const when = time || existing?.time_of_day?.slice(0, 5) || "20:30";
  const save = async (enabled: boolean) => {
    if (lock.current || schedules.loading || schedules.error) return;
    lock.current = true; setBusy(true);
    try {
      const input: ScheduleInput = {
        ...(existing ? rowToInput(existing) : {}),
        name: REMINDER, action_type: "notify",
        action_payload: { title: "Reading time", body: "A quiet moment with your book." },
        channel: "in_app", recurrence: "daily", time_of_day: when,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        enabled, requires_confirmation: false,
      };
      if (existing) await schedules.update(existing.id, input);
      else if (enabled) { requestId.current ??= uuid(); await schedules.create({ ...input, request_id: requestId.current }); requestId.current = null; }
    } catch { /* schedules shows the actual API error */ }
    finally { lock.current = false; setBusy(false); }
  };
  return <div className="reading-reminder">
    <button type="button" className="text-button" onClick={() => setOpen(!open)}>{open ? "Hide reminder" : "Reading reminder"}</button>
    {open && <div className="reading-reminder-form">
      {!schedules.configured ? <small>Connect to Schedules to set a reminder.</small> : <>
        <label>Remind me at <input type="time" value={when} onChange={e => setTime(e.target.value)} /></label>
        <button type="button" disabled={busy || schedules.loading || !!schedules.error || !when} onClick={() => void save(true)}>{existing?.enabled ? "Update" : "Set reminder"}</button>
        {existing?.enabled && <button type="button" disabled={busy} onClick={() => void save(false)}>Turn off</button>}
        {schedules.error && <small role="alert">{schedules.error} <button onClick={() => void schedules.reload()}>Retry</button></small>}
      </>}
    </div>}
  </div>;
}
export function ReadingHabitCard({ items, onContinue }: {
  items: LibraryItem[]; onContinue: (item: LibraryItem, anchor: ReadingAnchor | null) => void;
}) {
  const habit = useReadingHabit();
  const [goalEdit, setGoalEdit] = useState(false);
  const [goal, setGoal] = useState(String(habit.goal));
  const books = items.filter(i => i.type === "Books" && !!(i.pdfFileName || i.pdfUrl || i.pdfStorageOption));
  if (!books.length) return null;
  const last = [...books].sort((a, b) => (habit.anchors[b.id ?? b.title]?.updatedAt ?? 0) - (habit.anchors[a.id ?? a.title]?.updatedAt ?? 0) || Number(b.progress > 0 && b.progress < 100) - Number(a.progress > 0 && a.progress < 100))[0];
  const anchor = habit.anchors[last.id ?? last.title] ?? null;
  const today = todayReading(habit), streak = readingStreak(habit);
  return <section className="glass-card reading-habit-card">
    <ReadingRibbon progress={today.seconds / (today.goal * 60)} />
    <div className="reading-habit-copy">
      <div className="reading-habit-top"><h2>Continue reading</h2><button className="text-button" onClick={() => { setGoal(String(habit.goal)); setGoalEdit(!goalEdit); }}>Daily goal</button></div>
      <button type="button" className="reading-continue" onClick={() => onContinue(last, anchor)}><strong>{last.title}</strong><span>{anchor ? `Page ${anchor.page} · Resume` : `Page ${last.currentPage || 1} · Open book`}</span></button>
      <p>{Math.floor(today.seconds / 60)} / {today.goal} min{today.seconds >= today.goal * 60 ? " · Goal complete" : ""}{streak ? ` · ${streak} reading day${streak === 1 ? "" : "s"}` : ""}</p>
      {goalEdit && <form className="reading-goal-form" onSubmit={e => { e.preventDefault(); changeGoal(Number(goal)); setGoalEdit(false); }}>
        <label>Minutes a day <input required type="number" min="1" max="180" value={goal} onChange={e => setGoal(e.target.value)} /></label><button type="submit">Save</button>
      </form>}
      <ReadingReminder />
    </div>
  </section>;
}
