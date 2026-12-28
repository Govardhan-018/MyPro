import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Bell,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Minus,
  Plus,
  X,
} from "lucide-react";
import {
  choiceError,
  choiceMoment,
  eventAnchor,
  formatReminderDate,
  offsetFromInput,
  reminderWords,
  units,
  type ReminderChoice,
  type ReminderUnit,
} from "../../lib/calendarReminder";
import { isoDate, timeInputValue } from "../../lib/useCalendar";
import "./calendar-pickers.css";

/** One same-URL history entry reserves Android Back for the child sheet. */
export function PickerSheet({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  const reduced = useReducedMotion();
  const panel = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    returnFocus.current = document.activeElement as HTMLElement | null;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close.current();
      }
      if (e.key === "Tab") {
        const targets = [
          ...(panel.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),[tabindex="0"]',
          ) ?? []),
        ];
        if (!targets.length) return;
        if (e.shiftKey && document.activeElement === targets[0]) {
          e.preventDefault();
          targets.at(-1)?.focus();
        } else if (!e.shiftKey && document.activeElement === targets.at(-1)) {
          e.preventDefault();
          targets[0].focus();
        }
      }
    };
    window.addEventListener("keydown", escape, true);
    panel.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", escape, true);
      returnFocus.current?.focus({ preventScroll: true });
    };
  }, []);
  const distance = useRef<number | null>(null);
  const [drag, setDrag] = useState(0);
  return (
    <motion.div
      className="cal-picker-overlay"
      data-no-tab-swipe
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? 0 : 0.2 }}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={panel}
        className="cal-picker-panel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        initial={{ y: "100%" }}
        animate={{ y: drag }}
        exit={{ y: "100%" }}
        transition={{ duration: reduced ? 0 : drag ? 0 : 0.3, ease: [0.22, 1, 0.36, 1] }}
      >
        <div
          className="cal-picker-grabber"
          aria-hidden="true"
          onPointerDown={(e) => {
            distance.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (distance.current !== null) setDrag(Math.max(0, e.clientY - distance.current));
          }}
          onPointerUp={(e) => {
            const delta = distance.current === null ? 0 : e.clientY - distance.current;
            distance.current = null;
            setDrag(0);
            if (delta > 55) onClose();
          }}
          onPointerCancel={() => {
            distance.current = null;
            setDrag(0);
          }}
        >
          <span />
        </div>
        <header className="cal-picker-heading">
          <h2>{title}</h2>
          <button
            type="button"
            className="cal-picker-icon"
            aria-label="Close picker"
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </header>
        <div className="cal-picker-scroll">{children}</div>
        {footer && <footer className="cal-picker-footer">{footer}</footer>}
      </motion.div>
    </motion.div>
  );
}

export function DateGrid({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const initial = value ? new Date(value + "T12:00:00") : new Date();
  const [month, setMonth] = useState(() => new Date(initial.getFullYear(), initial.getMonth(), 1));
  const year = month.getFullYear(),
    m = month.getMonth(),
    offset = (month.getDay() + 6) % 7;
  const days = new Date(year, m + 1, 0).getDate();
  return (
    <div className="cal-picker-date">
      <div className="cal-picker-month">
        <button
          type="button"
          className="cal-picker-icon"
          aria-label="Previous month"
          onClick={() => setMonth(new Date(year, m - 1, 1))}
        >
          <ChevronLeft size={20} />
        </button>
        <strong>{month.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</strong>
        <button
          type="button"
          className="cal-picker-icon"
          aria-label="Next month"
          onClick={() => setMonth(new Date(year, m + 1, 1))}
        >
          <ChevronRight size={20} />
        </button>
      </div>
      <div className="cal-picker-days">
        {["M", "T", "W", "T", "F", "S", "S"].map((x, i) => (
          <span key={"w" + i}>{x}</span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={"blank" + i} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const date = isoDate(new Date(year, m, i + 1));
          return (
            <button
              type="button"
              key={date}
              aria-label={new Date(date + "T12:00:00").toLocaleDateString("en-GB", {
                dateStyle: "full",
              })}
              aria-pressed={date === value}
              className={date === value ? "selected" : ""}
              onClick={() => onChange(date)}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ClockFields({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [h, m] = (value || "09:00").split(":").map(Number);
  const pm = h >= 12;
  const hour = h % 12 || 12;
  const set = (hh: number, mm: number, after: boolean) =>
    onChange(
      `${String((hh % 12) + (after ? 12 : 0)).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
    );
  return (
    <div className="cal-picker-clock">
      <div className="cal-picker-clock-part">
        <span>Hour</span>
        <div className="cal-picker-clock-grid">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
            <button
              type="button"
              key={n}
              className={hour === n ? "selected" : ""}
              aria-pressed={hour === n}
              onClick={() => set(n, m, pm)}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      <div className="cal-picker-clock-part">
        <span>Minute</span>
        <div className="cal-picker-minute-row">
          <button
            type="button"
            className="cal-picker-icon"
            aria-label="Previous minute"
            onClick={() => set(hour, (m + 59) % 60, pm)}
          >
            <Minus size={18} />
          </button>
          <strong>{String(m).padStart(2, "0")}</strong>
          <button
            type="button"
            className="cal-picker-icon"
            aria-label="Next minute"
            onClick={() => set(hour, (m + 1) % 60, pm)}
          >
            <Plus size={18} />
          </button>
        </div>
        <div className="cal-picker-clock-grid">
          {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((n) => (
            <button
              type="button"
              key={n}
              className={m === n ? "selected" : ""}
              aria-pressed={m === n}
              onClick={() => set(hour, n, pm)}
            >
              {String(n).padStart(2, "0")}
            </button>
          ))}
        </div>
      </div>
      <div className="cal-picker-units">
        {[false, true].map((a) => (
          <button
            type="button"
            key={String(a)}
            className={pm === a ? "selected" : ""}
            aria-pressed={pm === a}
            onClick={() => set(hour, m, a)}
          >
            {a ? "PM" : "AM"}
          </button>
        ))}
      </div>
    </div>
  );
}

export function DateTimeSheet({
  type,
  value,
  onClose,
  onDone,
  optional = false,
}: {
  type: "date" | "time";
  value: string;
  onClose: () => void;
  onDone: (v: string) => void;
  optional?: boolean;
}) {
  const [draft, setDraft] = useState(value || (type === "date" ? isoDate(new Date()) : "09:00"));
  return (
    <PickerSheet
      title={type === "date" ? "Choose date" : "Choose time"}
      onClose={onClose}
      footer={
        <>
          {optional && (
            <button type="button" className="secondary-button" onClick={() => onDone("")}>
              Clear
            </button>
          )}
          <button type="button" className="primary-button" onClick={() => onDone(draft)}>
            Done
          </button>
        </>
      }
    >
      {type === "date" ? (
        <DateGrid value={draft} onChange={setDraft} />
      ) : (
        <ClockFields value={draft} onChange={setDraft} />
      )}
    </PickerSheet>
  );
}

const presets = [0, 5, 15, 30, 60, 1440];
export function ReminderSheet({
  choice,
  anchor,
  allDay,
  recurring,
  onClose,
  onDone,
}: {
  choice: ReminderChoice;
  anchor: Date | null;
  allDay: boolean;
  recurring: boolean;
  onClose: () => void;
  onDone: (choice: ReminderChoice) => void;
}) {
  const minutes = choice.mode === "offset" ? choice.minutes : 15;
  const existingUnit =
    (Object.keys(units) as ReminderUnit[])
      .reverse()
      .find((u) => minutes > 0 && minutes % units[u] === 0) ?? "minutes";
  const [mode, setMode] = useState<"preset" | "custom" | "exact">(
    choice.mode === "exact" ? "exact" : presets.includes(minutes) ? "preset" : "custom",
  );
  const [preset, setPreset] = useState(minutes);
  const [unit, setUnit] = useState<ReminderUnit>(existingUnit);
  const [number, setNumber] = useState(String(minutes > 0 ? minutes / units[existingUnit] : 15));
  const exactInitial = choice.mode === "exact" ? new Date(choice.at) : (anchor ?? new Date());
  const [date, setDate] = useState(isoDate(exactInitial));
  const [time, setTime] = useState(timeInputValue(exactInitial.toISOString()));
  const [exactTab, setExactTab] = useState<"date" | "time">("date");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const custom = offsetFromInput(number, unit);
  const exact = eventAnchor(date, time, false);
  const draft: ReminderChoice =
    mode === "exact"
      ? { mode: "exact", at: exact?.toISOString() ?? "" }
      : { mode: "offset", minutes: mode === "custom" ? (custom ?? -1) : preset };
  const problem =
    mode === "custom" && custom === null
      ? "Enter a positive whole number (use At time for zero)."
      : mode === "exact" && recurring
        ? "Choose a relative reminder for repeating items."
        : choiceError(draft, anchor, now);
  const at = choiceMoment(draft, anchor);
  const step = (delta: number) =>
    setNumber((prev) =>
      String(Math.max(1, (Number.isInteger(Number(prev)) ? Number(prev) : 1) + delta)),
    );
  return (
    <PickerSheet
      title="Remind me"
      onClose={onClose}
      footer={
        <div className="cal-picker-done">
          <p
            className={problem ? "cal-picker-error" : "cal-picker-preview"}
            role={problem ? "alert" : undefined}
          >
            <Bell size={15} />
            {problem || (at && `You’ll be reminded ${formatReminderDate(at)}`)}
          </p>
          <button
            type="button"
            className="primary-button"
            disabled={!!problem}
            onClick={() => {
              if (!choiceError(draft, anchor, Date.now())) onDone(draft);
            }}
          >
            Done
          </button>
        </div>
      }
    >
      <div className="cal-picker-presets">
        {presets.map((n) => (
          <button
            type="button"
            key={n}
            className={mode === "preset" && preset === n ? "selected" : ""}
            aria-pressed={mode === "preset" && preset === n}
            onClick={() => {
              setMode("preset");
              setPreset(n);
            }}
          >
            {reminderWords({ mode: "offset", minutes: n }, allDay)}
            {mode === "preset" && preset === n && <Check size={16} />}
          </button>
        ))}
        <button
          type="button"
          className={mode === "custom" ? "selected" : ""}
          aria-pressed={mode === "custom"}
          onClick={() => setMode("custom")}
        >
          Custom{mode === "custom" && <Check size={16} />}
        </button>
      </div>
      <AnimatePresence initial={false}>
        {mode === "custom" && (
          <motion.div
            className="cal-picker-custom"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
          >
            <div className="cal-picker-stepper">
              <button
                type="button"
                className="cal-picker-icon"
                aria-label="Decrease amount"
                onClick={() => step(-1)}
              >
                <Minus size={20} />
              </button>
              <input
                aria-label="Reminder amount"
                inputMode="numeric"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
              />
              <button
                type="button"
                className="cal-picker-icon"
                aria-label="Increase amount"
                onClick={() => step(1)}
              >
                <Plus size={20} />
              </button>
            </div>
            <div className="cal-picker-units">
              {(Object.keys(units) as ReminderUnit[]).map((u) => (
                <button
                  type="button"
                  key={u}
                  className={unit === u ? "selected" : ""}
                  aria-pressed={unit === u}
                  onClick={() => setUnit(u)}
                >
                  {u}
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <button
        type="button"
        className={"cal-picker-exact " + (mode === "exact" ? "selected" : "")}
        aria-pressed={mode === "exact"}
        disabled={recurring}
        onClick={() => setMode("exact")}
      >
        <CalendarDays size={18} /> Pick exact date and time <ChevronRight size={17} />
      </button>
      {mode === "exact" && (
        <div className="cal-picker-custom">
          <div className="cal-picker-units">
            <button
              type="button"
              className={exactTab === "date" ? "selected" : ""}
              onClick={() => setExactTab("date")}
            >
              {date}
            </button>
            <button
              type="button"
              className={exactTab === "time" ? "selected" : ""}
              onClick={() => setExactTab("time")}
            >
              {time}
            </button>
          </div>
          {exactTab === "date" ? (
            <DateGrid value={date} onChange={setDate} />
          ) : (
            <ClockFields value={time} onChange={setTime} />
          )}
        </div>
      )}
      {recurring && <small>Relative reminders apply to each occurrence.</small>}
    </PickerSheet>
  );
}

export function PickerField({
  label,
  value,
  icon = "calendar",
  disabled,
  onClick,
}: {
  label: string;
  value: string;
  icon?: "calendar" | "clock" | "bell" | "repeat";
  disabled?: boolean;
  onClick: () => void;
}) {
  const Icon =
    icon === "clock"
      ? Clock
      : icon === "bell"
        ? Bell
        : icon === "repeat"
          ? ChevronRight
          : CalendarDays;
  return (
    <div className="field-label">
      <span>{label}</span>
      <button
        type="button"
        className="cal-picker-field"
        aria-label={label + ": " + value}
        disabled={disabled}
        onClick={onClick}
      >
        <span>{value}</span>
        <Icon size={18} />
      </button>
    </div>
  );
}
