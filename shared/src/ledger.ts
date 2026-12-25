export type LedgerKind =
  | "income"
  | "expense"
  | "receivable"
  | "payable"
  | "repayment_in"
  | "repayment_out";
export type LedgerStatus = "confirmed" | "needs_review";
export interface LedgerInput {
  kind: LedgerKind;
  amount_paise: number;
  occurred_at: string;
  person: string;
  category: string;
  note: string;
  due_on: string | null;
  iou_id: string | null;
  source: string;
  reference_id: string | null;
  status: LedgerStatus;
}
export interface LedgerRow extends LedgerInput {
  id: string;
  user_id: string;
  created_at: string;
  updated_at: string;
}
export const LEDGER_KINDS: Record<LedgerKind, string> = {
  income: "Money in",
  expense: "Money out",
  receivable: "To receive",
  payable: "To pay",
  repayment_in: "Repayment received",
  repayment_out: "Repayment paid",
};
export const isIou = (r: Pick<LedgerInput, "kind">) =>
  r.kind === "receivable" || r.kind === "payable";
export const isRepayment = (r: Pick<LedgerInput, "kind">) =>
  r.kind === "repayment_in" || r.kind === "repayment_out";
export const confirmed = (r: Pick<LedgerInput, "status">) =>
  r.status === "confirmed";
export const parsePaise = (s: string): number => {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s.trim());
  if (!m)
    throw new Error("Enter a positive amount with up to two decimal places.");
  const n = BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  if (n <= 0n || n > 1_000_000_000_000n)
    throw new Error("Amount must be between ₹0.01 and ₹10,000,000,000.");
  return Number(n);
};
export function paiseDecimal(n: bigint | number): string {
  const v = BigInt(n),
    a = v < 0n ? -v : v;
  return (
    (v < 0n ? "-" : "") +
    (a / 100n).toString() +
    "." +
    (a % 100n).toString().padStart(2, "0")
  );
}
export function formatPaise(n: bigint | number): string {
  const v = BigInt(n),
    a = v < 0n ? -v : v;
  return (
    (v < 0n ? "−" : "") +
    "₹" +
    (a / 100n).toLocaleString("en-IN") +
    "." +
    (a % 100n).toString().padStart(2, "0")
  );
}
export function istLocal(instant: string | Date): string {
  const ms = new Date(instant).getTime();
  return new Date(ms + 330 * 60_000).toISOString().slice(0, 16);
}
export const ledgerMonth = (instant: string | Date) =>
  istLocal(instant).slice(0, 7);
export const ledgerDay = (instant: string | Date) =>
  istLocal(instant).slice(0, 10);
export function monthShift(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}
export function outstanding(r: LedgerRow, rows: LedgerRow[]): bigint {
  if (!isIou(r) || !confirmed(r)) return 0n;
  return (
    BigInt(r.amount_paise) -
    rows
      .filter((p) => p.iou_id === r.id && confirmed(p))
      .reduce((n, p) => n + BigInt(p.amount_paise), 0n)
  );
}
export function monthly(rows: LedgerRow[], month: string) {
  let income = 0n,
    expense = 0n;
  for (const r of rows)
    if (confirmed(r) && ledgerMonth(r.occurred_at) === month) {
      if (r.kind === "income") income += BigInt(r.amount_paise);
      if (r.kind === "expense") expense += BigInt(r.amount_paise);
    }
  return { income, expense, net: income - expense };
}
export function categories(
  rows: LedgerRow[],
  month: string,
  kind: "income" | "expense",
) {
  const totals = new Map<string, bigint>();
  for (const r of rows)
    if (
      confirmed(r) &&
      r.kind === kind &&
      ledgerMonth(r.occurred_at) === month
    ) {
      const key = r.category || "Uncategorized";
      totals.set(key, (totals.get(key) ?? 0n) + BigInt(r.amount_paise));
    }
  return [...totals]
    .map(([label, amount]) => ({ label, amount }))
    .sort((a, b) =>
      a.amount === b.amount
        ? a.label.localeCompare(b.label)
        : a.amount > b.amount
          ? -1
          : 1,
    );
}
