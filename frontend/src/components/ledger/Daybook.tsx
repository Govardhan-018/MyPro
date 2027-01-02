import {PendingDot} from "../ui/OfflineIndicator";
import { useMemo, useState, useId } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Download,
  EyeOff,
  Plus,
  Search,
  Receipt,
  Users,
  Tag,
  Check,
  CalendarRange,
  ArrowRight,
  Coffee,
  ShoppingBasket,
  Car,
  House,
  BookOpen,
  ShoppingBag,
  HeartPulse,
  Clapperboard,
  Scissors,
  Smartphone,
} from "lucide-react";
import {
  confirmed,
  formatPaise,
  ledgerCategory,
  ledgerTitle,
  istLocal,
  ledgerDay,
  ledgerMonth,
  monthShift,
  LEDGER_KINDS,
  isIou,
  type LedgerRow,
  type LedgerKind,
} from "@mypro/shared";
import {
  activityRows,
  calendarDays,
  categoryTotals,
  cumulativeSeries,
  daysInMonth,
  exportLedgerCsv,
  fraction,
  groupDays,
  ledgerTotals,
  monthlySeries,
  peopleGroups,
  type DaybookFilter,
} from "./daybookModel";
import "./daybook.css";

type Tab = "Daybook" | "Activity" | "Reports" | "Categories" | "People";
type Report = "Pace" | "Categories" | "Days" | "Trend";
const monthLabel = (m: string) =>
  new Date(m + "-01T12:00:00Z").toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
const shortDay = (d: string) =>
  new Date(d + "T12:00:00Z").toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });
const smallMonth = (m: string) => monthLabel(m).split(" ")[0].slice(0, 3) + " " + m.slice(2, 4);
const money = (v: bigint | number, hidden: boolean) => (hidden ? "₹ ••••" : formatPaise(v));
const iconForCategory: Record<string, typeof Coffee> = {
  "Food & drinks": Coffee,
  Groceries: ShoppingBasket,
  Transport: Car,
  Housing: House,
  Education: BookOpen,
  Bills: Smartphone,
  Shopping: ShoppingBag,
  Health: HeartPulse,
  Entertainment: Clapperboard,
  "Personal care": Scissors,
};
const signMoney = (r: LedgerRow, hidden: boolean) =>
  hidden
    ? money(r.amount_paise, true)
    : (r.kind === "expense" ? "−" : r.kind === "income" ? "+" : "") + money(r.amount_paise, false);
const Empty = ({ title, detail }: { title: string; detail: string }) => (
  <div className="daybook-empty">
    <span>
      <Receipt size={22} />
    </span>
    <strong>{title}</strong>
    <small>{detail}</small>
  </div>
);
const Private = () => (
  <div className="daybook-private">
    <EyeOff size={18} /> Amounts and chart proportions hidden
  </div>
);
const MotionSection = ({ children, id }: { children: React.ReactNode; id: string }) => {
  const reduced = useReducedMotion();
  return (
    <motion.div
      key={id}
      initial={reduced ? false : { opacity: 0, y: 7 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      className="daybook-panel"
    >
      {children}
    </motion.div>
  );
};
export function Daybook({
  rows,
  hidden,
  initialTab,
  today,
  onOpen,
  onAdd,
  onIou,
}: {
  rows: LedgerRow[];
  hidden: boolean;
  initialTab: "Daybook" | "Activity" | "Reports";
  today: string;
  onOpen: (r: LedgerRow) => void;
  onAdd: (kind: LedgerKind, day?: string) => void;
  onIou: (r: LedgerRow) => void;
}) {
  const [month, setMonth] = useState(today.slice(0, 7)),
    [tab, setTab] = useState<Tab>(initialTab),
    [day, setDay] = useState(today),
    [filter, setFilter] = useState<DaybookFilter>("money"),
    [query, setQuery] = useState(""),
    [category, setCategory] = useState(""),
    [scope, setScope] = useState<"month" | "all" | "custom">("month"),
    [from, setFrom] = useState(month + "-01"),
    [to, setTo] = useState(today),
    [range, setRange] = useState(false),
    [limit, setLimit] = useState(40),
    [report, setReport] = useState<Report>("Categories"),
    [selectedPerson, setSelectedPerson] = useState("");
  const monthRows = useMemo(
    () => rows.filter((r) => ledgerMonth(r.occurred_at) === month),
    [rows, month],
  );
  const scopeRows = useMemo(
    () =>
      scope === "month"
        ? monthRows
        : scope === "all"
          ? rows
          : rows.filter((r) => {
              const d = ledgerDay(r.occurred_at);
              return d >= from && d <= to;
            }),
    [scope, monthRows, rows, from, to],
  );
  const groups = useMemo(() => groupDays(monthRows), [monthRows]);
  const days = useMemo(() => new Map(groups.map((g) => [g.day, g])), [groups]);
  const totals = useMemo(
    () => ledgerTotals(tab === "Daybook" ? monthRows : scopeRows),
    [tab, monthRows, scopeRows],
  );
  const cats = useMemo(() => categoryTotals(scopeRows), [scopeRows]);
  const filtered = useMemo(
    () => activityRows(scopeRows, filter, query, category),
    [scopeRows, filter, query, category],
  );
  const max = groups.reduce((m, g) => (g.expense > m ? g.expense : m), 0n);
  const changeMonth = (delta: number) => {
    const next = monthShift(month, delta);
    setMonth(next);
    setDay(next === today.slice(0, 7) ? today : next + "-01");
    setScope("month");
    setLimit(40);
  };
  const openTab = (t: Tab) => {
    setTab(t);
    setLimit(40);
    if (t === "Daybook") {
      setScope("month");
      setCategory("");
    }
    if (t === "Activity") {
      setCategory("");
      setFilter("money");
    }
  };
  const showCategory = (label: string) => {
    setCategory(label);
    setFilter("expense");
    setTab("Activity");
    setLimit(40);
    setQuery("");
  };
  const entry = (r: LedgerRow) => {
    const Icon = iconForCategory[ledgerCategory(r)] || ArrowUpRight;
    const title = ledgerTitle(r);
    const label = r.kind === "expense" ? ledgerCategory(r) : LEDGER_KINDS[r.kind];
    return (
      <button
        key={r.id}
        className="daybook-entry"
        onClick={() => (isIou(r) ? onIou(r) : onOpen(r))}
      >
        <span className={"daybook-entry-icon " + r.kind}>
          {r.kind === "income" ? (
            <ArrowDownLeft size={18} />
          ) : r.kind === "transfer" ? (
            <ArrowLeftRight size={18} />
          ) : isIou(r) ? (
            <Users size={18} />
          ) : (
            <Icon size={18} />
          )}
        </span>
        <span className="daybook-entry-main">
          <strong>{ledgerTitle(r)}<PendingDot domain="ledger" id={r.id}/></strong>
          <small>
            {title.trim().toLowerCase() !== label.trim().toLowerCase() ? label + " · " : ""}
            {istLocal(r.occurred_at).slice(11)}
            {!confirmed(r) ? " · Needs review" : ""}
          </small>
        </span>
        <span className={"daybook-money " + r.kind}>{signMoney(r, hidden)}</span>
        <ChevronRight size={15} />
      </button>
    );
  };
  const activityList = (data: LedgerRow[], grouped: boolean) =>
    data.length ? (
      grouped ? (
        groupDays(data.slice(0, limit)).map((g) => {
          const full = ledgerTotals(data.filter((r) => ledgerDay(r.occurred_at) === g.day));
          return (
            <section key={g.day} className="daybook-daygroup">
              <div className="daybook-dayheading">
                <strong>{shortDay(g.day)}</strong>
                <span>
                  Out {money(full.expense, hidden)}
                  {full.income > 0n && <> · In {money(full.income, hidden)}</>}
                </span>
              </div>
              {g.entries.map(entry)}
            </section>
          );
        })
      ) : (
        data.map(entry)
      )
    ) : (
      <Empty title="No matching entries" detail="Try another period or record an entry." />
    );
  const summary = (
    <div className="daybook-totals">
      <div>
        <span>Spent</span>
        <strong className="expense">{money(totals.expense, hidden)}</strong>
      </div>
      <div>
        <span>Income</span>
        <strong className="income">{money(totals.income, hidden)}</strong>
      </div>
      <div>
        <span>Net</span>
        <strong>{money(totals.net, hidden)}</strong>
      </div>
    </div>
  );
  const exportCsv = () => {
    if (hidden) return;
    const blob = new Blob([exportLedgerCsv(filtered)], { type: "text/csv;charset=utf-8" }),
      url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "mypro-ledger.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const selected = days.get(day);
  const dailyEntries =
    selected?.entries.filter(
      (r) => r.kind === "expense" || r.kind === "income" || r.kind === "transfer",
    ) || [];
  const people = useMemo(() => peopleGroups(rows), [rows]);
  const person = people.find((p) => p.name === selectedPerson);
  const reduced = useReducedMotion();
  return (
    <div className="daybook">
      <div className="daybook-nav" aria-label="History sections">
        {(["Daybook", "Activity", "Reports", "Categories", "People"] as Tab[]).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => openTab(t)}>
            {tab === t && (
              <motion.span
                layoutId="ledger-daybook-tab"
                className="daybook-nav-active"
                transition={
                  reduced ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 42 }
                }
              />
            )}
            <span>{t}</span>
          </button>
        ))}
      </div>
      {tab !== "People" && (
        <>
          <div className="daybook-month">
            <div>
              <button aria-label="Previous month" onClick={() => changeMonth(-1)}>
                <ChevronLeft size={20} />
              </button>
              <strong>
                {scope === "month" || tab === "Daybook"
                  ? monthLabel(month)
                  : scope === "all"
                    ? "All time"
                    : "Custom range"}
              </strong>
              <button aria-label="Next month" onClick={() => changeMonth(1)}>
                <ChevronRight size={20} />
              </button>
            </div>
            <button aria-label="Date range" onClick={() => setRange(!range)}>
              <CalendarRange size={19} />
            </button>
          </div>
          {range && (
            <div className="daybook-range">
              <div className="daybook-chips">
                {(["month", "all", "custom"] as const).map((s) => (
                  <button
                    key={s}
                    aria-pressed={scope === s}
                    onClick={() => {
                      setScope(s);
                      if (tab === "Daybook" && s !== "month") setTab("Activity");
                      setLimit(40);
                    }}
                  >
                    {s === "month" ? "Month" : s === "all" ? "All time" : "Custom"}
                  </button>
                ))}
              </div>
              {scope === "custom" && (
                <div className="daybook-date-fields">
                  <label>
                    From
                    <input
                      type="date"
                      value={from}
                      max={to}
                      onChange={(e) => {
                        if (e.target.value) {
                          setFrom(e.target.value);
                          setLimit(40);
                        }
                      }}
                    />
                  </label>
                  <label>
                    To
                    <input
                      type="date"
                      value={to}
                      min={from}
                      onChange={(e) => {
                        if (e.target.value) {
                          setTo(e.target.value);
                          setLimit(40);
                        }
                      }}
                    />
                  </label>
                </div>
              )}
              <button className="daybook-link" onClick={() => setRange(false)}>
                Done <Check size={16} />
              </button>
            </div>
          )}
        </>
      )}
      {tab === "Daybook" && (
        <MotionSection id="daybook">
          {summary}
          <section className="daybook-calendar" data-no-tab-swipe>
            <div className="daybook-sectionhead">
              <div>
                <h2>Spending rhythm</h2>
                <small>Tap a day to inspect its entries</small>
              </div>
              <CalendarDays size={19} />
            </div>
            <div className="daybook-weekdays">
              {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
                <span key={i}>{d}</span>
              ))}
            </div>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={month}
                initial={reduced ? false : { opacity: 0, x: 9 }}
                animate={{ opacity: 1, x: 0 }}
                exit={reduced ? undefined : { opacity: 0, x: -6 }}
                transition={{ duration: 0.19 }}
                className="daybook-calendar-grid"
                drag={reduced ? false : "x"}
                dragDirectionLock
                dragConstraints={{ left: 0, right: 0 }}
                dragElastic={0.2}
                dragMomentum={false}
                onDragEnd={(_, info) => {
                  if (Math.abs(info.offset.x) > 60 || Math.abs(info.velocity.x) > 450)
                    changeMonth(info.offset.x < 0 ? -1 : 1);
                }}
                style={{ touchAction: "pan-y" }}
              >
                {calendarDays(month).map((d, i) => {
                  const g = d ? days.get(d) : undefined;
                  const heat =
                    !hidden && g && g.expense > 0n
                      ? Math.max(0.17, fraction(g.expense, max) * 0.78)
                      : 0;
                  return d ? (
                    <button
                      key={d}
                      aria-pressed={day === d}
                      aria-label={`${shortDay(d)}${hidden ? "" : ", spent " + formatPaise(g?.expense || 0n)}`}
                      className={d === today ? "today" : ""}
                      style={
                        {
                          "--heat": heat,
                          "--day-ink": heat >= 0.48 ? "var(--p-ink)" : "var(--p-text)",
                        } as React.CSSProperties
                      }
                      onClick={() => setDay(d)}
                    >
                      <span>{Number(d.slice(-2))}</span>
                      {!hidden && g && g.income > 0n && <i className="daybook-income-dot" />}
                    </button>
                  ) : (
                    <span key={"blank" + i} />
                  );
                })}
              </motion.div>
            </AnimatePresence>
            <div className="daybook-calendar-note">
              {hidden ? (
                <>
                  <EyeOff size={14} /> Amounts hidden
                </>
              ) : (
                <>
                  <span>Less</span>
                  <span className="daybook-heat-legend">
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                  <span>More</span>
                  <span className="daybook-income-label">
                    <i /> Income
                  </span>
                </>
              )}
            </div>
          </section>
          <div className="daybook-sectionhead">
            <div>
              <h2>{shortDay(day)}</h2>
              <small>{dailyEntries.length} entries</small>
            </div>
            <strong className="daybook-money expense">
              {money(selected?.expense || 0n, hidden)}
            </strong>
          </div>
          {activityList(dailyEntries, false)}
          <div className="daybook-actions">
            <button onClick={() => onAdd("expense", day)}>
              <Plus size={17} /> Record expense
            </button>
            <button onClick={() => openTab("Activity")}>
              All activity <ArrowRight size={16} />
            </button>
          </div>
        </MotionSection>
      )}
      {tab === "Activity" && (
        <MotionSection id="activity">
          {summary}
          <div className="daybook-controls">
            <label>
              <Search size={17} />
              <input
                placeholder="Search entries"
                aria-label="Search activity"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(40);
                }}
              />
            </label>
            <select
              aria-label="Filter entries"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value as DaybookFilter);
                setLimit(40);
              }}
            >
              <option value="money">Money in / out</option>
              <option value="expense">Spent</option>
              <option value="income">Income</option>
              <option value="transfer">Transfers</option>
              <option value="review">Needs review</option>
              <option value="all">All records</option>
            </select>
          </div>
          {category && (
            <button className="daybook-link" onClick={() => setCategory("")}>
              {category} ×
            </button>
          )}
          <div className="daybook-actions">
            <button onClick={() => onAdd("expense")}>
              <Plus size={16} /> Spent
            </button>
            <button onClick={() => onAdd("income")}>
              <ArrowDownLeft size={16} /> Income
            </button>
            <button onClick={() => onAdd("transfer")}>
              <ArrowLeftRight size={16} /> Transfer
            </button>
          </div>
          <div className="daybook-sectionhead">
            <h2>{filtered.length} entries</h2>
            <button
              className="daybook-link"
              disabled={hidden || !filtered.length}
              onClick={exportCsv}
            >
              <Download size={16} /> CSV
            </button>
          </div>
          {hidden && <small className="daybook-muted">Show amounts to export CSV.</small>}
          {activityList(filtered, true)}
          {filtered.length > limit && (
            <button className="daybook-more" onClick={() => setLimit((v) => v + 40)}>
              Show more <ChevronDown size={16} />
            </button>
          )}
        </MotionSection>
      )}
      {tab === "Reports" && (
        <MotionSection id="reports">
          {summary}
          <div className="daybook-report-switch" aria-label="Report type">
            {(["Categories", "Pace", "Days", "Trend"] as Report[]).map((r) => (
              <button aria-pressed={report === r} key={r} onClick={() => setReport(r)}>
                {r}
              </button>
            ))}
          </div>
          <section className="daybook-analytics" data-no-tab-swipe>
            <div className="daybook-sectionhead">
              <h2>
                {
                  {
                    Categories: "Where money went",
                    Pace: "Spending pace",
                    Days: "Heavy spending days",
                    Trend: "Monthly trend",
                  }[report]
                }
              </h2>
              <Tag size={17} />
            </div>
            {hidden ? (
              <Private />
            ) : report === "Categories" ? (
              <Ranked cats={cats} total={totals.expense} onSelect={showCategory} />
            ) : report === "Pace" ? (
              scope === "month" ? (
                <PaceChart rows={rows} month={month} today={today} />
              ) : (
                <Empty
                  title="Select a month"
                  detail="Pace compares the same days of adjacent months."
                />
              )
            ) : report === "Days" ? (
              scope === "month" ? (
                <DayBars
                  groups={groups}
                  month={month}
                  onSelect={(d) => {
                    setDay(d);
                    setTab("Daybook");
                  }}
                />
              ) : (
                <Empty title="Select a month" detail="Daily bars display one calendar month." />
              )
            ) : (
              <Trend rows={rows} month={month} />
            )}
          </section>
          {scope === "month" && (
            <div className="daybook-average">
              <span>
                <small>Average per calendar day</small>
                <strong>
                  {money(
                    totals.expense /
                      BigInt(
                        month === today.slice(0, 7) ? Number(today.slice(-2)) : daysInMonth(month),
                      ),
                    hidden,
                  )}
                </strong>
              </span>
              <span>
                <small>Transfers excluded</small>
                <strong>{money(totals.transfers, hidden)}</strong>
              </span>
            </div>
          )}
        </MotionSection>
      )}
      {tab === "Categories" && (
        <MotionSection id="categories">
          <div className="daybook-sectionhead">
            <div>
              <h2>Spending categories</h2>
              <small>Tap to view transactions. Edit a category in entry details.</small>
            </div>
            <Tag size={18} />
          </div>
          {hidden ? <Private /> : null}
          {cats.length ? (
            cats.map((c) => (
              <button
                key={c.label}
                className="daybook-category-row"
                onClick={() => showCategory(c.label)}
              >
                <span className="daybook-entry-icon">
                  <Tag size={17} />
                </span>
                <strong>{c.label}</strong>
                <span className="daybook-money">{money(c.amount, hidden)}</span>
                <ChevronRight size={15} />
              </button>
            ))
          ) : (
            <Empty
              title="No categories yet"
              detail="Categories appear when you record a confirmed expense."
            />
          )}
        </MotionSection>
      )}
      {tab === "People" && (
        <MotionSection id="people">
          <div className="daybook-sectionhead">
            <div>
              <h2>{person ? person.name : "Person-wise IOUs"}</h2>
              <small>All time · excluded from income and spending</small>
            </div>
            {person && (
              <button className="daybook-link" onClick={() => setSelectedPerson("")}>
                All people
              </button>
            )}
          </div>
          {person ? (
            <>
              {person.entries.map(({ row, remaining }) => (
                <button className="daybook-category-row" key={row.id} onClick={() => onIou(row)}>
                  <span className="daybook-entry-icon">
                    <Users size={17} />
                  </span>
                  <span className="daybook-entry-main">
                    <strong>{LEDGER_KINDS[row.kind]}</strong>
                    <small>
                      {shortDay(ledgerDay(row.occurred_at))} ·{" "}
                      {!confirmed(row)
                        ? "Needs review"
                        : remaining === 0n
                          ? "Settled"
                          : "Outstanding"}
                    </small>
                  </span>
                  <span className="daybook-money">{money(remaining, hidden)}</span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </>
          ) : people.length ? (
            people.map((p) => (
              <button
                className="daybook-person"
                key={p.name}
                onClick={() => setSelectedPerson(p.name)}
              >
                <div>
                  <strong>{p.name}</strong>
                  <small>{p.entries.length} records</small>
                </div>
                <div>
                  <span>
                    I'll get <b className="income">{money(p.receive, hidden)}</b>
                  </span>
                  <span>
                    I'll give <b className="expense">{money(p.pay, hidden)}</b>
                  </span>
                </div>
                <ChevronRight size={17} />
              </button>
            ))
          ) : (
            <Empty title="No IOUs yet" detail="Record money owed to you or by you." />
          )}
          <div className="daybook-actions">
            <button onClick={() => onAdd("receivable")}>
              <Plus size={16} /> I'll get
            </button>
            <button onClick={() => onAdd("payable")}>
              <Plus size={16} /> I'll give
            </button>
          </div>
        </MotionSection>
      )}
    </div>
  );
}
function Ranked({
  cats,
  total,
  onSelect,
}: {
  cats: { label: string; amount: bigint }[];
  total: bigint;
  onSelect: (s: string) => void;
}) {
  const reduce = useReducedMotion();
  return cats.length ? (
    <div className="daybook-ranked">
      {cats.map((c, i) => (
        <button key={c.label} onClick={() => onSelect(c.label)}>
          <div>
            <strong>{c.label}</strong>
            <span>
              {formatPaise(c.amount)} · {Math.round(fraction(c.amount, total) * 100)}%
            </span>
          </div>
          <div className="daybook-track">
            <motion.i
              initial={reduce ? false : { scaleX: 0 }}
              animate={{ scaleX: fraction(c.amount, total) }}
              transition={{
                duration: reduce ? 0 : 0.65,
                delay: reduce ? 0 : Math.min(i, 4) * 0.035,
                ease: [0.22, 1, 0.36, 1],
              }}
            />
          </div>
        </button>
      ))}
    </div>
  ) : (
    <Empty
      title="No spending recorded"
      detail="Add an expense to see a meaningful category breakdown."
    />
  );
}
function PaceChart({ rows, month, today }: { rows: LedgerRow[]; month: string; today: string }) {
  const previous = monthShift(month, -1);
  const n = Math.min(
    month === today.slice(0, 7) ? Number(today.slice(-2)) : daysInMonth(month),
    daysInMonth(previous),
  );
  const current = cumulativeSeries(rows, month, n),
    prior = cumulativeSeries(rows, previous, n);
  const [selected, setSelected] = useState(n - 1);
  const index = Math.min(n - 1, Math.max(0, selected));
  const id = useId();
  const reduced = useReducedMotion();
  if (
    !rows.some(
      (r) => confirmed(r) && r.kind === "expense" && ledgerMonth(r.occurred_at) === previous,
    ) ||
    !rows.some((r) => confirmed(r) && r.kind === "expense" && ledgerMonth(r.occurred_at) === month)
  )
    return (
      <Empty
        title="Not enough history"
        detail="Record expenses in both months to compare spending pace."
      />
    );
  const peak = [...current, ...prior].reduce((a, b) => (a > b ? a : b), 1n);
  const x = (i: number) => 54 + (i * 254) / Math.max(1, n - 1),
    y = (v: bigint) => 120 - fraction(v, peak) * 98;
  const points = (vs: bigint[]) => vs.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const delta = current[index] - prior[index];
  return (
    <div className="daybook-pace">
      <div className="daybook-chart-readout">
        <span>Through day {index + 1}</span>
        <strong>
          {formatPaise(delta < 0n ? -delta : delta)}{" "}
          {delta === 0n ? "difference" : delta > 0n ? "more" : "less"}
        </strong>
      </div>
      <svg
        viewBox="0 0 320 140"
        role="img"
        aria-label="Cumulative spending in current and previous month"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setSelected(
            Math.max(
              0,
              Math.min(
                n - 1,
                Math.round(((((e.clientX - r.left) / r.width) * 320 - 54) / 254) * (n - 1)),
              ),
            ),
          );
        }}
      >
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--p-accent)" stopOpacity=".22" />
            <stop offset="100%" stopColor="var(--p-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[22, 71, 120].map((v, i) => (
          <g key={v}>
            <line x1="54" x2="308" y1={v} y2={v} stroke="var(--p-line)" strokeDasharray="3 5" />
            <text x="48" y={v + 3} textAnchor="end">
              {i === 2
                ? "₹0"
                : new Intl.NumberFormat("en-IN", {
                    notation: "compact",
                    maximumFractionDigits: 1,
                    currency: "INR",
                    style: "currency",
                  }).format(Number(i === 0 ? peak : peak / 2n) / 100)}
            </text>
          </g>
        ))}
        <polygon points={`54,120 ${points(current)} 308,120`} fill={`url(#${id})`} />
        <polyline
          points={points(prior)}
          fill="none"
          stroke="var(--p-muted)"
          strokeWidth="2"
          strokeDasharray="4 4"
        />
        <motion.polyline
          points={points(current)}
          fill="none"
          stroke="var(--p-accent)"
          strokeWidth="2.8"
          strokeLinejoin="round"
          strokeLinecap="round"
          initial={reduced ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: reduced ? 0 : 0.8, ease: [0.22, 1, 0.36, 1] }}
        />
        <line
          x1={x(index)}
          x2={x(index)}
          y1="18"
          y2="120"
          stroke="var(--p-text)"
          strokeOpacity=".4"
        />
        <circle
          cx={x(index)}
          cy={y(current[index])}
          r="4.5"
          fill="var(--p-accent)"
          stroke="var(--p-bg)"
          strokeWidth="2"
        />
        <circle cx={x(index)} cy={y(prior[index])} r="3.5" fill="var(--p-muted)" />
        <text x="54" y="137">
          1
        </text>
        <text x="181" y="137" textAnchor="middle">
          {Math.ceil(n / 2)}
        </text>
        <text x="308" y="137" textAnchor="end">
          {n}
        </text>
      </svg>
      <input
        aria-label="Comparison day"
        type="range"
        min="1"
        max={n}
        value={index + 1}
        onChange={(e) => setSelected(Number(e.target.value) - 1)}
      />
      <div className="daybook-chart-legend">
        <span>
          <i /> {smallMonth(month)} <b>{formatPaise(current[index])}</b>
        </span>
        <span>
          <i /> {smallMonth(previous)} <b>{formatPaise(prior[index])}</b>
        </span>
      </div>
    </div>
  );
}
function DayBars({
  groups,
  month,
  onSelect,
}: {
  groups: ReturnType<typeof groupDays>;
  month: string;
  onSelect: (d: string) => void;
}) {
  const reduce = useReducedMotion();
  const actual = groups.filter((g) => g.expense > 0n);
  if (!actual.length)
    return <Empty title="No daily spending" detail="Expense days will appear here." />;
  const peak = actual.reduce((a, b) => (a.expense > b.expense ? a : b));
  return (
    <>
      <div className="daybook-chart-readout">
        <span>Highest · {shortDay(peak.day)}</span>
        <strong>{formatPaise(peak.expense)}</strong>
      </div>
      <div className="daybook-daily-chart" aria-label="Daily spending bars">
        {Array.from({ length: daysInMonth(month) }, (_, i) => {
          const day = month + "-" + String(i + 1).padStart(2, "0"),
            g = actual.find((g) => g.day === day),
            value = g?.expense || 0n;
          return (
            <button
              key={day}
              aria-label={`${shortDay(day)} ${formatPaise(value)}`}
              onClick={() => onSelect(day)}
            >
              <motion.i
                initial={reduce ? false : { scaleY: 0 }}
                animate={{ scaleY: Math.max(value > 0n ? 0.04 : 0, fraction(value, peak.expense)) }}
                transition={{ duration: reduce ? 0 : 0.55, ease: [0.22, 1, 0.36, 1] }}
              />
            </button>
          );
        })}
      </div>
      <div className="daybook-chart-axis">
        <span>1</span>
        <span>15</span>
        <span>{daysInMonth(month)}</span>
      </div>
      <small className="daybook-muted">Select a bar to open its day.</small>
    </>
  );
}
function Trend({ rows, month }: { rows: LedgerRow[]; month: string }) {
  const reduce = useReducedMotion();
  const data = monthlySeries(rows, month);
  if (!data.length)
    return (
      <Empty title="No recorded months" detail="Record income or spending to start your trend." />
    );
  const peak = data.reduce(
    (a, b) => [a, b.expense, b.income].reduce((x, y) => (x > y ? x : y)),
    1n,
  );
  return (
    <>
      {data.length === 1 && (
        <p className="daybook-muted">Only one recorded month. A trend needs more history.</p>
      )}
      <div className="daybook-trend">
        {data.map((m) => (
          <div key={m.month}>
            <div className="daybook-trend-pair">
              <motion.i
                initial={reduce ? false : { scaleY: 0 }}
                animate={{ scaleY: fraction(m.expense, peak) }}
                transition={{ duration: reduce ? 0 : 0.5 }}
              />
              <motion.i
                initial={reduce ? false : { scaleY: 0 }}
                animate={{ scaleY: fraction(m.income, peak) }}
                transition={{ duration: reduce ? 0 : 0.5 }}
              />
            </div>
            <small>{smallMonth(m.month)}</small>
          </div>
        ))}
      </div>
      <div className="daybook-chart-legend">
        <span>
          <i /> Spent
        </span>
        <span>
          <i /> Income
        </span>
      </div>
      {data.map((m) => (
        <div className="daybook-trend-detail" key={m.month}>
          <span>{monthLabel(m.month)}</span>
          <b className="expense">{formatPaise(m.expense)}</b>
          <b className="income">{formatPaise(m.income)}</b>
        </div>
      ))}
    </>
  );
}
