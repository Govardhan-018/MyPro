/**
 * The habit's own daily reminder: a switch and a time. Lives entirely in the
 * habit (reminder_enabled / reminder_time) — never a calendar event, so it
 * never appears on the Calendar or in Today's schedule.
 */
import { Bell, BellOff } from "lucide-react";

export function ReminderControl({
  enabled,
  time,
  onEnabled,
  onTime,
  disabled,
}: {
  enabled: boolean;
  time: string;
  onEnabled: (value: boolean) => void;
  onTime: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className={`hrem ${enabled ? "on" : ""}`}>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        className="hrem-switch"
        onClick={() => onEnabled(!enabled)}
        disabled={disabled}
      >
        <span className="hrem-icon" aria-hidden="true">
          {enabled ? <Bell size={17} /> : <BellOff size={17} />}
        </span>
        <span className="hrem-text">
          <strong>Daily Reminder</strong>
          <small>{enabled ? "A nudge if it’s due and not done" : "Off"}</small>
        </span>
        <i className="hrem-knob" aria-hidden="true" />
      </button>
      {enabled && (
        <label className="hrem-time">
          <span>Remind me at</span>
          <input
            type="time"
            value={time}
            step={300}
            disabled={disabled}
            onChange={(e) => e.target.value && onTime(e.target.value)}
          />
        </label>
      )}
    </div>
  );
}
