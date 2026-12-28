import {
  confirmed,
  ledgerTotals,
  ledgerDay,
  ledgerCategory,
  ledgerTitle,
  monthShift,
  isIou,
  isRepayment,
  type LedgerRow,
} from "@mypro/shared";

export const daysInMonth = (month: string) =>
  new Date(Date.parse(monthShift(month, 1) + "-01T00:00:00Z") - 86400000).getUTCDate();
export const calendarDays = (month: string) => {
  const offset = (new Date(month + "-01T00:00:00Z").getUTCDay() + 6) % 7;
  return [
    ...Array.from({ length: offset }, () => null),
    ...Array.from(
      { length: daysInMonth(month) },
      (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`,
    ),
  ];
};
export { ledgerTotals };
export function groupDays(rows: LedgerRow[]) {
  const groups = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    const day = ledgerDay(r.occurred_at);
    const list = groups.get(day) || [];
    list.push(r);
    groups.set(day, list);
  }
  return [...groups]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, entries]) => ({ day, entries, ...ledgerTotals(entries) }));
}
export function categoryTotals(rows: LedgerRow[]) {
  const totals = new Map<string, bigint>();
  for (const r of rows)
    if (r.kind === "expense" && confirmed(r)) {
      const c = ledgerCategory(r);
      totals.set(c, (totals.get(c) || 0n) + BigInt(r.amount_paise));
    }
  return [...totals]
    .map(([label, amount]) => ({ label, amount }))
    .sort((a, b) =>
      a.amount === b.amount ? a.label.localeCompare(b.label) : a.amount > b.amount ? -1 : 1,
    );
}
export type DaybookFilter = "money" | "expense" | "income" | "transfer" | "review" | "all";
export function activityRows(
  rows: LedgerRow[],
  filter: DaybookFilter,
  query: string,
  category: string,
) {
  const q = query.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (filter === "all" ||
        (filter === "money" && (r.kind === "expense" || r.kind === "income")) ||
        (filter === "review" && !confirmed(r)) ||
        r.kind === filter) &&
      (!category || ledgerCategory(r) === category) &&
      [ledgerTitle(r), r.category, ledgerCategory(r), r.note, r.reference_id]
        .join(" ")
        .toLowerCase()
        .includes(q),
  );
}
export function peopleGroups(rows: LedgerRow[]) {
  const paid = new Map<string, bigint>();
  for (const r of rows)
    if (isRepayment(r) && confirmed(r) && r.iou_id)
      paid.set(r.iou_id, (paid.get(r.iou_id) || 0n) + BigInt(r.amount_paise));
  const groups = new Map<
    string,
    { name: string; receive: bigint; pay: bigint; entries: { row: LedgerRow; remaining: bigint }[] }
  >();
  for (const r of rows)
    if (isIou(r)) {
      const key = r.person.trim().toLowerCase();
      const g = groups.get(key) || { name: r.person, receive: 0n, pay: 0n, entries: [] };
      const remaining = confirmed(r) ? BigInt(r.amount_paise) - (paid.get(r.id) || 0n) : 0n;
      if (r.kind === "receivable") g.receive += remaining;
      else g.pay += remaining;
      g.entries.push({ row: r, remaining });
      groups.set(key, g);
    }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export function monthlySeries(rows: LedgerRow[], month: string) {
  const grouped = new Map<string, LedgerRow[]>();
  for (const r of rows)
    if (confirmed(r) && (r.kind === "expense" || r.kind === "income")) {
      const m = ledgerDay(r.occurred_at).slice(0, 7);
      if (m > month) continue;
      const a = grouped.get(m) || [];
      a.push(r);
      grouped.set(m, a);
    }
  const recorded = [...grouped.keys()].sort().slice(-6);
  return recorded.map((m) => ({ month: m, ...ledgerTotals(grouped.get(m)!) }));
}
export function cumulativeSeries(rows: LedgerRow[], month: string, limit: number) {
  const totals = new Map(groupDays(rows).map((x) => [x.day, x.expense]));
  let cumulative = 0n;
  return Array.from({ length: Math.min(limit, daysInMonth(month)) }, (_, i) => {
    cumulative += totals.get(`${month}-${String(i + 1).padStart(2, "0")}`) || 0n;
    return cumulative;
  });
}
export const fraction = (value: bigint, total: bigint) =>
  total > 0n ? Number((value * 10000n) / total) / 10000 : 0;
export function exportLedgerCsv(rows: LedgerRow[]) {
  // Formula injection prevention also protects user notes when opened in spreadsheets.
  const cell = (v: unknown) =>
    '"' +
    String(v ?? "")
      .replace(/^[\s]*[=+\-@\t\r]/, (m) => "'" + m)
      .replace(/"/g, '""') +
    '"';
  return [
    "Date,Type,Item,Category,Amount paise,Status,Note",
    ...rows.map((r) =>
      [
        ledgerDay(r.occurred_at),
        r.kind,
        ledgerTitle(r),
        ledgerCategory(r),
        r.amount_paise,
        r.status,
        r.note,
      ]
        .map(cell)
        .join(","),
    ),
  ].join("\r\n");
}
