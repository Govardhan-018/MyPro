/**
 * New / edit habit — a bottom sheet on a phone, a centred card on wide
 * screens. Built for thumbs: 44px targets, 16px inputs (so iOS does not zoom
 * on focus), a sticky Save that stays above the keyboard, and the safe-area
 * inset respected at the bottom.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarCheck2, CalendarClock, Minus, Plus, X } from "lucide-react";
import type { HabitInput, HabitRow } from "@mypro/shared";
import {
  FREQUENCY_PRESETS,
  HABIT_ACCENTS,
  HABIT_ICONS,
  WEEKDAY_LETTER,
  WEEK_ORDER,
  type HabitAccent,
} from "./habitStyle";
import { ReminderControl } from "./ReminderControl";

type CustomMode = "weekdays" | "interval";

interface Draft {
  title: string;
  icon: string;
  accent: HabitAccent;
  preset: string;
  customMode: CustomMode;
  customDays: number[];
  customInterval: number;
  weeklyTarget: number;
  showEveryDay: boolean;
  reminderEnabled: boolean;
  reminderTime: string;
}

function draftFrom(habit?: HabitRow | null): Draft {
  if (!habit) {
    return {
      title: "",
      icon: "footprints",
      accent: "lavender",
      preset: "daily",
      customMode: "weekdays",
      customDays: [1, 3, 5],
      customInterval: 4,
      weeklyTarget: 3,
      showEveryDay: false,
      reminderEnabled: false,
      reminderTime: "08:00",
    };
  }
  const preset =
    habit.frequency_type === "custom"
      ? "custom"
      : habit.frequency_type === "times_per_week"
        ? "perweek"
      : FREQUENCY_PRESETS.find(
          (p) => p.frequency_type === habit.frequency_type && p.interval_days === habit.interval_days,
        )?.id ?? "custom";
  // An every-N that is not a preset (every 5 days) edits as Custom → interval.
  const intervalCustom = preset === "custom" && !habit.custom_days.length;
  return {
    title: habit.title,
    icon: habit.icon,
    accent: (HABIT_ACCENTS.find((a) => a.key === habit.accent_color)?.key ?? "lavender") as HabitAccent,
    preset,
    customMode: intervalCustom ? "interval" : "weekdays",
    customDays: habit.custom_days.length ? habit.custom_days : [1, 3, 5],
    customInterval: intervalCustom ? habit.interval_days : 4,
    weeklyTarget: habit.weekly_target ?? 3,
    showEveryDay: habit.show_every_day ?? false,
    reminderEnabled: habit.reminder_enabled,
    reminderTime: habit.reminder_time ?? "08:00",
  };
}

function toInput(d: Draft): HabitInput {
  const base = {
    title: d.title.trim(),
    icon: d.icon,
    accent_color: d.accent,
    show_every_day: d.showEveryDay,
    reminder_enabled: d.reminderEnabled,
    reminder_time: d.reminderEnabled ? d.reminderTime : d.reminderTime || null,
  };
  if (d.preset === "perweek") {
    return { ...base, frequency_type: "times_per_week", interval_days: 1, custom_days: [], weekly_target: d.weeklyTarget };
  }
  if (d.preset !== "custom") {
    const p = FREQUENCY_PRESETS.find((x) => x.id === d.preset)!;
    return { ...base, frequency_type: p.frequency_type, interval_days: p.interval_days, custom_days: [] };
  }
  return d.customMode === "weekdays"
    ? { ...base, frequency_type: "custom", interval_days: 1, custom_days: d.customDays }
    : { ...base, frequency_type: "custom", interval_days: d.customInterval, custom_days: [] };
}

export function HabitSheet({
  open,
  habit,
  onClose,
  onSave,
}: {
  open: boolean;
  /** Edit this habit; absent → create. */
  habit?: HabitRow | null;
  onClose: () => void;
  onSave: (input: HabitInput) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftFrom(habit));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(draftFrom(habit));
    setError(null);
    setSaving(false);
  }, [open, habit]);

  // Esc closes; the page behind does not scroll while the sheet is up.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Focus the name only for a new habit, and only with a real keyboard —
    // popping the phone keyboard over the sheet on open hides the choices.
    if (!habit && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      window.setTimeout(() => titleRef.current?.focus(), 60);
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose, saving, habit]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const problem = useMemo(() => {
    if (!draft.title.trim()) return "Give the habit a name";
    if (draft.preset === "custom" && draft.customMode === "weekdays" && !draft.customDays.length) {
      return "Pick at least one day";
    }
    if (draft.reminderEnabled && !/^\d{2}:\d{2}$/.test(draft.reminderTime)) return "Pick a reminder time";
    return null;
  }, [draft]);

  const save = async () => {
    if (problem || saving) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(toInput(draft));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
      setSaving(false);
    }
  };

  if (!open) return null;

  const toggleDay = (day: number) =>
    set(
      "customDays",
      draft.customDays.includes(day)
        ? draft.customDays.filter((d) => d !== day)
        : [...draft.customDays, day].sort((a, b) => a - b),
    );

  return createPortal(
    <div className="hsheet-layer" role="presentation">
      <div className="hsheet-backdrop" onClick={() => !saving && onClose()} aria-hidden="true" />
      <div
        className="hsheet"
        role="dialog"
        aria-modal="true"
        aria-label={habit ? "Edit habit" : "New habit"}
        data-accent={draft.accent}
      >
        <div className="hsheet-grip" aria-hidden="true" />
        <header className="hsheet-head">
          <h2>{habit ? "Edit habit" : "New habit"}</h2>
          <button type="button" className="hsheet-close" onClick={onClose} aria-label="Close" disabled={saving}>
            <X size={18} />
          </button>
        </header>

        <div className="hsheet-body">
          <label className="hsheet-field">
            <span className="hsheet-label">Name</span>
            <input
              ref={titleRef}
              value={draft.title}
              maxLength={80}
              placeholder="Morning walk"
              autoComplete="off"
              enterKeyHint="done"
              onChange={(e) => set("title", e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>

          <div className="hsheet-field">
            <span className="hsheet-label">Icon</span>
            <div className="hsheet-icons" role="radiogroup" aria-label="Icon">
              {HABIT_ICONS.map(({ key, label, Icon }) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={draft.icon === key}
                  aria-label={label}
                  className={draft.icon === key ? "selected" : ""}
                  onClick={() => set("icon", key)}
                >
                  <Icon size={20} />
                </button>
              ))}
            </div>
          </div>

          <div className="hsheet-field">
            <span className="hsheet-label">Accent</span>
            <div className="hsheet-swatches" role="radiogroup" aria-label="Accent colour">
              {HABIT_ACCENTS.map((a) => (
                <button
                  key={a.key}
                  type="button"
                  role="radio"
                  aria-checked={draft.accent === a.key}
                  aria-label={a.label}
                  className={draft.accent === a.key ? "selected" : ""}
                  style={{ background: a.hex }}
                  onClick={() => set("accent", a.key)}
                />
              ))}
            </div>
            <small className="hsheet-hint">Accents show in Color Mode.</small>
          </div>

          <div className="hsheet-field">
            <span className="hsheet-label">How often</span>
            <div className="hsheet-chips" role="radiogroup" aria-label="Frequency">
              {FREQUENCY_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={draft.preset === p.id}
                  className={draft.preset === p.id ? "selected" : ""}
                  onClick={() => set("preset", p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {draft.preset === "perweek" && (
              <div className="hsheet-custom">
                <div className="hsheet-stepper">
                  <button
                    type="button"
                    aria-label="Fewer times"
                    disabled={draft.weeklyTarget <= 1}
                    onClick={() => set("weeklyTarget", Math.max(1, draft.weeklyTarget - 1))}
                  >
                    <Minus size={16} />
                  </button>
                  <output className="hsheet-count" aria-live="polite">
                    {draft.weeklyTarget}
                  </output>
                  <button
                    type="button"
                    aria-label="More times"
                    disabled={draft.weeklyTarget >= 7}
                    onClick={() => set("weeklyTarget", Math.min(7, draft.weeklyTarget + 1))}
                  >
                    <Plus size={16} />
                  </button>
                  <span>{draft.weeklyTarget === 1 ? "time" : "times"} a week</span>
                </div>
                <p className="hsheet-note">
                  Any days, Monday to Sunday. It stays on your list every day; the streak counts
                  weeks you hit {draft.weeklyTarget}.
                </p>
              </div>
            )}

            {draft.preset === "custom" && (
              <div className="hsheet-custom">
                <div className="hsheet-segment" role="tablist" aria-label="Custom schedule">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draft.customMode === "weekdays"}
                    className={draft.customMode === "weekdays" ? "selected" : ""}
                    onClick={() => set("customMode", "weekdays")}
                  >
                    Days of week
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draft.customMode === "interval"}
                    className={draft.customMode === "interval" ? "selected" : ""}
                    onClick={() => set("customMode", "interval")}
                  >
                    Every N days
                  </button>
                </div>

                {draft.customMode === "weekdays" ? (
                  <div className="hsheet-days" role="group" aria-label="Days">
                    {WEEK_ORDER.map((d) => (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={draft.customDays.includes(d)}
                        className={draft.customDays.includes(d) ? "selected" : ""}
                        onClick={() => toggleDay(d)}
                        aria-label={["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d]}
                      >
                        {WEEKDAY_LETTER[d]}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="hsheet-stepper">
                    <span>Every</span>
                    <button
                      type="button"
                      aria-label="Fewer days"
                      onClick={() => set("customInterval", Math.max(1, draft.customInterval - 1))}
                    >
                      <Minus size={16} />
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={365}
                      value={draft.customInterval}
                      aria-label="Days between"
                      onChange={(e) =>
                        set("customInterval", Math.min(365, Math.max(1, Math.round(Number(e.target.value) || 1))))
                      }
                    />
                    <button
                      type="button"
                      aria-label="More days"
                      onClick={() => set("customInterval", Math.min(365, draft.customInterval + 1))}
                    >
                      <Plus size={16} />
                    </button>
                    <span>{draft.customInterval === 1 ? "day" : "days"}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="hsheet-field">
            <span className="hsheet-label">On the daily list</span>
            <div className={`hrem ${draft.showEveryDay ? "on" : ""}`}>
              <button
                type="button"
                role="switch"
                aria-checked={draft.showEveryDay}
                className="hrem-switch"
                onClick={() => set("showEveryDay", !draft.showEveryDay)}
              >
                <span className="hrem-icon" aria-hidden="true">
                  {draft.showEveryDay ? <CalendarCheck2 size={17} /> : <CalendarClock size={17} />}
                </span>
                <span className="hrem-text">
                  <strong>Show every day</strong>
                  <small>
                    {draft.showEveryDay
                      ? "Always on the list, even once its target is met"
                      : "Steps off the list once on target, back when due"}
                  </small>
                </span>
                <i className="hrem-knob" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="hsheet-field">
            <span className="hsheet-label">Reminder</span>
            <ReminderControl
              enabled={draft.reminderEnabled}
              time={draft.reminderTime}
              onEnabled={(v) => set("reminderEnabled", v)}
              onTime={(v) => set("reminderTime", v)}
            />
          </div>
        </div>

        <footer className="hsheet-foot">
          {error && (
            <p className="hsheet-error" role="alert">
              {error}
            </p>
          )}
          <div className="hsheet-actions">
            <button type="button" className="hsheet-cancel" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="hsheet-save" onClick={save} disabled={saving}>
              {saving ? "Saving…" : habit ? "Save changes" : "Create habit"}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    // Into the shell, not <body>: Color Mode is a class on .app-shell, and
    // the accents should follow it inside the sheet too.
    document.querySelector(".app-shell") ?? document.body,
  );
}
