import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  ArrowDownLeft,
  ArrowLeft,
  Clock3,
  Receipt,
  Trash2,
  Pencil,
  Delete,
  CalendarDays,
  Sparkles,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Plus,
  Search,
  Wallet,
  X,
  Users,
} from "lucide-react";
import {
  LEDGER_KINDS,
  type LedgerInput,
  type LedgerKind,
  type LedgerRow,
  categories,
  confirmed,
  formatPaise,
  isIou,
  isRepayment,
  istLocal,
  ledgerDay,
  ledgerMonth,
  monthShift,
  monthly,
  outstanding,
  paiseDecimal,
  parsePaise,
} from "@mypro/shared";
import { api } from "../../lib/api";
import { usePreference } from "../../lib/preferences";
import { useSheetTabs } from "../../lib/useSheetTabs";
import "./ledger.css";
import "./pocket.css";
import { useHabitSwipe } from "../habits/useHabitSwipe";
import {
  appendKey,
  duePreset,
  relativeDue,
  recentOptions,
  quickPayload,
  repaymentPayload,
  isQuickKind,
  QUICK_LABELS,
  type QuickKind,
} from "./quickModel";
import type { LedgerReminderRoute } from "@mypro/shared";

const monthLabel = (m: string) =>
  new Date(m + "-01T12:00:00Z").toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
const dayLabel = (d: string) =>
  new Date(d + "T12:00:00Z").toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
const ratio = (part: bigint, total: bigint) =>
  total > 0n ? Number((part * 10_000n) / total) / 100 : 0;
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Something went wrong. Please retry.";
const kinds = Object.keys(LEDGER_KINDS) as LedgerKind[];
function Amount({
  value,
  hidden,
  animate = false,
}: {
  value: bigint | number;
  hidden: boolean;
  animate?: boolean;
}) {
  const target = BigInt(value),
    [shown, setShown] = useState(animate ? 0n : target),
    last = useRef(animate ? 0n : target);
  useEffect(() => {
    if (hidden || !animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      last.current = target;
      setShown(target);
      return;
    }
    const start = last.current,
      t = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const step = BigInt(Math.min(1000, Math.floor(((now - t) / 500) * 1000)));
      const eased = 1000n - ((1000n - step) * (1000n - step)) / 1000n;
      last.current = start + ((target - start) * eased) / 1000n;
      setShown(last.current);
      if (step < 1000n) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, hidden, animate]);
  return (
    <span className="ledger-amount">
      {hidden ? "₹ ••••" : formatPaise(animate ? shown : target)}
    </span>
  );
}
type SheetState = { edit?: LedgerRow; iou?: LedgerRow; kind?: LedgerKind };
type PocketPage = "dashboard" | "history" | "receivable" | "payable";
type Notice = { text: string; undo?: () => Promise<void> };
type LedgerFocus = LedgerReminderRoute & { token: number };
const nowIso = () => new Date().toISOString();
const motionReduced = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function toInput(r: LedgerRow): LedgerInput {
  const { id, user_id, created_at, updated_at, ...body } = r;
  return body;
}
const sortedRows = (r: LedgerRow[]) =>
  [...r].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || a.id.localeCompare(b.id));
const localRow = (body: LedgerInput, id: string, user_id: string): LedgerRow => ({
  ...body,
  id,
  user_id,
  created_at: nowIso(),
  updated_at: nowIso(),
});
const labelPerson = (r: LedgerRow) =>
  r.person === "Unspecified merchant" ? r.category || "Uncategorized" : r.person;
function LedgerLoading() {
  return (
    <div className="pocket-dashboard pocket-loading" role="status" aria-live="polite">
      <div className="pocket-skeleton pocket-skeleton-hero" aria-hidden="true">
        <div className="pocket-skeleton-top">
          <span className="pocket-placeholder label" />
          <span className="pocket-loading-icon"><Wallet size={24} /></span>
        </div>
        <span className="pocket-placeholder amount" />
        <div className="pocket-skeleton-footer">
          <span className="pocket-placeholder short" />
          <span className="pocket-placeholder tiny" />
        </div>
      </div>
      <div className="pocket-tiles" aria-hidden="true">
        {[ArrowDownLeft, ArrowUpRight].map((Icon, i) => (
          <div className="pocket-skeleton pocket-skeleton-tile" key={i}>
            <div className="pocket-skeleton-top">
              <span className="pocket-placeholder short" />
              <Icon size={19} className="pocket-skeleton-direction" />
            </div>
            <span className="pocket-placeholder medium" />
            <span className="pocket-placeholder tiny" />
          </div>
        ))}
      </div>
      <div className="pocket-loading-status">
        <span className="pocket-loading-dots" aria-hidden="true"><i /><i /><i /></span>
        Loading your ledger…
      </div>
    </div>
  );
}
export function LedgerView({ focus }: { focus?: LedgerFocus } = {}) {
  const [rows, setRows] = useState<LedgerRow[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [page, setPage] = useState<PocketPage>("dashboard"),
    [historyTab, setHistoryTab] = useState<"Activity" | "Reports">("Activity");
  const [hidden, setHidden] = usePreference("ledgerHideAmounts"),
    [lastKind, setLastKind] = usePreference("ledgerQuickKind");
  const [quick, setQuick] = useState(false),
    [sheet, setSheet] = useState<SheetState | null>(null),
    [detailId, setDetailId] = useState<string | null>(null),
    [deleteId, setDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null),
    [busy, setBusy] = useState(false),
    [flying, setFlying] = useState<string | null>(null),
    [arriving, setArriving] = useState<string | null>(null),
    [celebrate, setCelebrate] = useState(false);
  const lock = useRef(false),
    request = useRef(0),
    handledFocus = useRef<number | null>(null),
    mounted = useRef(true);
  const reload = useCallback(async (initial = false) => {
    const token = ++request.current;
    if (initial) setLoading(true);
    setError("");
    try {
      const data = await api.ledger.list();
      if (token === request.current && mounted.current) setRows(sortedRows(data));
      return data;
    } catch (e) {
      if (token === request.current && mounted.current) setError(errorText(e));
      throw e;
    } finally {
      if (token === request.current && mounted.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void reload(true).catch(() => {});
    return () => {
      mounted.current = false;
      request.current++;
    };
  }, [reload]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.undo ? 9000 : 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!arriving) return;
    const t = setTimeout(() => setArriving(null), 500);
    return () => clearTimeout(t);
  }, [arriving]);
  useEffect(() => {
    if (!celebrate) return;
    const t = setTimeout(() => setCelebrate(false), 1150);
    return () => clearTimeout(t);
  }, [celebrate]);
  useEffect(() => {
    document
      .querySelector(".pocket-header")
      ?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [page]);
  const [dateNow, setDateNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setDateNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const today = ledgerDay(dateNow),
    month = ledgerMonth(dateNow);
  const activeIous = useMemo(
    () => rows.filter((r) => isIou(r) && confirmed(r) && outstanding(r, rows) > 0n),
    [rows],
  );
  const balance = (kind: "receivable" | "payable") =>
    activeIous
      .filter((r) => r.kind === kind)
      .reduce((total, r) => total + outstanding(r, rows), 0n);
  const receive = balance("receivable"),
    pay = balance("payable"),
    spent = monthly(rows, month).expense;
  const peopleCount = new Set(
    activeIous.filter((r) => r.kind === "receivable").map((r) => r.person.trim().toLowerCase()),
  ).size;
  const nearest =
    activeIous
      .filter((r) => r.kind === "payable" && r.due_on)
      .map((r) => r.due_on!)
      .sort()[0] ?? null;
  const member = detailId ? rows.find((r) => r.id === detailId) : null;
  const deleting = deleteId ? rows.find((r) => r.id === deleteId) : null;
  const userId = rows[0]?.user_id ?? "";
  const notify = (text: string, undo?: () => Promise<void>) => setNotice({ text, undo });
  const begin = () => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    return true;
  };
  const end = () => {
    lock.current = false;
    setBusy(false);
  };
  const applyCreate = (id: string, body: LedgerInput) => {
    request.current++;
    setRows((prev) => sortedRows([...prev.filter((r) => r.id !== id), localRow(body, id, userId)]));
    setArriving(id);
  };
  const undoCreated = (id: string) => async () => {
    if (!begin()) throw new Error("Another entry is being saved.");
    try {
      await api.ledger.remove(id);
      request.current++;
      setRows((prev) => prev.filter((r) => r.id !== id));
      notify("Undone");
    } finally {
      end();
    }
  };
  const undoDeleted = (r: LedgerRow) => async () => {
    if (!begin()) throw new Error("Another entry is being saved.");
    try {
      await api.ledger.create({ ...toInput(r), id: r.id });
      applyCreate(r.id, toInput(r));
      notify("Entry restored");
    } finally {
      end();
    }
  };
  async function createQuick(id: string, body: LedgerInput) {
    if (!begin()) throw new Error("Another entry is being saved.");
    try {
      await api.ledger.create({ ...body, id });
      applyCreate(id, body);
      setQuick(false);
      setLastKind(body.kind as QuickKind);
      notify("Entry saved", undoCreated(id));
    } finally {
      end();
    }
  }
  async function repay(
    iou: LedgerRow,
    amount: bigint,
    requestId: string = crypto.randomUUID(),
    occurred = nowIso(),
  ) {
    if (!begin()) throw new Error("Another entry is being saved.");
    const remaining = outstanding(iou, rows);
    try {
      if (amount > remaining) throw new Error("Repayment exceeds the outstanding amount.");
      const body = repaymentPayload(iou, amount, occurred);
      await api.ledger.create({ ...body, id: requestId });
      if (amount === remaining) {
        setDetailId(null);
        setFlying(iou.id);
        if (!motionReduced()) await wait(270);
      }
      applyCreate(requestId, body);
      setFlying(null);
      setDetailId(null);
      notify(amount === remaining ? "IOU settled" : "Repayment saved", undoCreated(requestId));
      if (amount === remaining && activeIous.length === 1) setCelebrate(true);
    } finally {
      setFlying(null);
      end();
    }
  }
  async function settle(r: LedgerRow) {
    try {
      await repay(r, outstanding(r, rows));
    } catch (e) {
      notify(errorText(e));
    }
  }
  async function removeEntry(r: LedgerRow) {
    if (!begin()) return;
    try {
      await api.ledger.remove(r.id);
      request.current++;
      setRows((prev) => prev.filter((x) => x.id !== r.id));
      setDeleteId(null);
      setDetailId(null);
      notify("Entry deleted", undoDeleted(r));
    } catch (e) {
      notify(errorText(e));
    } finally {
      end();
    }
  }
  // Notification routes run through an owner-scoped server action, with stale
  // reminder protection and the same atomic ledger_write gateway.
  useEffect(() => {
    if (!focus || loading || busy || handledFocus.current === focus.token) return;
    handledFocus.current = focus.token;
    const action = focus.action,
      id = focus.jobId;
    if (window.location.hash.includes("ledger?"))
      window.history.replaceState(null, "", window.location.pathname + "#ledger");
    if (!begin()) {
      notify("Please finish your current ledger entry.");
      return;
    }
    void (async () => {
      try {
        const r = await api.ledger.reminderAction(id, action);
        await reload().catch(() => {});
        if (r.repayment_id) {
          notify("IOU settled", undoCreated(r.repayment_id));
        } else
          notify(
            r.status === "snoozed"
              ? "Reminder snoozed for 10 minutes"
              : "IOU no longer needs this reminder",
          );
      } catch (e) {
        notify(errorText(e));
      } finally {
        end();
      }
    })();
  }, [focus, loading, busy, reload]);
  const openHistory = (tab: "Activity" | "Reports") => {
    setHistoryTab(tab);
    setPage("history");
  };
  const expandHero = () => {
    if (motionReduced() || typeof document.startViewTransition !== "function") {
      openHistory("Reports");
      return;
    }
    // Native shared-element transition from the dashboard hero into the
    // report summary; CSS entrance is the fallback for older WebViews.
    document.startViewTransition(() => flushSync(() => openHistory("Reports")));
  };
  const advancedSaved = async () => {
    setSheet(null);
    await reload().catch(() => {});
    notify("Ledger updated");
  };
  const goBack = () => {
    setPage("dashboard");
    setDetailId(null);
  };
  return (
    <div className="page-content ledger-view pocket-view" data-motion-owned="true">
      <header className="page-heading pocket-header">
        <div className="pocket-heading">
          {page !== "dashboard" && (
            <button
              className="ledger-icon pocket-back"
              onClick={goBack}
              aria-label="Back to Ledger"
            >
              <ArrowLeft size={20} />
            </button>
          )}
          <h1>
            {page === "dashboard"
              ? "Ledger"
              : page === "history"
                ? "History"
                : page === "receivable"
                  ? "I’ll get"
                  : "I’ll give"}
          </h1>
        </div>
        <button
          type="button"
          className="ledger-icon pocket-eye"
          aria-label={hidden ? "Show amounts" : "Hide amounts"}
          aria-pressed={hidden}
          onClick={() => setHidden(!hidden)}
        >
          <span className="pocket-eye-icon" key={hidden ? "hidden" : "visible"}>
            {hidden ? <EyeOff size={20} /> : <Eye size={20} />}
          </span>
        </button>
      </header>
      {error && (
        <div className="data-banner data-banner-error" role="alert">
          {error} <button onClick={() => void reload().catch(() => {})}>Retry</button>
        </div>
      )}
      {loading ? (
        <LedgerLoading />
      ) : (
        <>
          {page === "dashboard" && (
            <div className="pocket-dashboard">
              <button
                className="pocket-hero"
                onClick={expandHero}
                aria-label="Spent this month, open reports"
              >
                <span className="pocket-hero-top">
                  <span>Spent this month</span>
                  <span className="pocket-hero-icon">
                    <Receipt size={21} />
                  </span>
                </span>
                <strong className="pocket-hero-amount">
                  <Amount value={spent} hidden={hidden} animate />
                </strong>
                <span className="pocket-hero-bottom">
                  <span>{monthLabel(month)}</span>
                  <span>
                    Details <ChevronRight size={16} />
                  </span>
                </span>
              </button>
              <div className="pocket-tiles">
                <button
                  className={
                    "pocket-tile receive" +
                    (rows.some((r) => r.id === arriving && r.kind === "receivable")
                      ? " pocket-tile-arriving"
                      : "")
                  }
                  onClick={() => setPage("receivable")}
                >
                  <span className="pocket-tile-top">
                    I’ll get{" "}
                    <i>
                      <ArrowDownLeft size={19} />
                    </i>
                  </span>
                  <strong>
                    <Amount value={receive} hidden={hidden} animate />
                  </strong>
                  <small>
                    {peopleCount} {peopleCount === 1 ? "person" : "people"}
                  </small>
                </button>
                <button
                  className={
                    "pocket-tile give" +
                    (rows.some((r) => r.id === arriving && r.kind === "payable")
                      ? " pocket-tile-arriving"
                      : "")
                  }
                  onClick={() => setPage("payable")}
                >
                  <span className="pocket-tile-top">
                    I’ll give{" "}
                    <i>
                      <ArrowUpRight size={19} />
                    </i>
                  </span>
                  <strong>
                    <Amount value={pay} hidden={hidden} animate />
                  </strong>
                  <small>{nearest ? relativeDue(nearest, today) : "No due date"}</small>
                </button>
              </div>
              <div className="pocket-action-bar">
                <button onClick={() => openHistory("Activity")} className="pocket-history-link">
                  <Clock3 size={17} /> History <ChevronRight size={14} />
                </button>
                <button
                  className="pocket-add"
                  aria-label="Add entry"
                  onClick={() => setQuick(true)}
                  disabled={busy || !!error}
                >
                  <Plus size={31} />
                </button>
              </div>
            </div>
          )}
          {page === "history" && (
            <HistoryPanel
              rows={rows}
              hidden={hidden}
              initialTab={historyTab}
              onEdit={(r) => setSheet({ edit: r })}
              onIncome={() => setSheet({ kind: "income" })}
            />
          )}
          {(page === "receivable" || page === "payable") && (
            <IouTickets
              kind={page}
              ious={activeIous.filter((r) => r.kind === page)}
              rows={rows}
              total={page === "receivable" ? receive : pay}
              today={today}
              hidden={hidden}
              arriving={arriving}
              flying={flying}
              busy={busy}
              onOpen={(r) => setDetailId(r.id)}
              onSettle={(r) => void settle(r)}
              onEdit={(r) => setSheet({ edit: r })}
              onDelete={(r) => setDeleteId(r.id)}
            />
          )}
        </>
      )}
      {celebrate && (
        <div className="pocket-celebrate" role="status">
          <Sparkles size={25} />
          <span>All settled!</span>
        </div>
      )}
      {notice && (
        <div className="ledger-notice pocket-notice" role="status">
          <Check size={17} />
          <span>{notice.text}</span>
          {notice.undo && (
            <button
              disabled={busy}
              onClick={() => {
                const undo = notice.undo;
                void undo?.().catch((e) => notify(errorText(e), undo));
              }}
            >
              Undo
            </button>
          )}
          <button aria-label="Dismiss message" onClick={() => setNotice(null)}>
            <X size={16} />
          </button>
        </div>
      )}
      {quick && (
        <QuickEntry
          rows={rows}
          initial={isQuickKind(lastKind) ? lastKind : "expense"}
          today={dateNow}
          onClose={() => setQuick(false)}
          onSave={createQuick}
        />
      )}
      {member && isIou(member) && (
        <IouDetail
          r={member}
          rows={rows}
          hidden={hidden}
          onClose={() => setDetailId(null)}
          onPay={(amount, id, occurred) => repay(member, amount, id, occurred)}
          onEdit={() => {
            setDetailId(null);
            setSheet({ edit: member });
          }}
          onEditPayment={(r) => {
            setDetailId(null);
            setSheet({ edit: r });
          }}
          onDelete={() => {
            setDetailId(null);
            setDeleteId(member.id);
          }}
        />
      )}
      {deleting && (
        <PocketDialog title="Delete IOU?" onClose={() => setDeleteId(null)} busy={busy}>
          <div className="pocket-delete-confirm">
            <p>
              Delete {deleting.person}’s entry? Linked repayments must be removed or unlinked first.
            </p>
            <button
              className="ledger-save"
              disabled={busy}
              onClick={() => void removeEntry(deleting)}
            >
              Delete entry
            </button>
            <button
              className="ledger-icon"
              disabled={busy}
              onClick={() => setDeleteId(null)}
              aria-label="Cancel deletion"
            >
              <X size={20} />
            </button>
          </div>
        </PocketDialog>
      )}
      {sheet && (
        <EntrySheet
          key={sheet.edit?.id ?? sheet.kind ?? "edit"}
          state={sheet}
          rows={rows}
          onClose={() => setSheet(null)}
          onSaved={advancedSaved}
        />
      )}
    </div>
  );
}
function HistoryPanel({
  rows,
  hidden,
  initialTab,
  onEdit,
  onIncome,
}: {
  rows: LedgerRow[];
  hidden: boolean;
  initialTab: "Activity" | "Reports";
  onEdit: (r: LedgerRow) => void;
  onIncome: () => void;
}) {
  const [month, setMonth] = useState(() => ledgerMonth(new Date())),
    [tab, setTab] = useState(initialTab),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all"),
    [scope, setScope] = useState("month");
  const totals = monthly(rows, month);
  const visible = rows.filter(
    (r) =>
      (scope === "all" || ledgerMonth(r.occurred_at) === month) &&
      (filter === "all" ||
        (filter === "ious" && isIou(r)) ||
        (filter === "repayments" && isRepayment(r)) ||
        (filter === "review" && r.status === "needs_review") ||
        r.kind === filter) &&
      [r.person, r.category, r.note, LEDGER_KINDS[r.kind], r.reference_id]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="pocket-history">
      <section className="ledger-card ledger-net">
        <div className="ledger-month">
          <button
            className="ledger-icon"
            aria-label="Previous month"
            onClick={() => setMonth(monthShift(month, -1))}
          >
            <ChevronLeft size={18} />
          </button>
          <span>{monthLabel(month)}</span>
          <button
            className="ledger-icon"
            aria-label="Next month"
            onClick={() => setMonth(monthShift(month, 1))}
          >
            <ChevronRight size={18} />
          </button>
        </div>
        <div className="ledger-net-label">Monthly net</div>
        <strong className="ledger-hero">
          <Amount value={totals.net} hidden={hidden} animate />
        </strong>
        <div className="ledger-flow">
          <div>
            <span className="ledger-in">In</span>
            <strong>
              <Amount value={totals.income} hidden={hidden} />
            </strong>
          </div>
          <div>
            <span className="ledger-out">Out</span>
            <strong>
              <Amount value={totals.expense} hidden={hidden} />
            </strong>
          </div>
        </div>
      </section>
      <nav className="ledger-tabs" data-tab={tab} aria-label="History sections">
        {(["Activity", "Reports"] as const).map((t) => (
          <button
            key={t}
            className={tab === t ? "active" : ""}
            aria-current={tab === t ? "page" : undefined}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </nav>
      {tab === "Reports" ? (
        <Reports rows={rows} month={month} hidden={hidden} />
      ) : (
        <>
          <div className="ledger-search">
            <label>
              <Search size={17} />
              <input
                aria-label="Search activity"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search history"
              />
            </label>
            <select
              aria-label="Filter entries"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">All</option>
              <option value="income">Money in</option>
              <option value="expense">Spent</option>
              <option value="ious">IOUs</option>
              <option value="repayments">Repayments</option>
              <option value="review">Needs review</option>
            </select>
            <select
              aria-label="Activity period"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="month">Month</option>
              <option value="all">All time</option>
            </select>
          </div>
          <button className="pocket-income" onClick={onIncome}>
            <ArrowDownLeft size={16} /> Record money in
          </button>
          <section className="ledger-card ledger-list">
            {!visible.length ? (
              <div className="ledger-empty">
                <Wallet size={25} />
                <h2>No matching entries</h2>
              </div>
            ) : (
              visible.map((r, i) => (
                <div key={r.id} className="ledger-activity-entry" style={{
                  "--entry-delay": `${Math.min(i, 5) * 30}ms`,
                } as React.CSSProperties}>
                  {(!i || ledgerDay(visible[i - 1].occurred_at) !== ledgerDay(r.occurred_at)) && (
                    <div className="ledger-date">{dayLabel(ledgerDay(r.occurred_at))}</div>
                  )}
                  <button className="ledger-row" onClick={() => onEdit(r)}>
                    <span
                      className={
                        "ledger-row-icon " +
                        (r.kind === "income" || r.kind === "repayment_in" || r.kind === "receivable"
                          ? "ledger-in"
                          : "ledger-out")
                      }
                    >
                      {isIou(r) ? (
                        <Users size={18} />
                      ) : r.kind === "income" || r.kind === "repayment_in" ? (
                        <ArrowDownLeft size={18} />
                      ) : (
                        <ArrowUpRight size={18} />
                      )}
                    </span>
                    <span className="ledger-row-main">
                      <strong>{labelPerson(r)}</strong>
                      <small>
                        {LEDGER_KINDS[r.kind]}
                        {r.category ? " · " + r.category : ""} · {istLocal(r.occurred_at).slice(11)}
                        {r.status === "needs_review" ? " · Needs review" : ""}
                      </small>
                      {r.note && <small>{r.note}</small>}
                    </span>
                    <span className="ledger-row-value">
                      <Amount value={r.amount_paise} hidden={hidden} />
                      {isIou(r) && confirmed(r) && (
                        <small>{outstanding(r, rows) === 0n ? "Settled" : "Outstanding"}</small>
                      )}
                    </span>
                  </button>
                </div>
              ))
            )}
          </section>
        </>
      )}
    </div>
  );
}
function PocketDialog({
  title,
  onClose,
  busy = false,
  children,
  extra = "",
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: React.ReactNode;
  extra?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className={
        "pocket-dialog " +
        extra +
        (document.querySelector(".app-shell.color-mode") ? " color-mode" : "")
      }
      aria-label={title}
      data-no-tab-swipe
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !busy) onClose();
      }}
    >
      <div className="pocket-dialog-inner">
        <div className="pocket-sheet-grab" />
        <header>
          <h2>{title}</h2>
          <button
            type="button"
            className="pocket-close"
            aria-label="Close"
            onClick={onClose}
            disabled={busy}
          >
            <X size={20} />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}
function AmountPad({
  value,
  setValue,
  disabled = false,
}: {
  value: string;
  setValue: (s: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="pocket-keypad" aria-label="Number keypad" data-no-sheet-swipe>
      {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "backspace"].map((k) => (
        <button
          key={k}
          type="button"
          disabled={disabled}
          aria-label={k === "backspace" ? "Backspace" : k === "." ? "Decimal point" : k}
          onClick={() => setValue(appendKey(value, k))}
        >
          {k === "backspace" ? <Delete size={23} /> : k}
        </button>
      ))}
    </div>
  );
}
function QuickEntry({
  rows,
  initial,
  today,
  onClose,
  onSave,
}: {
  rows: LedgerRow[];
  initial: QuickKind;
  today: Date;
  onClose: () => void;
  onSave: (id: string, body: LedgerInput) => Promise<void>;
}) {
  const [kind, setKind] = useState(initial),
    [amount, setAmount] = useState(""),
    [choice, setChoice] = useState(""),
    [due, setDue] = useState<string | null>(null),
    [pick, setPick] = useState(false),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false);
  const id = useRef(crypto.randomUUID()),
    occurred = useRef<string | null>(null),
    locked = useRef(false);
  const input = useRef<HTMLInputElement>(null),
    dateInput = useRef<HTMLInputElement>(null);
  const tabs = Object.keys(QUICK_LABELS) as QuickKind[];
  const tabRoot = useRef<HTMLDivElement>(null);
  const changeKind = (k: QuickKind) => {
    if (k !== kind) {
      setKind(k);
      setChoice("");
      setDue(null);
      setPick(false);
      setErr("");
    }
  };
  const swipe = useSheetTabs(tabRoot, tabs.indexOf(kind), tabs.length, (i) => changeKind(tabs[i]), !busy);
  const save = async () => {
    if (locked.current) return;
    setErr("");
    try {
      const body = quickPayload(
        kind,
        amount,
        choice,
        due,
        occurred.current ?? (occurred.current = nowIso()),
      );
      locked.current = true;
      setBusy(true);
      await onSave(id.current, body);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  // Keypad is already rendered. Hardware numeric keys also work without
  // summoning the system keyboard; the inline name field remains normal text.
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.matches("input,textarea")) return;
      if (/^\d$/.test(e.key) || e.key === "." || e.key === "Backspace") {
        e.preventDefault();
        setAmount((v) => appendKey(v, e.key === "Backspace" ? "backspace" : e.key));
      }
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);
  const [whole, fraction] = amount.split(".");
  const pretty =
    BigInt(whole || "0").toLocaleString("en-IN") + (fraction !== undefined ? "." + fraction : "");
  return (
    <PocketDialog title="New entry" onClose={onClose} busy={busy} extra={"quick-entry " + kind}>
      <div className="pocket-tab-group" ref={tabRoot} style={swipe.style}>
        <div className="pocket-mode" aria-label="Entry type" role="tablist">
          <span className="pocket-mode-indicator sheet-tab-indicator" aria-hidden="true" />
          {tabs.map((k) => (
            <button type="button" role="tab" key={k} aria-selected={kind === k}
              id={`quick-tab-${k}`} aria-controls={`quick-panel-${k}`}
              className={kind === k ? "chosen" : ""} disabled={busy} onClick={() => changeKind(k)}>
              {QUICK_LABELS[k]}
            </button>
          ))}
        </div>
        <div className="sheet-tab-viewport" {...swipe.handlers}>
          <div className="sheet-tab-track">
            {tabs.map((panelKind, i) => {
              const active = kind === panelKind;
              const choices = recentOptions(rows, panelKind);
              return <div key={panelKind} className="sheet-tab-panel pocket-entry-panel" data-active={active}
                style={{ "--panel-index": i } as React.CSSProperties}
                role="tabpanel" id={`quick-panel-${panelKind}`} aria-labelledby={`quick-tab-${panelKind}`}
                inert={!active} aria-hidden={!active}>
                  <div className="pocket-entry-amount" aria-label="Amount in rupees">
                    <span>₹</span>
                    <output>{pretty}</output>
                    <i />
                  </div>
                  <label className="pocket-field-label" htmlFor={`quick-choice-${panelKind}`}>
                    {panelKind === "expense" ? "Category" : "Person"}
                  </label>
                  {choices.length > 0 && (
                    <div className="pocket-chips">
                      {choices.map((c) => (
                        <button
                          type="button"
                          className={(active && choice === c) ? "chosen" : ""}
                          aria-pressed={(active && choice === c)}
                          key={c}
                          onClick={() => setChoice(c)}
                        >
                          {(active && choice === c) && <Check size={13} />} {c}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="pocket-inline">
                    <Plus size={16} />
                    <input
                      id={`quick-choice-${panelKind}`}
                      ref={active ? input : undefined}
                      maxLength={panelKind === "expense" ? 100 : 200}
                      value={active ? choice : ""}
                      onChange={(e) => setChoice(e.target.value)}
                      placeholder={panelKind === "expense" ? "New category" : "Type a name"}
                      autoComplete="off"
                    />
                  </div>
                  {panelKind !== "expense" && (
                    <div className="pocket-due">
                      <div className="pocket-field-label">
                        Due date{" "}
                        <small>
                          optional{" "}
                          {active && due && (
                            <button
                              type="button"
                              aria-label="Clear due date"
                              onClick={() => {
                                setDue(null);
                                setPick(false);
                              }}
                            >
                              <X size={13} />
                            </button>
                          )}
                        </small>
                      </div>
                      <div className="pocket-due-chips">
                        {(["tomorrow", "week", "month"] as const).map((p, i) => {
                          const d = duePreset(p, today);
                          return (
                            <button
                              type="button"
                              key={p}
                              className={(active && due === d) ? "chosen" : ""}
                              aria-pressed={(active && due === d)}
                              onClick={() => {
                                setDue((active && due === d) ? null : d);
                                setPick(false);
                              }}
                            >
                              {["Tomorrow", "1 week", "Month end"][i]}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          className={active && pick ? "chosen" : ""}
                          onClick={() => {
                            setPick(true);
                            requestAnimationFrame(() => {
                              try {
                                dateInput.current?.showPicker?.();
                              } catch {}
                            });
                          }}
                        >
                          Pick <CalendarDays size={13} />
                        </button>
                      </div>
                      {active && pick && (
                        <input
                          aria-label="Pick due date"
                          ref={active ? dateInput : undefined}
                          type="date"
                          value={due ?? ""}
                          onChange={(e) => setDue(e.target.value || null)}
                        />
                      )}
                    </div>
                  )}
              </div>;
            })}
          </div>
        </div>
      </div>
      <AmountPad value={amount} setValue={setAmount} disabled={busy} />
      {err && (
        <p className="pocket-error" role="alert">
          {err}
        </p>
      )}
      <button className="pocket-save" disabled={busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save entry"} {busy ? <span className="pocket-save-spinner" aria-hidden="true" /> : <Check size={20} />}
      </button>
    </PocketDialog>
  );
}
function IouTickets({
  kind,
  ious,
  rows,
  total,
  today,
  hidden,
  busy,
  flying,
  arriving,
  onOpen,
  onSettle,
  onEdit,
  onDelete,
}: {
  kind: "receivable" | "payable";
  ious: LedgerRow[];
  rows: LedgerRow[];
  total: bigint;
  today: string;
  hidden: boolean;
  busy: boolean;
  flying: string | null;
  arriving: string | null;
  onOpen: (r: LedgerRow) => void;
  onSettle: (r: LedgerRow) => void;
  onEdit: (r: LedgerRow) => void;
  onDelete: (r: LedgerRow) => void;
}) {
  const ordered = [...ious].sort(
    (a, b) =>
      (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999") ||
      b.occurred_at.localeCompare(a.occurred_at),
  );
  const count = new Set(ious.map((r) => r.person.toLowerCase())).size;
  return (
    <section className={"pocket-iou-list " + kind}>
      <div className="pocket-iou-summary">
        <span>{kind === "receivable" ? "Total to receive" : "Total to pay"}</span>
        <strong>
          <Amount value={total} hidden={hidden} animate />
        </strong>
        <small>
          {count} {count === 1 ? "person" : "people"} · {ious.length} open{" "}
          {ious.length === 1 ? "IOU" : "IOUs"}
        </small>
      </div>
      {ordered.length ? (
        <>
          <div className="pocket-swipe-hint">
            Swipe right to settle <ArrowUpRight size={15} />
          </div>
          {ordered.map((r, i) => (
            <IouTicket
              key={r.id}
              r={r}
              remaining={outstanding(r, rows)}
              today={today}
              hidden={hidden}
              busy={busy}
              flying={flying === r.id}
              arriving={arriving === r.id}
              delay={Math.min(i, 6) * 35}
              onOpen={() => onOpen(r)}
              onSettle={() => onSettle(r)}
              onEdit={() => onEdit(r)}
              onDelete={() => onDelete(r)}
            />
          ))}
          <small className="pocket-ticket-footer">Tap a ticket for payments & history</small>
        </>
      ) : (
        <div className="pocket-empty">
          <Check size={31} />
          <h2>All clear</h2>
          <p>No outstanding IOUs.</p>
        </div>
      )}
    </section>
  );
}
function IouTicket({
  r,
  remaining,
  today,
  hidden,
  busy,
  flying,
  arriving,
  delay,
  onOpen,
  onSettle,
  onEdit,
  onDelete,
}: {
  r: LedgerRow;
  remaining: bigint;
  today: string;
  hidden: boolean;
  busy: boolean;
  flying: boolean;
  arriving: boolean;
  delay: number;
  onOpen: () => void;
  onSettle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [actions, setActions] = useState(false);
  const { rootRef, cardRef, dir, armed, handlers } = useHabitSwipe((direction) => {
    if (direction === "right") {
      setActions(false);
      onSettle();
    } else setActions(true);
  }, busy || flying);
  const paid = BigInt(r.amount_paise) - remaining,
    overdue = r.due_on && r.due_on < today;
  const initials = r.person
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((x) => x[0])
    .join("")
    .toUpperCase();
  return (
    <div
      ref={rootRef}
      data-no-tab-swipe="true"
      className={[
        "pocket-ticket-wrap",
        actions ? "show-actions" : "",
        dir ? "dir-" + dir : "",
        armed ? "armed" : "",
        flying ? "flying" : "",
        arriving ? "arriving" : "",
      ].join(" ")}
      style={{ "--ticket-delay": delay + "ms" } as React.CSSProperties}
    >
      <div className="pocket-settle-under" aria-hidden="true">
        <span className="pocket-settle-check">
          <Check size={26} />
        </span>
        <small>Done</small>
      </div>
      <div className="pocket-edit-under" aria-hidden={!actions}>
        <button
          type="button"
          tabIndex={actions ? 0 : -1}
          disabled={!actions || busy}
          onClick={onEdit}
        >
          <Pencil size={18} />
          <small>Edit</small>
        </button>
        <button
          type="button"
          tabIndex={actions ? 0 : -1}
          disabled={!actions || busy}
          onClick={onDelete}
        >
          <Trash2 size={18} />
          <small>Delete</small>
        </button>
      </div>
      <div ref={cardRef} {...handlers} className="pocket-ticket-card">
        <button
          className="pocket-ticket-content"
          aria-label={`Open ${r.person} IOU`}
          onClick={() => {
            if (actions) setActions(false);
            else onOpen();
          }}
        >
          <span className="pocket-ticket-top">
            <span className="pocket-avatar">{initials || "?"}</span>
            <span className="pocket-ticket-person">
              <strong>{r.person}</strong>
              <small className={overdue ? "late" : ""}>{relativeDue(r.due_on, today)}</small>
            </span>
            <ChevronRight size={17} />
          </span>
          <strong className="pocket-ticket-amount">
            <Amount value={remaining} hidden={hidden} />
          </strong>
          {!hidden ? (
            <span className="pocket-progress" aria-label="Repayment progress">
              <i style={{ transform: `scaleX(${ratio(paid, BigInt(r.amount_paise)) / 100})` }} />
            </span>
          ) : (
            <span className="pocket-progress" aria-label="Repayment progress hidden" />
          )}
          <span className="pocket-ticket-bottom">
            <small>
              {hidden
                ? "Amounts hidden"
                : `${formatPaise(paid)} of ${formatPaise(r.amount_paise)} ${r.kind === "receivable" ? "received" : "paid"}`}
            </small>
            <span>
              Partial payment <ChevronRight size={13} />
            </span>
          </span>
        </button>
      </div>
    </div>
  );
}
function IouDetail({
  r,
  rows,
  hidden,
  onClose,
  onPay,
  onEdit,
  onEditPayment,
  onDelete,
}: {
  r: LedgerRow;
  rows: LedgerRow[];
  hidden: boolean;
  onClose: () => void;
  onPay: (amount: bigint, id: string, occurred: string) => Promise<void>;
  onEdit: () => void;
  onEditPayment: (r: LedgerRow) => void;
  onDelete: () => void;
}) {
  const remaining = outstanding(r, rows),
    [amount, setAmount] = useState(""),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false),
    [payment, setPayment] = useState(false);
  const pending = useRef<{ id: string; occurred: string } | null>(null),
    locked = useRef(false);
  const pay = async (full = false) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setErr("");
    try {
      const value = full ? remaining : BigInt(parsePaise(amount));
      if (value > remaining) throw new Error("Repayment exceeds the outstanding amount.");
      const p =
        pending.current ?? (pending.current = { id: crypto.randomUUID(), occurred: nowIso() });
      await onPay(value, p.id, p.occurred);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <PocketDialog title={r.person} onClose={onClose} busy={busy} extra={"iou-detail " + r.kind}>
      <div className="pocket-detail-amount">
        <span>Outstanding</span>
        <strong>
          <Amount value={remaining} hidden={hidden} />
        </strong>
        <small>{relativeDue(r.due_on, ledgerDay(new Date()))}</small>
      </div>
      {payment ? (
        <>
          <label className="pocket-field-label" htmlFor="payment-amount">
            Repayment amount
          </label>
          <input
            className="pocket-payment-input"
            id="payment-amount"
            inputMode="decimal"
            autoFocus
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
          />
          <button className="pocket-save" onClick={() => void pay()} disabled={busy}>
            {busy ? "Saving…" : "Save payment"} {busy ? <span className="pocket-save-spinner" aria-hidden="true" /> : <Check size={18} />}
          </button>
        </>
      ) : (
        <div className="pocket-detail-actions">
          <button
            className="pocket-save"
            onClick={() => void pay(true)}
            disabled={busy || remaining <= 0n}
          >
            {busy ? "Saving…" : "Mark done"} {busy ? <span className="pocket-save-spinner" aria-hidden="true" /> : <Check size={18} />}
          </button>
          <button
            className="pocket-secondary"
            onClick={() => setPayment(true)}
            disabled={busy || remaining <= 0n}
          >
            Record partial payment
          </button>
        </div>
      )}
      <h3>Payment history</h3>
      <div className="pocket-payments">
        {rows
          .filter((x) => x.iou_id === r.id)
          .map((p) => (
            <button key={p.id} onClick={() => onEditPayment(p)}>
              <span>
                {dayLabel(ledgerDay(p.occurred_at))}
                {!confirmed(p) ? " · Needs review" : ""}
              </span>
              <Amount value={p.amount_paise} hidden={hidden} />
            </button>
          ))}
        {!rows.some((x) => x.iou_id === r.id) && <small>No repayments yet.</small>}
      </div>
      {err && (
        <p className="pocket-error" role="alert">
          {err}
        </p>
      )}
      <div className="pocket-detail-footer">
        <button onClick={onEdit} disabled={busy}>
          <Pencil size={16} /> Edit
        </button>
        <button onClick={onDelete} disabled={busy}>
          <Trash2 size={16} /> Delete
        </button>
      </div>
    </PocketDialog>
  );
}

function Reports({ rows, month, hidden }: { rows: LedgerRow[]; month: string; hidden: boolean }) {
  const [kind, setKind] = useState<"income" | "expense">("expense");
  const data = Array.from({ length: 6 }, (_, i) => {
    const m = monthShift(month, i - 5);
    return { month: m, ...monthly(rows, m) };
  });
  const peak = data.reduce(
    (n, x) =>
      x.income > n ? (x.income > x.expense ? x.income : x.expense) : x.expense > n ? x.expense : n,
    1n,
  );
  const cats = categories(rows, month, kind),
    total = cats.reduce((n, x) => n + x.amount, 0n);
  let stop = 0;
  const palette = [
    "var(--ledger-c1)",
    "var(--ledger-c2)",
    "var(--ledger-c3)",
    "var(--ledger-c4)",
    "var(--ledger-c5)",
  ];
  const gradient = cats
    .map((x, i) => {
      const start = stop;
      stop = i === cats.length - 1 ? 100 : stop + ratio(x.amount, total);
      return palette[i % palette.length] + " " + start + "% " + stop + "%";
    })
    .join(", ");
  return (
    <div className="ledger-reports">
      <section className="ledger-card ledger-report">
        <h2>Monthly flow</h2>
        <div className="ledger-legend">
          <span className="ledger-in">
            <i /> Money in
          </span>
          <span className="ledger-out">
            <i /> Money out
          </span>
        </div>
        {hidden ? (
          <div className="ledger-empty">Amounts and chart hidden</div>
        ) : (
          <>
            <div className="ledger-bars" key={month}>
              {data.map((x) => (
                <div className="ledger-bar-group" key={x.month}>
                  <div
                    className="ledger-bar-pair"
                    aria-label={
                      monthLabel(x.month) +
                      ": In " +
                      formatPaise(x.income) +
                      ", Out " +
                      formatPaise(x.expense)
                    }
                  >
                    <div
                      className="ledger-bar in"
                      style={{ height: ratio(x.income, peak) + "%" }}
                    />
                    <div
                      className="ledger-bar out"
                      style={{ height: ratio(x.expense, peak) + "%" }}
                    />
                  </div>
                  <small>{monthLabel(x.month).slice(0, 3)}</small>
                </div>
              ))}
            </div>
            <div className="ledger-chart-values">
              {data.map((x) => (
                <div key={x.month}>
                  <span>{monthLabel(x.month).slice(0, 3)}</span>
                  <small className="ledger-in">{formatPaise(x.income)}</small>
                  <small className="ledger-out">{formatPaise(x.expense)}</small>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
      <section className="ledger-card ledger-report">
        <div className="ledger-report-head">
          <h2>Categories</h2>
          <select
            aria-label="Category report"
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="expense">Spending</option>
            <option value="income">Income</option>
          </select>
        </div>
        {hidden ? (
          <div className="ledger-empty">Amounts and breakdown hidden</div>
        ) : !cats.length ? (
          <div className="ledger-empty">
            No {kind === "expense" ? "spending" : "income"} in {monthLabel(month)}.
          </div>
        ) : (
          <>
            <div
              className="ledger-donut"
              key={month + kind}
              style={{ background: "conic-gradient(" + gradient + ")" }}
            >
              <div>
                <small>Total</small>
                <strong>{formatPaise(total)}</strong>
              </div>
            </div>
            <div className="ledger-categories">
              {cats.map((c, i) => (
                <div key={c.label}>
                  <i style={{ background: palette[i % palette.length] }} />
                  <span>
                    {c.label}
                    <small>{ratio(c.amount, total).toFixed(1)}%</small>
                  </span>
                  <strong>{formatPaise(c.amount)}</strong>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function EntrySheet({
  state,
  rows,
  onClose,
  onSaved,
}: {
  state: SheetState;
  rows: LedgerRow[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const edit = state.edit,
    iou = state.iou;
  const [id] = useState(() => edit?.id ?? crypto.randomUUID());
  const [amount, setAmount] = useState(() =>
    edit ? paiseDecimal(edit.amount_paise) : iou ? paiseDecimal(outstanding(iou, rows)) : "",
  );
  const [kind, setKind] = useState<LedgerKind>(
    edit?.kind ??
      (iou
        ? iou.kind === "receivable"
          ? "repayment_in"
          : "repayment_out"
        : (state.kind ?? "expense")),
  );
  const [person, setPerson] = useState(edit?.person ?? iou?.person ?? ""),
    [category, setCategory] = useState(edit?.category ?? ""),
    [note, setNote] = useState(edit?.note ?? "");
  const [date, setDate] = useState(edit ? istLocal(edit.occurred_at) : istLocal(new Date())),
    [due, setDue] = useState(edit?.due_on ?? ""),
    [link, setLink] = useState(edit?.iou_id ?? iou?.id ?? "");
  const [reference, setReference] = useState(edit?.reference_id ?? ""),
    [status, setStatus] = useState(edit?.status ?? "confirmed");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [deleting, setDeleting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    locked = useRef(false);
  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  const repayment = kind === "repayment_in" || kind === "repayment_out",
    principal = kind === "receivable" || kind === "payable";
  const options = rows.filter(
    (r) =>
      confirmed(r) &&
      ((kind === "repayment_in" && r.kind === "receivable") ||
        (kind === "repayment_out" && r.kind === "payable")) &&
      (outstanding(r, rows) > 0n || r.id === edit?.iou_id),
  );
  const linked = options.find((r) => r.id === link);
  const changeKind = (k: LedgerKind) => {
    setKind(k);
    setLink("");
    setError("");
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const paise = parsePaise(amount);
      if (repayment && !linked) throw new Error("Choose the IOU this repayment settles.");
      if (!repayment && !person.trim()) throw new Error("Enter a person or merchant.");
      if (repayment && linked) {
        const max =
          outstanding(linked, rows) +
          (edit?.iou_id === linked.id && confirmed(edit) ? BigInt(edit.amount_paise) : 0n);
        if (status === "confirmed" && BigInt(paise) > max)
          throw new Error("Repayment exceeds the outstanding amount.");
      }
      const body: LedgerInput = {
        amount_paise: paise,
        kind,
        person: repayment ? linked!.person : person.trim(),
        category: category.trim(),
        note: note.trim(),
        occurred_at:
          edit && date === istLocal(edit.occurred_at)
            ? edit.occurred_at
            : new Date(date + "+05:30").toISOString(),
        due_on: principal ? due || null : null,
        iou_id: repayment ? link : null,
        source: edit?.source ?? "manual",
        reference_id: reference.trim() || null,
        status,
      };
      if (edit) await api.ledger.edit(id, body);
      else await api.ledger.create({ ...body, id });
      await onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function remove() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await api.ledger.remove(id);
      await onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className={
        "ledger-sheet" + (document.querySelector(".app-shell.color-mode") ? " color-mode" : "")
      }
      aria-label={edit ? "Edit ledger entry" : "Add ledger entry"}
      data-no-tab-swipe
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target === dialog.current && !busy) onClose();
      }}
    >
      <form onSubmit={save} className="ledger-sheet-content">
        <header>
          <h2>{edit ? "Edit entry" : "Add entry"}</h2>
          <button
            type="button"
            className="ledger-icon"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
          >
            <X size={22} />
          </button>
        </header>
        <label className="ledger-amount-input">
          <span>Amount</span>
          <div>
            <span>₹</span>
            <input
              autoFocus
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
              aria-label="Amount in rupees"
            />
          </div>
        </label>
        <fieldset className="ledger-kind">
          <legend>Entry type</legend>
          {kinds
            .filter(
              (k) => edit || (state.iou ? isRepayment({ kind: k }) : !isRepayment({ kind: k })),
            )
            .map((k) => (
              <button
                type="button"
                key={k}
                aria-pressed={kind === k}
                className={kind === k ? "active" : ""}
                onClick={() => changeKind(k)}
              >
                {LEDGER_KINDS[k]}
              </button>
            ))}
        </fieldset>
        {repayment ? (
          <label>
            Link to IOU
            <select required value={link} onChange={(e) => setLink(e.target.value)}>
              <option value="">Choose IOU</option>
              {options.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.person} · {r.due_on ? dayLabel(r.due_on) : "No due date"} ·{" "}
                  {formatPaise(outstanding(r, rows))} remaining
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            {principal ? "Person" : "Person or merchant"}
            <input
              required
              maxLength={200}
              value={person}
              onChange={(e) => setPerson(e.target.value)}
            />
          </label>
        )}
        {repayment && (
          <p className="ledger-sheet-help">
            Repayment reduces the linked IOU, not your income or spending.
          </p>
        )}
        {principal && (
          <p className="ledger-sheet-help">This records an obligation, not income or spending.</p>
        )}
        <label>
          Date & time (IST)
          <input
            type="datetime-local"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        {principal && (
          <label>
            Due date
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
        )}
        {!repayment && !principal && (
          <label>
            Category
            <input
              maxLength={100}
              list="ledger-category-list"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="e.g. Food, Salary"
            />
            <datalist id="ledger-category-list">
              {[
                ...new Set([
                  "Food",
                  "Travel",
                  "Groceries",
                  "Shopping",
                  "Bills",
                  "Salary",
                  "Other",
                  ...rows.map((r) => r.category).filter(Boolean),
                ]),
              ].map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
        )}
        <label>
          Note (optional)
          <textarea
            maxLength={2000}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <details>
          <summary>Entry details</summary>
          <label>
            Reference ID (optional)
            <input
              maxLength={200}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="UPI reference"
            />
          </label>
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="confirmed">Confirmed</option>
              <option value="needs_review">Needs review</option>
            </select>
          </label>
        </details>
        {error && (
          <p className="ledger-form-error" role="alert">
            {error}
          </p>
        )}
        <button className="ledger-save" disabled={busy} type="submit">
          {busy ? "Saving…" : edit ? "Save changes" : "Save entry"}
        </button>
        {edit &&
          (deleting ? (
            <div className="ledger-delete-confirm">
              <span>Delete this entry? Linked repayment balances will be recalculated.</span>
              <button type="button" disabled={busy} onClick={() => void remove()}>
                Confirm delete
              </button>
              <button type="button" disabled={busy} onClick={() => setDeleting(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="ledger-delete"
              disabled={busy}
              onClick={() => setDeleting(true)}
            >
              Delete entry
            </button>
          ))}
      </form>
    </dialog>,
    document.body,
  );
}
