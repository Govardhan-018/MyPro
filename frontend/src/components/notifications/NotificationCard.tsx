/**
 * Notification cards.
 *
 * `SwipeNotificationCard` — the quick panel: an elevated card you fling left
 * or right (touch or mouse) to mark read. It tilts as it moves, reveals a
 * "Mark as read" layer beneath, flies off past the threshold and springs back
 * short of it. A check button does the same for anyone not swiping.
 *
 * `NotificationHistoryItem` — the quiet row used in Settings' full history.
 */
import { useRef, useState } from "react";
import { animate, motion, useMotionValue, useTransform, type PanInfo } from "framer-motion";
import {
  AlarmClock,
  Bell,
  CalendarDays,
  Check,
  Mail,
  Newspaper,
  MessageCircle as Sparkles,
  Sun,
  type LucideIcon,
} from "lucide-react";
import type { NotificationRow } from "@mypro/shared";

/** The icon and accent for a notification's kind ("reminder", "pulse:email", …). */
export function kindOf(kind: string | null | undefined): { icon: LucideIcon; tone: string; label: string } {
  const k = (kind ?? "").toLowerCase();
  if (k === "ledger_nudge") return { icon: AlarmClock, tone: "mint", label: "Ledger" };
  if (k.includes("reminder")) return { icon: AlarmClock, tone: "mint", label: "Reminder" };
  if (k.includes("calendar") || k.includes("event")) return { icon: CalendarDays, tone: "blue", label: "Calendar" };
  if (k.includes("brief") || k.includes("morning")) return { icon: Sun, tone: "amber", label: "Brief" };
  if (k.includes("discovery")) return { icon: Newspaper, tone: "lavender", label: "For you" };
  if (k.includes("interest")) return { icon: Newspaper, tone: "lavender", label: "Following" };
  if (k.includes("email") || k.includes("mail")) return { icon: Mail, tone: "blue", label: "Mail" };
  if (k.startsWith("pulse") || k.includes("assistant") || k.includes("ai")) {
    return { icon: Sparkles, tone: "lavender", label: "MyPro" };
  }
  return { icon: Bell, tone: "lavender", label: "Notification" };
}

/** "Just now", "12m", "3h", "Yesterday", "Mon", "24 Nov". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = new Date(t);
  const today = new Date(now);
  const days = Math.round(
    (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: "short" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Past this, a release marks the card read: 90px or 35% of its width, whichever is less. */
export function swipeThreshold(width: number): number {
  return Math.min(90, width * 0.35);
}

export function SwipeNotificationCard({
  item,
  onRead,
  onOpen,
  onLedgerAction,
}: {
  item: NotificationRow;
  onRead: (id: string) => void;
  onOpen?: (item: NotificationRow) => void;
  onLedgerAction?: (item:NotificationRow,action:"done"|"snooze")=>void;
}) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, (v) => v * 0.03);
  const reveal = useTransform(x, (v) => Math.min(1, Math.abs(v) / 90));
  const cardRef = useRef<HTMLElement>(null);
  const dragged = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const { icon: Icon, tone, label } = kindOf(item.kind);

  const fling = (direction: 1 | -1) => {
    setLeaving(true);
    const width = cardRef.current?.offsetWidth ?? 320;
    void animate(x, direction * (width + 120), { duration: 0.22, ease: [0.2, 0, 0, 1] }).then(() =>
      onRead(item.id),
    );
  };

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const width = cardRef.current?.offsetWidth ?? 320;
    const passed = Math.abs(info.offset.x) > swipeThreshold(width) || Math.abs(info.velocity.x) > 700;
    if (passed) fling(info.offset.x > 0 ? 1 : -1);
    else void animate(x, 0, { type: "spring", stiffness: 520, damping: 32 });
    // A drag is not a tap.
    window.setTimeout(() => (dragged.current = false), 0);
  };

  return (
    <li className={`notif-card-wrap ${leaving ? "is-leaving" : ""}`} data-no-tab-swipe="true">
      <motion.div className="notif-reveal" style={{ opacity: reveal }} aria-hidden="true">
        <span>
          <Check size={16} /> Mark as read
        </span>
        <span>
          Mark as read <Check size={16} />
        </span>
      </motion.div>
      <motion.article
        ref={cardRef}
        className={`notif-card tone-${tone} ${item.read_at ? "is-read" : ""}`}
        style={{ x, rotate }}
        drag="x"
        dragDirectionLock
        dragElastic={0.9}
        dragConstraints={{ left: 0, right: 0 }}
        onDragStart={() => (dragged.current = true)}
        onDragEnd={onDragEnd}
        onClick={() => {
          if (dragged.current) return;
          onOpen?.(item);
        }}
      >
        <span className="notif-icon" aria-hidden="true">
          <Icon size={17} />
        </span>
        <div className="notif-main">
          <div className="notif-top">
            <strong>{item.title || label}</strong>
            <time dateTime={item.created_at}>{relativeTime(item.created_at)}</time>
          </div>
          {item.body && <p>{item.body}</p>}
          {item.kind==="ledger_nudge"&&onLedgerAction&&<div className="notif-ledger-actions">{(["done","snooze"] as const).map(action=><button key={action} type="button" onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();onLedgerAction(item,action)}}>{action==="done"?"Mark done":"Snooze"}</button>)}</div>}
        </div>
        <button
          type="button"
          className="notif-check"
          aria-label="Mark as read"
          onClick={(event) => {
            event.stopPropagation();
            fling(1);
          }}
        >
          <Check size={16} />
        </button>
        {!item.read_at && <i className="notif-dot" aria-label="Unread" />}
      </motion.article>
    </li>
  );
}

export function NotificationHistoryItem({
  item,
  onRead,
}: {
  item: NotificationRow;
  onRead: (id: string) => void;
}) {
  const { icon: Icon, tone } = kindOf(item.kind);
  return (
    <li className={`notif-history-item tone-${tone} ${item.read_at ? "is-read" : ""}`}>
      <span className="notif-icon" aria-hidden="true">
        <Icon size={15} />
      </span>
      <div className="notif-main">
        <div className="notif-top">
          <strong>{item.title}</strong>
          <span className={`notif-pill ${item.read_at ? "" : "is-unread"}`}>{item.read_at ? "Read" : "Unread"}</span>
        </div>
        {item.body && <p>{item.body}</p>}
        <time dateTime={item.created_at}>
          {new Date(item.created_at).toLocaleString(undefined, {
            day: "numeric",
            month: "short",
            hour: "numeric",
            minute: "2-digit",
          })}
        </time>
      </div>
      {!item.read_at && (
        <button type="button" className="notif-check" aria-label="Mark as read" onClick={() => onRead(item.id)}>
          <Check size={15} />
        </button>
      )}
    </li>
  );
}
