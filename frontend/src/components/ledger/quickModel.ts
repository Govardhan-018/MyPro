import {
  confirmed,
  suggestedCategory,
  ledgerDay,
  ledgerMonth,
  monthShift,
  parsePaise,
  paiseDecimal,
  type LedgerInput,
  type LedgerRow,
} from "@mypro/shared";
export type QuickKind = "expense" | "receivable" | "payable";
export const QUICK_LABELS: Record<QuickKind, string> = {
  expense: "Spent",
  receivable: "I’ll get",
  payable: "I’ll give",
};
export const isQuickKind = (x: unknown): x is QuickKind =>
  x === "expense" || x === "receivable" || x === "payable";
export function appendKey(value: string, key: string): string {
  if (key === "backspace") return value.slice(0, -1);
  if (key === ".") return value.includes(".") ? value : (value || "0") + ".";
  if (!/^\d$/.test(key)) return value;
  if (value.includes(".") && value.split(".")[1].length >= 2) return value;
  if (value.replace(".", "").length >= 13) return value;
  return value === "0" ? key : value + key;
}
export function duePreset(kind: "tomorrow" | "week" | "month", now: Date): string {
  const day = ledgerDay(now);
  if (kind === "month") {
    const next = monthShift(ledgerMonth(now), 1);
    return new Date(Date.parse(next + "-01T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  }
  return new Date(Date.parse(day + "T00:00:00Z") + (kind === "week" ? 7 : 1) * 86400000)
    .toISOString()
    .slice(0, 10);
}
export function relativeDue(due: string | null, today: string): string {
  if (!due) return "No due date";
  const days = Math.round(
    (Date.parse(due + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000,
  );
  if (days < 0) return "Overdue" + (days === -1 ? " · 1 day" : ` · ${-days} days`);
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due in ${days} days`;
}
export function recentOptions(rows: LedgerRow[], kind: QuickKind): string[] {
  const out: string[] = [];
  const add = (v: string) => {
    const s = v.trim();
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  };
  for (const r of [...rows].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))) {
    if (!confirmed(r)) continue;
    if (kind === "expense" && r.kind === "expense") add(r.category);
    if (kind !== "expense" && (r.kind === "receivable" || r.kind === "payable")) add(r.person);
  }
  if (kind === "expense") ["Food", "Travel", "Groceries", "Shopping"].forEach(add);
  return out.slice(0, 4);
}
export function quickPayload(
  kind: QuickKind,
  amount: string,
  choice: string,
  due: string | null,
  occurred_at: string,
  rows: LedgerRow[] = [],
  transfer = false,
): LedgerInput {
  const value = choice.trim();
  if (kind !== "expense" && !value) throw new Error("Choose or type a person.");
  return {
    kind: kind === "expense" && transfer ? "transfer" : kind,
    amount_paise: parsePaise(amount.endsWith(".") ? amount.slice(0, -1) : amount),
    occurred_at,
    person: kind === "expense" ? "Unspecified merchant" : value,
    category: kind === "expense" ? value : "",
    classification: kind === "expense" && !transfer ? suggestedCategory(value, rows) : null,
    note: "",
    due_on: kind === "expense" ? null : due,
    iou_id: null,
    source: "manual",
    reference_id: null,
    status: "confirmed",
  };
}
export function repaymentPayload(iou: LedgerRow, amount: bigint, occurred_at: string): LedgerInput {
  if (amount <= 0n) throw new Error("Nothing remains to settle.");
  if (iou.status !== "confirmed" || (iou.kind !== "receivable" && iou.kind !== "payable"))
    throw new Error("Choose a confirmed IOU.");
  return {
    kind: iou.kind === "receivable" ? "repayment_in" : "repayment_out",
    amount_paise: parsePaise(paiseDecimal(amount)),
    occurred_at,
    person: iou.person,
    category: "",
    note: "",
    due_on: null,
    iou_id: iou.id,
    source: "manual",
    reference_id: null,
    status: "confirmed",
  };
}
