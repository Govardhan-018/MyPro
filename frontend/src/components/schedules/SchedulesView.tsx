import {PendingDot} from "../ui/OfflineIndicator";
import {outbox} from "../../lib/outbox";
import {useConnectionStatus} from "../../lib/networkStatus";
import { AnimatedNumber } from "../ui/AnimatedNumber";
import { useRowSwipe } from "../../lib/useRowSwipe";
/**
 * Schedules — three things, at a time you choose:
 *
 *  1. **Remind me** — a notification with your words (fired by the phone's own
 *     alarm clock in the app, so it arrives with the app closed).
 *  2. **AI message** — the AI carries out your instructions at that moment and
 *     replies in your chat; a notification says it's done.
 *  3. **Email** — the AI writes the email from your instructions and sends it
 *     from your connected Gmail. Only offered once Gmail can send.
 *
 * Mobile first: one column, only the fields the chosen mode needs, native
 * date and time pickers, and every field scrolled into view above the keyboard.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
} from "react";
import "./schedules.css";
import { EmptyState, Loading, SkeletonBlock, SkeletonLine } from "../ui";
import { ScheduleMotionList } from "./ScheduleMotionList";
import { countdown, groupSchedules } from "./scheduleDisplay";
import {
  Bell,
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  Clock3,
  History,
  Mail,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Trash2,
  X,
} from "lucide-react";
import type { ScheduleRow } from "@mypro/shared";
import {
  buildScheduleInput,
  emptyScheduleForm,
  formFromRow,
  isFormEditable,
  useSchedules,
  type ScheduleForm,
  type ScheduleMode,
  type ScheduleRunRow,
} from "../../lib/useSchedules";
import { useGmail } from "../../lib/useGmail";
import { gmailScopesGrantSend } from "../../lib/api";
import { inShell } from "../../lib/shell";
import { useShellNotifications } from "../../lib/useShellNotifications";

const MODES: {
  id: ScheduleMode;
  label: string;
  hint: string;
  Icon: typeof Bell;
}[] = [
  { id: "notify", label: "Remind me", hint: "A notification at that time", Icon: Bell },
  {
    id: "chat_message",
    label: "AI message",
    hint: "The AI does it and replies in chat",
    Icon: Bot,
  },
  { id: "email", label: "Email", hint: "Draft for your approval", Icon: Mail },
];

const TYPE_META: Record<ScheduleRow["action_type"], { label: string; Icon: typeof Bell }> = {
  notify: { label: "Reminder", Icon: Bell },
  chat_message: { label: "AI message", Icon: Bot },
  email: { label: "Email", Icon: Mail },
  report: { label: "Brief", Icon: CalendarClock },
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS = [1, 2, 3, 4, 5];

const RUN_LABEL: Record<string, string> = {
  success: "Done",
  failed: "Failed",
  skipped: "Missed",
  pending_confirmation: "Waiting for approval",
  deferred: "Retrying",
  retrying: "Retrying",
  running: "Running",
  uncertain: "Needs review",
};

const browserTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

/** "Thu 15 Nov, 08:30" — short, local, no library. */
function when(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The one-line account of when a schedule fires. */
function cadence(row: ScheduleRow): string {
  const time = row.time_of_day?.slice(0, 5);
  switch (row.recurrence) {
    case "daily":
      return `Every day at ${time}`;
    case "weekly": {
      const days = (row.assistant_schedule_days ?? [])
        .map((day) => day.day_of_week)
        .sort((a, b) => a - b);
      const weekdaysOnly = days.length === 5 && WEEKDAYS.every((day) => days.includes(day));
      return `${weekdaysOnly ? "Weekdays" : days.map((d) => DAYS[d]).join(", ") || "No days"} at ${time}`;
    }
    case "monthly":
      return `Day ${row.day_of_month} of each month at ${time}`;
    case "once":
      return when(row.run_at);
    case "cron":
      return `Cron: ${row.cron_expr}`;
    default:
      return "—";
  }
}

/** What the row is about, in the user's own words. */
function summary(row: ScheduleRow): string {
  const p = row.action_payload ?? {};
  const text = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  if (row.action_type === "notify")
    return text("body") || text("text") || text("prompt") || row.name;
  if (row.action_type === "email") return text("prompt");
  return text("prompt") || text("text") || row.name;
}

/** The status chip: what happened last, or what will happen next. */
function status(row: ScheduleRow): { label: string; tone: string; detail?: string | null } {
  const last = row.last_run;
  if ((row.deferred_count ?? 0) > 0 && row.enabled) {
    return { label: `Retrying · ${when(row.next_run_at)}`, tone: "warn", detail: last?.detail };
  }
  if (row.enabled && row.next_run_at) {
    if (last?.status === "failed" || last?.status === "uncertain" || last?.status === "running" || last?.status === "retrying")
      return { label: RUN_LABEL[last.status] ?? last.status, tone: last.status === "running" ? "warn" : "bad", detail: last.detail };
    return { label: "Scheduled", tone: "ok" };
  }
  if (!last) {
    if (row.enabled) return { label: "Scheduled", tone: "ok" };
    return { label: row.recurrence === "once" ? "Cancelled" : "Paused", tone: "muted" };
  }
  const tone =
    last.status === "success"
      ? "ok"
      : last.status === "failed"
        ? "bad"
        : last.status === "skipped"
          ? "muted"
          : "warn";
  if (!row.enabled && row.recurrence !== "once") return { label: "Paused", tone: "muted" };
  return {
    label: RUN_LABEL[last.status] ?? last.status,
    tone,
    detail: last.status === "success" ? null : last.detail,
  };
}

/** Keep a focused field visible above the on-screen keyboard. */
const keepInView = (event: FocusEvent<HTMLElement>) => {
  const el = event.currentTarget;
  window.setTimeout(() => el.scrollIntoView({ block: "center", behavior: "smooth" }), 250);
};

let countdownNow = Date.now();
const countdownListeners = new Set<() => void>();
let countdownTimer: number | undefined;
function tickCountdowns() {
  countdownNow = Date.now();
  countdownListeners.forEach((listen) => listen());
}
function subscribeCountdown(listen: () => void) {
  if (!countdownListeners.size) {
    countdownNow = Date.now();
    countdownTimer = window.setInterval(tickCountdowns, 15_000);
    document.addEventListener("visibilitychange", tickCountdowns);
  }
  countdownListeners.add(listen);
  return () => {
    countdownListeners.delete(listen);
    if (!countdownListeners.size) {
      window.clearInterval(countdownTimer);
      document.removeEventListener("visibilitychange", tickCountdowns);
    }
  };
}
function ScheduleCountdown({ next }: { next: string | null }) {
  const now = useSyncExternalStore(subscribeCountdown, () => countdownNow);
  return <>{countdown(next, now)}</>;
}

export function SchedulesView({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const schedules = useSchedules(true);
  const connection=useConnectionStatus();
  const offline=connection==="offline"||navigator.onLine===false;
  const rowSwipe=useRowSwipe((el)=>{const toggle=el.querySelector<HTMLButtonElement>(".sched-card-toggle"); if(toggle&&toggle.getAttribute("aria-expanded")==="false")toggle.click();else el.querySelector<HTMLButtonElement>(".sched-row-actions button:not(:disabled)")?.click();});
  const gmail = useGmail(true);
  const canEmail = gmail.accounts.some((account) => gmailScopesGrantSend(account.scopes));
  // In the app, reminders are the phone's own notifications: say so plainly
  // when Android is blocking them, rather than letting a reminder vanish.
  const phone = useShellNotifications(inShell);
  const browserBlocked = !inShell && typeof Notification !== "undefined" && Notification.permission !== "granted";
  const phoneBlocked = inShell && phone.status !== null && phone.status.permission !== "granted";

  const [editing, setEditing] = useState<ScheduleRow | "new" | null>(null);
  const [form, setForm] = useState<ScheduleForm>(() => emptyScheduleForm());
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const requestId = useRef<string | null>(null);
  const [formError, setFormError] = useState<{ field?: string; message: string } | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [openRuns, setOpenRuns] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, ScheduleRunRow[] | "error">>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const formRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [refreshing, setRefreshing] = useState(false);
  const scheduleRef = useRef(schedules);
  scheduleRef.current = schedules;

  const refresh = async () => {
    if (refreshing || schedules.loading) return;
    setRefreshing(true);
    try {
      await schedules.reload();
    } finally {
      setRefreshing(false);
    }
  };

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => setSuccess(null), 4000);
    return () => window.clearTimeout(timer);
  }, [success]);

  const set = <K extends keyof ScheduleForm>(key: K, value: ScheduleForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    if (
      formError?.field === key ||
      (formError?.field === "when" && (key === "date" || key === "time"))
    ) {
      setFormError(null);
    }
  };

  const openNew = () => {
    requestId.current = crypto.randomUUID();
    setForm(emptyScheduleForm());
    setFormError(null);
    setEditing("new");
    window.setTimeout(
      () => formRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }),
      50,
    );
  };
  const openEdit = useCallback((row: ScheduleRow) => {
    setForm(formFromRow(row));
    setFormError(null);
    setEditing(row);
    window.setTimeout(
      () => formRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }),
      50,
    );
  }, []);
  const close = () => {
    setEditing(null);
    setFormError(null);
  };

  const toggleDay = (day: number) =>
    set(
      "days",
      form.days.includes(day)
        ? form.days.filter((d) => d !== day)
        : [...form.days, day].sort((a, b) => a - b),
    );

  const submit = async () => {
    if (savingRef.current) return;
    const offlineAtSubmit=offline;

    if (!offlineAtSubmit && form.mode === "notify" && (phoneBlocked || (inShell && phone.status?.push !== "ready") || browserBlocked)) {
      setFormError({message: "Enable and register push notifications in Settings before scheduling a reminder on this device."}); return;
    }
    if (!offlineAtSubmit && form.mode === "email" && !canEmail) {
      setFormError({ message: "Connect Gmail with send access first (Settings → Mail)." });
      return;
    }
    const built = buildScheduleInput(form, editing && editing !== "new" ? editing.timezone : browserTimezone());
    if ("error" in built) {
      setFormError({ field: built.field, message: built.error });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setFormError(null);
    try {
      if (editing && editing !== "new") await schedules.update(editing.id, built.input);
      else await schedules.create({ ...built.input, request_id: requestId.current ?? (requestId.current = crypto.randomUUID()) });
      setSuccess(null);
      setEditing(null);
    } catch (caught) {
      setFormError({
        message: caught instanceof Error ? caught.message : "Could not save that schedule.",
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const showRuns = useCallback(
    async (id: string) => {
      if (openRuns === id) {
        setOpenRuns(null);
        return;
      }
      setOpenRuns(id);
      try {
        const rows = await scheduleRef.current.runs(id);
        setRuns((current) => ({ ...current, [id]: rows }));
      } catch {
        setRuns((current) => ({ ...current, [id]: "error" }));
      }
    },
    [openRuns],
  );

  const groups = useMemo(() => groupSchedules(schedules.items), [schedules.items]);
  const loading = schedules.loading || (refreshing && !schedules.items.length);
  const showStats =
    !loading && (!schedules.error || schedules.items.length > 0) && schedules.configured;
  const isEdit = Boolean(editing && editing !== "new");

  const hasItems = schedules.items.length > 0;
  const scheduleRows = useMemo(
    () =>
      [
        { key: "upcoming", label: "Upcoming", rows: groups.upcoming },
        { key: "done", label: "Done", rows: groups.done },
        { key: "other", label: "Other schedules", rows: groups.other },
      ]
        .filter((group) => group.rows.length || (group.key === "upcoming" && hasItems))
        .map((group) => (
          <section
            className="sched-group"
            key={group.key}
            aria-labelledby={`sched-group-${group.key}`}
          >
            <div className="sched-section-head" data-sched-motion-id={`heading-${group.key}`}>
              <h3 id={`sched-group-${group.key}`}>{group.label}</h3>
              <span>{group.rows.length}</span>
            </div>
            {!group.rows.length && (
              <div className="glass-card sched-group-empty">
                <CalendarClock size={18} /> No upcoming schedules
              </div>
            )}
            <ul className="sched-rows">
              {group.rows.map((row) => {
                const meta = TYPE_META[row.action_type] ?? TYPE_META.notify;
                const waiting=schedules.pending?.some(op=>op.entityId===row.id);
                const chip = waiting ? {tone:"muted",label:"Waiting to sync"} : status(row);
                const rowRuns = runs[row.id];
                const busy = busyId === row.id;
                const finishedOnce = row.recurrence === "once" && !row.next_run_at;
                const compact = group.key !== "upcoming";
                const isExpanded = !compact || expanded.has(row.id);
                const scheduleTime =
                  row.recurrence === "once" && finishedOnce ? `Was ${cadence(row)}` : cadence(row);
                const header = (
                  <>
                    <span className="sched-type-tile">
                      <meta.Icon size={20} />
                    </span>
                    <span className="sched-card-title">
                      <span className="sched-type">{meta.label}<PendingDot domain="schedules" id={row.id}/></span>
                      {compact && (
                        <>
                          <span className="sched-card-preview">{summary(row)}</span>
                          <span className="sched-compact-time">{scheduleTime}</span>
                        </>
                      )}
                    </span>
                    <span className={`sched-chip tone-${chip.tone}`}>{chip.label}</span>
                    {compact && (
                      <ChevronDown
                        size={17}
                        className={`sched-expand-icon ${isExpanded ? "rotated" : ""}`}
                      />
                    )}
                  </>
                );
                return (
                  <li
                    key={row.id}
                    className={`glass-card sched-row type-${row.action_type} ${compact ? "is-compact" : "is-upcoming"} ${isExpanded ? "is-expanded" : ""}`}
                    data-sched-motion-id={row.id}
                    {...rowSwipe}
                  >
                    {compact ? (
                      <button
                        type="button"
                        className="sched-row-top sched-card-toggle"
                        aria-expanded={isExpanded}
                        aria-controls={`sched-details-${row.id}`}
                        onClick={() => toggleExpanded(row.id)}
                      >
                        {header}
                      </button>
                    ) : (
                      <div className="sched-row-top">{header}</div>
                    )}
                    <div
                      id={`sched-details-${row.id}`}
                      className="sched-card-details"
                      inert={!isExpanded}
                      aria-hidden={!isExpanded}
                    >
                      <div className="sched-card-details-inner">
                        <p className="sched-row-text">{summary(row)}</p>
                        <div className="sched-row-meta">
                          {!compact && <span>{scheduleTime}</span>}
                          {row.recurrence !== "once" && row.enabled && row.next_run_at && (
                            <span>Next {when(row.next_run_at)}</span>
                          )}
                          {row.action_type === "email" &&
                            typeof row.action_payload?.to === "string" && (
                              <span>To {row.action_payload.to as string}</span>
                            )}
                        </div>
                        {!compact && (
                          <div className="sched-countdown">
                            <Clock3 size={14} /> <ScheduleCountdown next={row.next_run_at} />
                          </div>
                        )}
                        {chip.detail && <p className="sched-row-detail">{chip.detail}</p>}

                        <div className="sched-row-actions">
                          {isFormEditable(row) && (
                            <button
                              type="button"
                              className="sched-action"
                              onClick={() => openEdit(row)}
                              disabled={busy}
                            >
                              <Pencil size={14} /> {finishedOnce ? "Reschedule" : "Edit"}
                            </button>
                          )}
                          {!finishedOnce && (
                            <button
                              type="button"
                              className="sched-action"
                              disabled={busy}
                              onClick={async () => {
                                setBusyId(row.id);
                                try {
                                  await scheduleRef.current.setEnabled(row, !row.enabled);
                                } catch {
                                  /* surfaced by the hook's error banner */
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                            >
                              {row.enabled ? <Pause size={14} /> : <Play size={14} />}
                              {row.enabled
                                ? row.recurrence === "once"
                                  ? "Cancel"
                                  : "Pause"
                                : "Resume"}
                            </button>
                          )}
                          <button
                            type="button"
                            className="sched-action"
                            aria-expanded={openRuns === row.id}
                            onClick={() => void showRuns(row.id)}
                          >
                            <History size={14} /> History
                            <ChevronDown
                              size={13}
                              className={openRuns === row.id ? "rotated" : ""}
                            />
                          </button>
                          {confirmDelete === row.id ? (
                            <span className="sched-confirm">
                              <button
                                type="button"
                                className="sched-action danger"
                                disabled={busy}
                                onClick={async () => {
                                  setBusyId(row.id);
                                  try {
                                    await scheduleRef.current.remove(row.id);
                                  } catch {
                                    /* surfaced by the hook's error banner */
                                  } finally {
                                    setBusyId(null);
                                    setConfirmDelete(null);
                                  }
                                }}
                              >
                                {busy ? (
                                  <Loading variant="inline" size={13} />
                                ) : (
                                  <Trash2 size={14} />
                                )}{" "}
                                Delete
                              </button>
                              <button
                                type="button"
                                className="sched-action"
                                onClick={() => setConfirmDelete(null)}
                              >
                                Keep
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="sched-action"
                              aria-label={`Delete ${row.name}`}
                              onClick={() => setConfirmDelete(row.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>

                        {openRuns === row.id && (
                          <div className="sched-runs">
                            {!rowRuns && <Loading variant="inline" size={14} text="Loading…" />}
                            {rowRuns === "error" && <small>Could not load the history.</small>}
                            {Array.isArray(rowRuns) && !rowRuns.length && (
                              <small>It hasn’t run yet.</small>
                            )}
                            {Array.isArray(rowRuns) &&
                              rowRuns.map((run) => (
                                <div className={`sched-run status-${run.status}`} key={run.id}>
                                  <span className="sched-run-dot" aria-hidden="true" />
                                  <span className="sched-run-when">{when(run.ran_at)}</span>
                                  <span className="sched-run-status">
                                    {RUN_LABEL[run.status] ?? run.status}
                                  </span>
                                  {(run.detail || run.result) && (
                                    <span className="sched-run-detail">
                                      {[run.result, run.detail].filter(Boolean).join(" — ")}
                                    </span>
                                  )}
                                </div>
                              ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )),
    [
      groups,
      hasItems,
      expanded,
      runs,
      busyId,
      openRuns,
      confirmDelete,
      toggleExpanded,
      openEdit,
      showRuns,
    ],
  );

  return (
    <div className="page-content foundation-view schedules-view sched">
      <header className="page-heading sched-heading">
        <div>
          <div className="eyebrow muted-eyebrow">SCHEDULES</div>
          <h1>Later, handled.</h1>
          <p>A reminder, an AI task or an email — at the time you pick.</p>
        </div>
        {!editing && (
          <button
            className="primary-button sched-new"
            onClick={openNew}
            disabled={!schedules.configured}
          >
            <Plus size={17} />
            New
          </button>
        )}
      </header>

      <section
        className="sched-summary glass-card"
        aria-label="Schedule summary"
        aria-busy={loading}
      >
        <div className="sched-stat">
          <span>Upcoming</span>
          {loading ? (
            <SkeletonLine width={28} height={28} />
          ) : (
            <strong>{showStats ? <AnimatedNumber value={groups.upcoming.length}/> : "—"}</strong>
          )}
        </div>
        <div className="sched-stat">
          <span>Done</span>
          {loading ? (
            <SkeletonLine width={28} height={28} />
          ) : (
            <strong>{showStats ? <AnimatedNumber value={groups.done.length}/> : "—"}</strong>
          )}
        </div>
        <div className="sched-stat sched-stat-next">
          <span>Next run</span>
          {loading ? (
            <>
              <SkeletonLine width="85%" height={12} />
              <SkeletonLine width="58%" height={12} />
            </>
          ) : (
            <time dateTime={groups.next ?? undefined}>
              {!showStats ? "—" : groups.next ? when(groups.next) : "None scheduled"}
            </time>
          )}
        </div>
      </section>

      {!schedules.configured && (
        <div className="data-banner" role="status">
          Schedules need the backend configured — set VITE_API_URL.
        </div>
      )}
      {phoneBlocked && (
        <div className="data-banner data-banner-error" role="alert">
          Notifications are turned off for MyPro on this phone, so reminders can’t appear.
          <button type="button" className="sched-link" onClick={phone.fix}>
            {phone.status?.canAskAgain ? "Allow notifications" : "Open Android settings"}
          </button>
        </div>
      )}
      {success && (
        <div className="data-banner sched-success" role="status">
          <span className="sched-success-check"><Check size={15} /></span> {success}
        </div>
      )}

      {editing && (
        <section
          className="glass-card sched-form"
          ref={formRef}
          aria-label={isEdit ? "Edit schedule" : "New schedule"}
        >
          <div className="sched-form-head">
            <h2>{isEdit ? "Edit schedule" : "New schedule"}</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close"
              onClick={close}
              disabled={saving}
            >
              <X size={17} />
            </button>
          </div>

          <div className="sched-modes" role="radiogroup" aria-label="What should happen">
            {MODES.map((mode) => {
              const locked = mode.id === "email" && !canEmail && !offline;
              const selected = form.mode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-disabled={locked}
                  className={`sched-mode ${selected ? "selected" : ""} ${locked ? "locked" : ""}`}
                  disabled={isEdit && !selected}
                  onClick={() => {
                    if (locked) {
                      setFormError({ message: "Email needs Gmail connected with send access." });
                      return;
                    }
                    set("mode", mode.id);
                    setFormError(null);
                  }}
                >
                  <mode.Icon size={18} />
                  <strong>{mode.label}</strong>
                  <small>
                    {locked
                      ? gmail.loading
                        ? "Checking Gmail…"
                        : "Connect Gmail first"
                      : mode.hint}
                  </small>
                </button>
              );
            })}
          </div>

          {form.mode === "email" && !canEmail && !gmail.loading && !offline && (
            <div className="data-banner sched-inline-banner" role="status">
              Email schedules send from your Gmail, which isn’t connected with send access yet.
              {onOpenSettings && (
                <button type="button" className="sched-link" onClick={onOpenSettings}>
                  Open Settings → Mail
                </button>
              )}
            </div>
          )}

          {form.mode === "email" && (
            <label className={`sched-field ${formError?.field === "to" ? "invalid" : ""}`}>
              <span>Send to</span>
              <input
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="name@example.com"
                value={form.to}
                onChange={(event) => set("to", event.target.value)}
                onFocus={keepInView}
                aria-invalid={formError?.field === "to"}
              />
            </label>
          )}

          <label className={`sched-field ${formError?.field === "text" ? "invalid" : ""}`}>
            <span>
              {form.mode === "notify"
                ? "Remind me to…"
                : form.mode === "chat_message"
                  ? "What should the AI do?"
                  : "What should the email say?"}
            </span>
            <textarea
              rows={form.mode === "notify" ? 2 : 3}
              aria-describedby="schedule-text-limit"
              value={form.text}
              onChange={(event) => set("text", event.target.value)}
              onFocus={keepInView}
              aria-invalid={formError?.field === "text"}
              placeholder={
                form.mode === "notify"
                  ? "Call the dentist"
                  : form.mode === "chat_message"
                    ? "Summarise today's top tech news in five bullets"
                    : "Thank Priya for the interview and ask about next steps"
              }
            />
            <small id="schedule-text-limit">{form.text.length}/5,000 characters</small>
          </label>

          <div className="sched-field">
            <span>Repeat</span>
            <div className="sched-segment" role="radiogroup" aria-label="Repeat">
              {(
                [
                  ["once", "Once"],
                  ["daily", "Daily"],
                  ["weekly", "Weekly"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={form.repeat === id}
                  className={form.repeat === id ? "selected" : ""}
                  onClick={() => set("repeat", id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className={`sched-when ${form.repeat === "once" ? "" : "time-only"}`}>
            {form.repeat === "once" && (
              <label className={`sched-field ${formError?.field === "when" ? "invalid" : ""}`}>
                <span>Date</span>
                <input
                  type="date"
                  value={form.date}
                  onChange={(event) => set("date", event.target.value)}
                  aria-invalid={formError?.field === "when"}
                />
              </label>
            )}
            <label className={`sched-field ${formError?.field === "when" ? "invalid" : ""}`}>
              <span>Time</span>
              <input
                type="time"
                value={form.time}
                onChange={(event) => set("time", event.target.value)}
                aria-invalid={formError?.field === "when"}
              />
            </label>
          </div>

          {form.repeat === "weekly" && (
            <div className={`sched-field ${formError?.field === "days" ? "invalid" : ""}`}>
              <span>On</span>
              <div className="sched-days">
                {DAYS.map((label, day) => (
                  <button
                    key={label}
                    type="button"
                    className={form.days.includes(day) ? "selected" : ""}
                    onClick={() => toggleDay(day)}
                    aria-pressed={form.days.includes(day)}
                    aria-label={label}
                  >
                    {label.slice(0, 2)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {form.mode === "email" && (
            <p className="sched-note">The draft waits for your approval before Gmail sends it.</p>
          )}

          <p className="sched-note">
            Times are in {editing && editing !== "new" ? editing.timezone : browserTimezone()}.
            {form.mode === "chat_message" &&
              " The reply appears in your AI chat and you’ll get a notification."}
            {form.mode === "email" && canEmail && " Approval is required before sending."}
          </p>

          {(phoneBlocked || browserBlocked || (inShell && phone.status?.push !== "ready")) && form.mode !== "notify" && (
            <p className="sched-note" role="status">Push is not ready on this device. Results will still appear in chat or approvals.</p>
          )}
          {formError && (
            <div className="data-banner data-banner-error" role="alert">
              {formError.message}
            </div>
          )}

          <div className="sched-actions">
            <button className="secondary-button" onClick={close} disabled={saving}>
              Cancel
            </button>
            <button
              className="primary-button"
              onClick={submit}
              disabled={saving || (form.mode === "email" && !canEmail && !offline)}
            >
              {saving ? <Loading variant="inline" size={16} /> : <Check size={16} />}
              {saving ? "Saving…" : isEdit ? "Save" : "Schedule"}
            </button>
          </div>
        </section>
      )}

      <section className="sched-list" aria-busy={loading || refreshing}>
        <div className="sched-list-head">
          <h2>Your schedules</h2>
          <button
            type="button"
            className={`icon-button sched-refresh ${loading || refreshing ? "is-refreshing" : ""}`}
            aria-label={loading || refreshing ? "Refreshing schedules" : "Refresh"}
            disabled={loading || refreshing || !schedules.configured}
            onClick={() => void refresh()}
          >
            <RotateCw size={17} />
          </button>
        </div>

        {schedules.pending?.filter(op=>op.blocked).map(op=><div key={op.id} className="sched-row glass-card" role="status">
          <span className="sched-type">Review saved schedule <PendingDot domain="schedules" id={op.entityId}/></span>
          <p className="sched-message">{(op.change.projection as ScheduleRow|null)?.name??"Schedule change"}</p>
          <p className="page-meta">The time may have passed or the schedule changed elsewhere. Choose a new time or discard this change; nothing will be sent automatically.</p>
          <button type="button" className="sched-link" onClick={async()=>{if(window.confirm("Discard this saved change and later edits to the same schedule, then choose a new time? The cloud schedule is unchanged.")){if(await outbox.discardBlocked(op.id)){const row=op.change.projection as ScheduleRow|null;if(row){const existing=schedules.items.find(r=>r.id===row.id);if(existing)openEdit(existing);else{openNew();setForm({...formFromRow(row),date:emptyScheduleForm().date,time:emptyScheduleForm().time});}}}}}}>Choose new time</button>
          <button type="button" className="sched-link" onClick={()=>{if(window.confirm("Discard this unsynced change and later edits to the same schedule?"))void outbox.discardBlocked(op.id);}}>Discard</button>
        </div>)}
        {loading ? (
          <div className="sched-group" role="status" aria-label="Loading your schedules">
            <div className="sched-section-head">
              <SkeletonLine width={90} height={18} />
              <SkeletonLine width={20} height={14} />
            </div>
            <div className="sched-rows">
              {[0, 1].map((index) => (
                <div className="glass-card sched-row sched-skeleton-card" key={index}>
                  <div className="sched-row-top">
                    <SkeletonBlock width={40} height={40} />
                    <SkeletonLine width="32%" height={15} />
                    <SkeletonLine width={70} height={20} radius={20} />
                  </div>
                  <SkeletonLine width="92%" height={18} />
                  <SkeletonLine width="60%" height={18} />
                  <SkeletonLine width="58%" height={14} />
                  <SkeletonBlock width={98} height={26} radius={20} />
                  <div className="sched-row-actions">
                    <SkeletonBlock width={66} height={36} radius={20} />
                    <SkeletonBlock width={82} height={36} radius={20} />
                    <SkeletonBlock width={82} height={36} radius={20} />
                    <SkeletonBlock width={36} height={36} radius={20} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : !schedules.items.length && !schedules.error && schedules.configured ? (
          <div className="glass-card sched-empty">
            <EmptyState
              icon={<CalendarClock size={30} />}
              message="Nothing scheduled yet. Plan a reminder, AI task or email for later."
              actionLabel={!editing ? "New schedule" : undefined}
              onAction={!editing ? openNew : undefined}
            />
          </div>
        ) : (
          <ScheduleMotionList>{scheduleRows}</ScheduleMotionList>
        )}
      </section>
    </div>
  );
}
