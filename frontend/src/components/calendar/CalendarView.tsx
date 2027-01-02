/**
 * The Calendar: one Month view, with the selected day's schedule beneath it.
 *
 * Day and Week used to be separate views; their jobs now live here — the grid
 * says *which* days are busy (colour-coded dots), and tapping a day lists
 * everything on it in order, with its reminder and quick actions.
 *
 * Everything shown comes from one list (`useAgenda`): calendar events and
 * reminders (one table, `kind`), plus one-off "Remind me" reminders made in
 * Schedules, which can be edited or deleted from here too.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  AlarmClock,
  ArrowLeft,
  ArrowRight,
  Bell,
  CalendarDays,
  Check,
  ChevronRight,
  MapPin,
  Plus,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import "./calendar-loading.css";
import { AnimatePresence } from "framer-motion";
import { DateTimeSheet, PickerField, PickerSheet, ReminderSheet } from "./CalendarPickers";
import {
  choiceError,
  choiceMoment,
  eventAnchor,
  formatReminderDate,
  reminderWords,
  type ReminderChoice,
  type CalendarRecurrence,
} from "../../lib/calendarReminder";
import {
  dateKeyOf,
  describeEventTime,
  effectiveLead,
  eventActionState,
  eventPhaseOf,
  groupByDate,
  isoDate,
  leadLabel,
  remindAt,
  timeInputValue,
  timeLabel,
  type CalEvent,
  type CalKind,
  type NewEventInput,
} from "../../lib/useCalendar";
import { dayOrder, useAgenda } from "../../lib/useAgenda";
import { MonthDeck } from "./MonthDeck";
import { buildScheduleInput, formFromRow } from "../../lib/useSchedules";
import type { DeepLinkFocus } from "../../App";

const WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

/** Tone → accent colour, used only under Color Mode (monochrome otherwise). */
const TONE_COLORS: Record<string, string> = {
  lavender: "#b69af5",
  mint: "#83d9b0",
  blue: "#71b7f5",
  peach: "#f5b266",
  cyan: "#70dce5",
  coral: "#f28b82",
};
const toneVar = (tone: string) => ({ ["--tone" as string]: TONE_COLORS[tone] ?? "#b69af5" });

/** The sheet's form — one shape for both kinds. */
interface ItemForm {
  kind: CalKind;
  title: string;
  date: string;
  time: string;
  endTime: string;
  allDay: boolean;
  choice: ReminderChoice;
  recurrence: CalendarRecurrence;
  reminderChanged: boolean;
  /** Location for an event, note for a reminder. */
  extra: string;
}

type SheetState =
  | { open: false }
  | { open: true; mode: "create" }
  | { open: true; mode: "edit"; item: CalEvent };

const pad2 = (n: number) => String(n).padStart(2, "0");
const nowTime = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** A new item's default time: the next quarter hour, an hour out, today. */
function defaultStart(now = new Date()): Date {
  const at = new Date(now.getTime() + 60 * 60_000);
  at.setMinutes(Math.ceil(at.getMinutes() / 15) * 15, 0, 0);
  return at;
}

function blankForm(date: string, kind: CalKind = "reminder"): ItemForm {
  const today = date === isoDate(new Date());
  const start = defaultStart();
  return {
    kind,
    title: "",
    date: today ? isoDate(start) : date,
    time: today ? nowTime(start) : "09:00",
    endTime: "",
    allDay: false,
    choice: { mode: "offset", minutes: kind === "event" ? 60 : 0 },
    recurrence: "once",
    reminderChanged: true,
    extra: "",
  };
}

function formFromItem(item: CalEvent): ItemForm {
  return {
    kind: item.kind ?? "event",
    title: item.title,
    date: dateKeyOf(item),
    time: item.allDay ? "09:00" : timeInputValue(item.startsAt),
    endTime: item.allDay ? "" : timeInputValue(item.endsAt),
    allDay: item.allDay,
    choice: item.reminderChoice ?? { mode: "offset", minutes: effectiveLead(item) },
    recurrence: item.recurrence ?? "once",
    reminderChanged: false,
    extra: (item.kind === "reminder" ? item.note : item.location) ?? "",
  };
}

function toInput(form: ItemForm): NewEventInput {
  return {
    kind: form.kind,
    title: form.title,
    date: form.date,
    startTime: form.allDay ? undefined : form.time,
    endTime: form.kind === "event" && !form.allDay ? form.endTime || undefined : undefined,
    allDay: form.allDay,
    location: form.kind === "event" ? form.extra : undefined,
    note: form.kind === "reminder" ? form.extra : undefined,
    reminderChoice: form.reminderChanged ? form.choice : undefined,
    recurrence: form.reminderChanged ? form.recurrence : undefined,
  };
}

const fmtWhen = formatReminderDate;

export function CalendarView({ focus }: { focus?: DeepLinkFocus }) {
  const [refDate, setRefDate] = useState(() => new Date());
  const agenda = useAgenda(refDate);
  const { items, loading, error, calendar, schedules } = agenda;
  // Wait for the initial reminder list as well as calendar events, but keep
  // useAgenda's existing non-blocking Schedules failure policy.
  const gridLoading = loading || schedules.loading;
  const gridError = !gridLoading && Boolean(error) && !calendar.savedAt;
  const todayIso = isoDate(new Date());
  const [selectedIso, setSelectedIso] = useState(todayIso);
  const byDate = useMemo(() => groupByDate(items), [items]);

  const year = refDate.getFullYear();
  const month = refDate.getMonth();
  const monthTitle = refDate.toLocaleDateString(undefined, { month: "long", year: "numeric" });

  /** Page a month; keep the selection inside the month on screen. */
  const shiftMonth = (dir: 1 | -1) => {
    const next = new Date(year, month + dir, 1);
    setRefDate(next);
    const prefix = isoDate(next).slice(0, 7);
    setSelectedIso(todayIso.startsWith(prefix) ? todayIso : isoDate(next));
  };
  const goToday = () => {
    setRefDate(new Date());
    setSelectedIso(todayIso);
  };

  // --- The sheet: Quick Add, edit, or details ------------------------------
  const [sheet, setSheet] = useState<SheetState>({ open: false });
  const [form, setForm] = useState<ItemForm>(() => blankForm(todayIso));
  const [busy, setBusy] = useState<null | "save" | "delete" | "done">(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [picker, setPicker] = useState<
    "date" | "time" | "endTime" | "reminder" | "recurrence" | null
  >(null);
  const pickerHistory = useRef<string | null>(null);
  const openPicker = (next: NonNullable<typeof picker>) => {
    if (pickerHistory.current) return;
    const key = Math.random().toString(36).slice(2);
    pickerHistory.current = key;
    window.history.pushState(
      { ...window.history.state, calendarPicker: key },
      "",
      window.location.href,
    );
    setPicker(next);
  };
  const closePicker = () => {
    const key = pickerHistory.current;
    if (picker === null) return;
    setPicker(null);
    if (key && window.history.state?.calendarPicker === key) window.history.back();
    else pickerHistory.current = null;
  };
  useEffect(() => {
    const pop = () => {
      if (pickerHistory.current) {
        pickerHistory.current = null;
        setPicker(null);
      }
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // The sheet's "now" ticks while open, so an item that starts while you look
    // at it switches to its started state on its own.
    if (!sheet.open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [sheet.open]);

  const openCreate = () => {
    const date = selectedIso < todayIso ? todayIso : selectedIso;
    setForm(blankForm(date));
    setFormError(null);
    setSheet({ open: true, mode: "create" });
  };
  const openItem = (item: CalEvent) => {
    setForm(formFromItem(item));
    setFormError(null);
    setSheet({ open: true, mode: "edit", item });
  };
  const closeSheet = () => {
    if (busy || pickerHistory.current) return;
    setSheet({ open: false });
  };
  const setField = <K extends keyof ItemForm>(key: K, value: ItemForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const editing = sheet.open && sheet.mode === "edit" ? sheet.item : null;
  // Keep the sheet's item in step with the list (e.g. after "Mark done").
  const live = editing ? (items.find((i) => i.id === editing.id) ?? editing) : null;
  const fromSchedule = live?.source === "schedule";
  const scheduleRow = live ? agenda.scheduleFor(live) : undefined;
  const action = live && !fromSchedule ? eventActionState(live, now) : null;
  const phase = live ? eventPhaseOf(live, now) : null;
  const scheduleSent = Boolean(
    fromSchedule && live && (live.completedAt || new Date(live.startsAt).getTime() <= now),
  );
  const locked =
    Boolean(live) &&
    (fromSchedule ? scheduleSent : Boolean(action && (!action.editable || action.completed)));

  // --- Validation ----------------------------------------------------------
  const isCreate = sheet.open && sheet.mode === "create";
  const anchor = eventAnchor(form.date, form.time, form.allDay);
  const initialForm = live ? formFromItem(live) : null;
  const timingChanged =
    !initialForm ||
    form.date !== initialForm.date ||
    form.time !== initialForm.time ||
    form.allDay !== initialForm.allDay ||
    form.recurrence !== initialForm.recurrence;
  const timeMissing = !form.allDay && !form.time;
  const endBeforeStart =
    form.kind === "event" &&
    !form.allDay &&
    !!form.endTime &&
    !!form.time &&
    form.endTime <= form.time;
  const alertAt = choiceMoment(form.choice, anchor);
  const reminderValidation =
    !fromSchedule && (form.reminderChanged || timingChanged)
      ? form.recurrence !== "once" && form.choice.mode === "exact"
        ? "Choose a relative reminder for repeating items."
        : choiceError(form.choice, anchor, now)
      : null;
  const validation = !anchor
    ? "Choose a valid date and time."
    : timingChanged && anchor.getTime() <= now
      ? "That time has already passed."
      : endBeforeStart
        ? "The end time has to be after the start."
        : reminderValidation;
  const invalid = !form.title.trim() || timeMissing || Boolean(validation);

  const run = async (
    kind: "save" | "delete" | "done",
    work: () => Promise<void>,
    fallback: string,
  ) => {
    setBusy(kind);
    setFormError(null);
    try {
      await work();
      setSheet({ open: false });
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : fallback);
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run(
      "save",
      async () => {
        if (!fromSchedule && (form.reminderChanged || timingChanged)) {
          const problem = choiceError(form.choice, anchor, Date.now());
          if (problem) throw new Error(problem);
        }
        if (fromSchedule && scheduleRow) {
          // A Schedules reminder keeps living in Schedules: rebuild its whole
          // row from the form (PATCH validates the full schedule).
          const base = formFromRow(scheduleRow);
          const built = buildScheduleInput(
            { ...base, text: form.title, date: form.date, time: form.time, repeat: "once" },
            scheduleRow.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
          );
          if ("error" in built) throw new Error(built.error);
          await schedules.update(scheduleRow.id, built.input);
        } else if (live) {
          await calendar.updateEvent(live.id, {
            ...toInput({
              ...form,
              reminderChanged:
                form.reminderChanged || (timingChanged && Boolean(live.reminderChoice)),
            }),
            preserveSeriesAnchor:
              !timingChanged && !form.reminderChanged && form.endTime === initialForm?.endTime,
          });
        } else {
          await calendar.createEvent(toInput(form));
          setSelectedIso(form.date);
        }
      },
      "Could not save that.",
    );

  const remove = (item: CalEvent) =>
    item.source === "schedule" && item.scheduleId
      ? schedules.remove(item.scheduleId)
      : calendar.deleteEvent(item.id);

  const toggleDone = (item: CalEvent) =>
    item.completedAt ? calendar.uncompleteEvent(item.id) : calendar.completeEvent(item.id);

  // --- Deep link: open the item a notification was tapped on ---------------
  const focusHandled = useRef(-1);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!focus?.event || focus.token === focusHandled.current) return;
    focusHandled.current = focus.token;
    const when = focus.at ? new Date(focus.at) : null;
    if (when && !Number.isNaN(when.getTime())) {
      setRefDate(when);
      setSelectedIso(isoDate(when));
    }
    setPendingFocus(focus.event);
  }, [focus]);
  useEffect(() => {
    if (!pendingFocus || loading) return;
    const match = items.find(
      (i) =>
        i.id === pendingFocus ||
        i.scheduleId === pendingFocus ||
        (i.seriesId === pendingFocus &&
          (!focus?.at || dateKeyOf(i) === isoDate(new Date(focus.at)))),
    );
    if (match) {
      setSelectedIso(dateKeyOf(match));
      openItem(match);
    }
    // Found or not, stop after the first settled load.
    setPendingFocus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, loading, pendingFocus]);

  const selectedItems = dayOrder(byDate.get(selectedIso) ?? []);
  const selectedDate = new Date(`${selectedIso}T00:00:00`);

  return (
    <div className="page-content calendar-view cal-view">
      <header className="page-heading">
        <div>
          <div className="eyebrow muted-eyebrow">CALENDAR</div>
          <h1>{monthTitle}</h1>
        </div>
      </header>

      <div className="cal-toolbar" role="toolbar" aria-label="Calendar navigation">
        <div className="cal-nav">
          <button
            type="button"
            className="cal-tool cal-tool-icon"
            aria-label="Previous month"
            onClick={() => shiftMonth(-1)}
          >
            <ArrowLeft size={18} />
          </button>
          <button type="button" className="cal-tool cal-tool-today" onClick={goToday}>
            Today
          </button>
          <button
            type="button"
            className="cal-tool cal-tool-icon"
            aria-label="Next month"
            onClick={() => shiftMonth(1)}
          >
            <ArrowRight size={18} />
          </button>
        </div>
        <button type="button" className="cal-tool cal-tool-new" onClick={openCreate}>
          <Plus size={17} /> New
        </button>
      </div>

      {Boolean(calendar.pending) && <div className="data-banner" role="status">Calendar changes saved on this device. Supported Android drafts may have a local alarm; other reminders change only after sync.</div>}
      {Boolean(calendar.needsReview) && <div className="data-banner data-banner-error" role="alert">A calendar change needs review. It is retained on this device.</div>}
      {(calendar.savedAt || schedules.savedAt) && <div className="data-banner" role="status">Showing saved agenda. Refresh when connected.</div>}
      <div className="cal-layout">
        <MonthDeck
          year={year}
          month={month}
          onShift={shiftMonth}
          render={(y, m) => (
            <MonthGrid
              year={y}
              month={m}
              byDate={byDate}
              todayIso={todayIso}
              selectedIso={selectedIso}
              onSelect={setSelectedIso}
              loading={y === year && m === month && gridLoading}
              failed={y === year && m === month && gridError}
              onRetry={calendar.reload}
            />
          )}
        />
        <DayPanel
          date={selectedDate}
          isToday={selectedIso === todayIso}
          items={selectedItems}
          incomplete={gridLoading || gridError}
          onOpen={openItem}
          onAdd={openCreate}
          onDelete={remove}
          onToggleDone={toggleDone}
        />
      </div>

      {sheet.open && (
        <div className="modal-backdrop" onMouseDown={closeSheet}>
          <div
            className="event-modal cal-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={isCreate ? "Quick add" : "Edit item"}
            onMouseDown={(e) => e.stopPropagation()}
            inert={picker !== null}
          >
            <div className="modal-heading">
              <div>
                <span className="section-kicker">
                  {isCreate
                    ? "QUICK ADD"
                    : fromSchedule
                      ? "FROM SCHEDULES"
                      : action?.completed
                        ? "COMPLETED"
                        : phase === "live"
                          ? "HAPPENING NOW"
                          : phase === "ended"
                            ? "ENDED"
                            : form.kind === "reminder"
                              ? "EDIT REMINDER"
                              : "EDIT EVENT"}
                </span>
                <h2>
                  {isCreate
                    ? form.kind === "reminder"
                      ? "New reminder"
                      : "New event"
                    : locked
                      ? live?.title || "Item"
                      : form.kind === "reminder"
                        ? "Change this reminder"
                        : "Change this event"}
                </h2>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={closeSheet}>
                <X size={18} />
              </button>
            </div>

            {locked && live ? (
              <ItemDetails item={live} sent={scheduleSent} action={action} phase={phase} />
            ) : (
              <>
                {!fromSchedule && (
                  <div className="cal-kind-switch" role="radiogroup" aria-label="Type">
                    {(["reminder", "event"] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={form.kind === k}
                        className={form.kind === k ? "selected" : ""}
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            kind: k,
                            // Switching kind on a fresh form adopts that kind's usual lead.
                            choice: isCreate
                              ? { mode: "offset", minutes: k === "event" ? 60 : 0 }
                              : f.choice,
                          }))
                        }
                      >
                        {k === "reminder" ? <AlarmClock size={15} /> : <CalendarDays size={15} />}
                        {k === "reminder" ? "Reminder" : "Event"}
                      </button>
                    ))}
                  </div>
                )}
                <label className="field-label">
                  TITLE
                  <input
                    value={form.title}
                    onChange={(e) => setField("title", e.target.value)}
                    placeholder={
                      form.kind === "reminder" ? "What should I remind you about?" : "Event title"
                    }
                    autoFocus={isCreate}
                    maxLength={300}
                  />
                </label>
                <div className="field-grid">
                  <PickerField
                    label="DATE"
                    value={
                      form.date
                        ? new Date(form.date + "T12:00:00").toLocaleDateString("en-GB")
                        : "Choose date"
                    }
                    onClick={() => openPicker("date")}
                  />
                  <PickerField
                    label={form.kind === "event" ? "STARTS" : "TIME"}
                    icon="clock"
                    value={
                      form.allDay
                        ? "All day"
                        : anchor
                          ? timeLabel(anchor.toISOString())
                          : "Choose time"
                    }
                    disabled={form.allDay}
                    onClick={() => openPicker("time")}
                  />
                </div>
                {!fromSchedule && (
                  <label className="cal-switch-row">
                    <span>
                      <strong>All day</strong>
                      <small>
                        {form.allDay ? "Reminds the morning of, at 9 AM" : "No specific time"}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      className="cal-switch"
                      checked={form.allDay}
                      onChange={(e) => {
                        const allDay = e.target.checked;
                        setForm((f) => ({
                          ...f,
                          allDay,
                          reminderChanged: true,
                        }));
                      }}
                    />
                  </label>
                )}
                {form.kind === "event" && !form.allDay && (
                  <PickerField
                    label="ENDS (OPTIONAL)"
                    icon="clock"
                    value={
                      form.endTime
                        ? timeLabel(new Date(form.date + "T" + form.endTime + ":00").toISOString())
                        : "No end time"
                    }
                    onClick={() => openPicker("endTime")}
                  />
                )}
                {!fromSchedule && (
                  <>
                    <PickerField
                      label="REMIND ME"
                      icon="bell"
                      value={reminderWords(form.choice, form.allDay)}
                      onClick={() => openPicker("reminder")}
                    />
                    <PickerField
                      label="REPEAT"
                      icon="repeat"
                      value={
                        form.recurrence === "once"
                          ? "Does not repeat"
                          : form.recurrence[0].toUpperCase() + form.recurrence.slice(1)
                      }
                      onClick={() => openPicker("recurrence")}
                    />
                    {live?.seriesId && (
                      <p className="cal-alert-hint">
                        Changes and deletion apply to the series, not just this occurrence.
                      </p>
                    )}
                  </>
                )}
                {!fromSchedule && (
                  <label className="field-label">
                    {form.kind === "event" ? "LOCATION (OPTIONAL)" : "NOTE (OPTIONAL)"}
                    <input
                      value={form.extra}
                      onChange={(e) => setField("extra", e.target.value)}
                      placeholder={
                        form.kind === "event" ? "Where is it?" : "Anything to remember with it"
                      }
                      maxLength={300}
                    />
                  </label>
                )}
                {alertAt && !validation && !fromSchedule && (
                  <p className="cal-alert-hint">
                    <Bell size={14} />
                    {alertAt.getTime() <= now
                      ? `Reminder was set for ${fmtWhen(alertAt)}.`
                      : `You’ll be reminded ${fmtWhen(alertAt)}.`}
                  </p>
                )}
                {fromSchedule && (
                  <p className="cal-alert-hint">
                    <AlarmClock size={14} /> Set in Schedules — changes here update it there.
                  </p>
                )}
              </>
            )}

            {validation && !locked && (
              <p className="composer-error" role="alert">
                {validation}
              </p>
            )}
            {formError && <p className="composer-error">{formError}</p>}

            <div className={`modal-footer ${locked ? "event-footer-readonly" : ""}`}>
              {live && (
                <button
                  type="button"
                  className="secondary-button event-delete-button"
                  onClick={() => run("delete", () => remove(live), "Could not delete that.")}
                  disabled={busy !== null}
                  aria-busy={busy === "delete"}
                >
                  <Trash2 size={15} /> {busy === "delete" ? "Deleting…" : "Delete"}
                </button>
              )}
              <button
                type="button"
                className="secondary-button"
                onClick={closeSheet}
                disabled={busy !== null}
              >
                {locked ? "Close" : "Cancel"}
              </button>
              {live && action && (action.completed || action.canComplete) && (
                <button
                  type="button"
                  className={`${action.completed ? "secondary-button" : "primary-button"} event-done-button`}
                  onClick={() => run("done", () => toggleDone(live), "Could not update that.")}
                  disabled={busy !== null}
                  aria-busy={busy === "done"}
                >
                  {action.completed ? (
                    "Mark not done"
                  ) : (
                    <>
                      <Check size={15} /> Mark done
                    </>
                  )}
                </button>
              )}
              {!locked && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={save}
                  disabled={busy !== null || invalid}
                  aria-busy={busy === "save"}
                >
                  {busy === "save"
                    ? "Saving…"
                    : live
                      ? "Save changes"
                      : form.kind === "reminder"
                        ? "Add reminder"
                        : "Add event"}
                </button>
              )}
            </div>
          </div>
          <AnimatePresence>
            {picker === "reminder" && (
              <ReminderSheet
                key="reminder"
                choice={form.choice}
                anchor={anchor}
                allDay={form.allDay}
                recurring={form.recurrence !== "once"}
                onClose={closePicker}
                onDone={(choice) => {
                  setForm((f) => ({ ...f, choice, reminderChanged: true }));
                  closePicker();
                }}
              />
            )}
            {(picker === "date" || picker === "time" || picker === "endTime") && (
              <DateTimeSheet
                key={picker}
                type={picker === "date" ? "date" : "time"}
                value={form[picker]}
                optional={picker === "endTime"}
                onClose={closePicker}
                onDone={(v) => {
                  setField(picker, v);
                  closePicker();
                }}
              />
            )}
            {picker === "recurrence" && (
              <PickerSheet key="recurrence" title="Repeat" onClose={closePicker}>
                <div className="cal-picker-presets">
                  {(["once", "daily", "weekly", "monthly"] as const).map((r) => (
                    <button
                      type="button"
                      key={r}
                      className={r === form.recurrence ? "selected" : ""}
                      onClick={() => {
                        setForm((f) => ({
                          ...f,
                          recurrence: r,
                          reminderChanged: true,
                          choice: f.choice,
                        }));
                        closePicker();
                      }}
                    >
                      {r === "once" ? "Does not repeat" : r[0].toUpperCase() + r.slice(1)}
                    </button>
                  ))}
                </div>
              </PickerSheet>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------ */

type GridLoadingPhase = "idle" | "wave" | "reveal" | "fade";

/** Visual-only delay/exit; never changes the agenda's request or cache. */
function useGridLoadingPhase(loading: boolean, failed: boolean, monthKey: string): GridLoadingPhase {
  const [phase, setPhase] = useState<GridLoadingPhase>("idle");
  const wave = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (loading) {
      wave.current = null;
      setPhase("idle");
      const timer = window.setTimeout(() => {
        wave.current = monthKey;
        setPhase("wave");
      }, 200);
      return () => window.clearTimeout(timer);
    }

    if (wave.current !== monthKey) {
      setPhase("idle");
      return;
    }

    wave.current = null;
    setPhase(failed ? "fade" : "reveal");
    const timer = window.setTimeout(() => setPhase("idle"), 490);
    return () => window.clearTimeout(timer);
  }, [loading, failed, monthKey]);

  return phase;
}

function MonthGrid({
  year,
  month,
  byDate,
  todayIso,
  selectedIso,
  onSelect,
  loading,
  failed,
  onRetry,
}: {
  year: number;
  month: number;
  byDate: Map<string, CalEvent[]>;
  todayIso: string;
  selectedIso: string;
  onSelect: (iso: string) => void;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const phase = useGridLoadingPhase(loading, failed, `${year}-${month}`);
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7; // Monday first
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  // Only as many rows as the month needs — no trailing blank week.
  const cells = Math.ceil((offset + daysInMonth) / 7) * 7;
  const populated = Array.from({ length: daysInMonth }, (_, i) =>
    byDate.get(isoDate(new Date(year, month, i + 1)))?.length ?? 0,
  ).filter(Boolean).length;
  // Stagger populated dates only; even a fully booked month finishes in 490ms.
  const revealStep = Math.min(20, 240 / Math.max(1, populated - 1));
  let revealIndex = 0;

  return (
    <div className="glass-card cal-month">
      <div className="cal-weekdays" aria-hidden="true">
        {WEEKDAYS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="cal-grid-frame">
        <div className={`cal-grid cal-grid-${phase}${loading ? " is-loading" : ""}`} role="grid" aria-busy={loading}>
          {Array.from({ length: cells }, (_, index) => {
            const dayNum = index - offset + 1;
            if (dayNum < 1 || dayNum > daysInMonth) return <span key={index} className="cal-cell cal-cell-empty" />;
            const date = new Date(year, month, dayNum);
            const iso = isoDate(date);
            const dayItems = dayOrder(byDate.get(iso) ?? []);
            const open = dayItems.filter((i) => !i.completedAt);
            const timing = {
              "--cal-wave-delay": `${(Math.floor(index / 7) + index % 7) * 65}ms`,
              "--cal-reveal-delay": `${140 + (dayItems.length ? revealIndex++ * revealStep : 0)}ms`,
            } as CSSProperties;
            const label = `${date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}${
              !loading && dayItems.length ? `, ${dayItems.length} ${dayItems.length === 1 ? "item" : "items"}` : ""
            }`;
            return (
              <button
                type="button"
                key={iso}
                role="gridcell"
                aria-selected={iso === selectedIso}
                aria-label={label}
                className={`cal-cell ${iso === todayIso ? "is-today" : ""} ${iso === selectedIso ? "is-selected" : ""} ${
                  iso < todayIso ? "is-past" : ""
                }`}
                onClick={() => onSelect(iso)}
                style={timing}
              >
                {phase !== "idle" && <span className="cal-load-wave" aria-hidden="true" />}
                <span className="cal-day-num">{dayNum}</span>
                <span className="cal-dots" aria-hidden="true">
                  {(open.length ? open : dayItems).slice(0, 3).map((item) => (
                    <i
                      key={item.id}
                      className={`cal-dot ${item.kind === "reminder" ? "is-reminder" : ""} ${item.completedAt ? "is-done" : ""}`}
                      style={toneVar(item.tone)}
                    />
                  ))}
                </span>
                <span className="cal-cell-titles" aria-hidden="true">
                  {dayItems.slice(0, 2).map((item) => (
                    <span key={item.id} className={item.completedAt ? "is-done" : ""} style={toneVar(item.tone)}>
                      {item.title}
                    </span>
                  ))}
                  {dayItems.length > 2 && <small>+{dayItems.length - 2} more</small>}
                </span>
              </button>
            );
          })}
        </div>
        {failed && (
          <div className="cal-grid-retry" role="alert">
            <span>Could not load calendar.</span>
            <button type="button" onClick={onRetry}>Retry</button>
          </div>
        )}
      </div>
      <div className="cal-legend" aria-hidden="true">
        <span>
          <i className="cal-dot" style={toneVar("lavender")} /> Event
        </span>
        <span>
          <i className="cal-dot is-reminder" style={toneVar("cyan")} /> Reminder
        </span>
      </div>
    </div>
  );
}

function DayPanel({
  date,
  isToday,
  items,
  incomplete,
  onOpen,
  onAdd,
  onDelete,
  onToggleDone,
}: {
  date: Date;
  isToday: boolean;
  items: CalEvent[];
  incomplete: boolean;
  onOpen: (item: CalEvent) => void;
  onAdd: () => void;
  onDelete: (item: CalEvent) => Promise<void>;
  onToggleDone: (item: CalEvent) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();
  // A pending "Delete?" expires on its own.
  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const act = async (item: CalEvent, work: () => Promise<void>) => {
    setWorking(item.id);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn’t work. Try again.");
    } finally {
      setWorking(null);
      setConfirming(null);
    }
  };

  const heading = isToday
    ? "Today"
    : date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

  return (
    <section className="glass-card cal-day" aria-live="polite">
      <div className="cal-day-head">
        <div>
          <span className="section-kicker">{isToday ? date.toLocaleDateString(undefined, { weekday: "long" }).toUpperCase() : "SELECTED DAY"}</span>
          <h2>{heading}</h2>
        </div>
        <span className="cal-day-count" style={incomplete && items.length === 0 ? { visibility: "hidden" } : undefined}>
          {items.length} {items.length === 1 ? "item" : "items"}
        </span>
      </div>
      {error && (
        <p className="composer-error" role="alert">
          {error}
        </p>
      )}
      {items.length === 0 ? (
        <button type="button" className="cal-day-empty" onClick={onAdd} disabled={incomplete} style={incomplete ? { visibility: "hidden" } : undefined}>
          <span>Nothing scheduled.</span>
          <strong>
            <Plus size={15} /> Add a reminder or event
          </strong>
        </button>
      ) : (
        <ul className="cal-day-list">
          {items.map((item) => {
            const state = item.source === "schedule" ? null : eventActionState(item, now);
            const canToggle = Boolean(state && (state.completed || state.canComplete));
            const lead = effectiveLead(item);
            const extra = item.kind === "reminder" ? item.note : item.location;
            const busy = working === item.id;
            return (
              <li
                key={item.id}
                className={`cal-item ${item.completedAt ? "is-done" : ""} ${item.kind === "reminder" ? "is-reminder" : ""}`}
                style={toneVar(item.tone)}
              >
                <button type="button" className="cal-item-main" onClick={() => onOpen(item)}>
                  <time className="cal-item-time">
                    {item.allDay ? (
                      <strong>All day</strong>
                    ) : (
                      <>
                        <strong>{timeLabel(item.startsAt).replace(/\s?[AP]M$/i, "")}</strong>
                        <span>{(timeLabel(item.startsAt).match(/[AP]M$/i) ?? [""])[0]}</span>
                      </>
                    )}
                  </time>
                  <span className="cal-item-body">
                    <strong>
                      {item.completedAt ? <Check size={13} className="event-done-tick" /> : null}
                      {item.title}
                    </strong>
                    <span className="cal-item-meta">
                      <span className={`cal-badge ${item.kind === "reminder" ? "is-reminder" : ""}`}>
                        {item.kind === "reminder" ? "Reminder" : "Event"}
                      </span>
                      {item.source === "schedule" && <span className="cal-badge is-source">Schedules</span>}
                      {item.paused && <span className="cal-badge is-source">Paused</span>}
                      <span className="cal-lead">
                        <Bell size={12} /> {item.reminderChoice ? reminderWords(item.reminderChoice, item.allDay) : leadLabel(lead, item.allDay)}
                      </span>
                    </span>
                    {extra && (
                      <span className="cal-item-extra">
                        {item.kind === "reminder" ? <StickyNote size={12} /> : <MapPin size={12} />} {extra}
                      </span>
                    )}
                  </span>
                </button>
                <span className="cal-item-actions">
                  {canToggle && (
                    <button
                      type="button"
                      className={`cal-action ${item.completedAt ? "is-on" : ""}`}
                      aria-label={item.completedAt ? "Mark not done" : "Mark done"}
                      aria-pressed={Boolean(item.completedAt)}
                      disabled={busy}
                      onClick={() => act(item, () => onToggleDone(item))}
                    >
                      <Check size={16} />
                    </button>
                  )}
                  {confirming === item.id ? (
                    <button
                      type="button"
                      className="cal-action cal-action-confirm"
                      disabled={busy}
                      onClick={() => act(item, () => onDelete(item))}
                    >
                      {busy ? "…" : "Delete?"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="cal-action"
                      aria-label={`Delete ${item.title}`}
                      disabled={busy}
                      onClick={() => setConfirming(item.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                  {!canToggle && confirming !== item.id && (
                    <ChevronRight size={16} className="cal-item-chevron" aria-hidden="true" />
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ItemDetails({
  item,
  sent,
  action,
  phase,
}: {
  item: CalEvent;
  sent: boolean;
  action: ReturnType<typeof eventActionState> | null;
  phase: ReturnType<typeof eventPhaseOf> | null;
}) {
  const lead = effectiveLead(item);
  const fires = remindAt(item);
  return (
    <div className="event-details">
      <dl>
        <div>
          <dt>Type</dt>
          <dd>{item.kind === "reminder" ? "Reminder" : "Event"}{item.source === "schedule" ? " · from Schedules" : ""}</dd>
        </div>
        <div>
          <dt>When</dt>
          <dd>{describeEventTime(item)}</dd>
        </div>
        <div>
          <dt>Alert</dt>
          <dd>
            {item.reminderChoice ? reminderWords(item.reminderChoice, item.allDay) : leadLabel(lead, item.allDay)}
            {fires ? ` · ${fmtWhen(fires)}` : ""}
          </dd>
        </div>
        {item.location && (
          <div>
            <dt>Where</dt>
            <dd>{item.location}</dd>
          </div>
        )}
        {item.note && (
          <div>
            <dt>Note</dt>
            <dd>{item.note}</dd>
          </div>
        )}
        <div>
          <dt>Status</dt>
          <dd>
            <span
              className={`event-status-pill ${
                action?.completed || sent ? "done" : phase === "live" ? "live" : "past"
              }`}
            >
              {action?.completed || sent ? <Check size={13} /> : null}
              {sent
                ? "Sent"
                : action?.completed
                  ? `Done${item.completedAt ? ` · ${new Date(item.completedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : ""}`
                  : phase === "live"
                    ? "In progress"
                    : "Ended"}
            </span>
          </dd>
        </div>
      </dl>
      <p className="event-state-note">
        {sent
          ? "This reminder has gone off. You can delete it."
          : action?.completed
            ? "Marked done. Unmark it if that was a mistake."
            : action?.canComplete
              ? "This has started, so its details are locked. Mark it done when you’ve finished, or delete it."
              : action?.completionMissed
                ? "The window to mark this done has passed. You can still delete it."
                : "This has started, so its details are locked. You can delete it."}
      </p>
    </div>
  );
}
