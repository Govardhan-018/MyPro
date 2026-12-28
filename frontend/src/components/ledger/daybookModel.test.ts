import { describe, it, expect } from "vitest";
import {
  ledgerCategory,
  ledgerTitle,
  monthly,
  suggestedCategory,
  transferHint,
  type LedgerRow,
} from "@mypro/shared";
import {
  activityRows,
  calendarDays,
  categoryTotals,
  cumulativeSeries,
  daysInMonth,
  exportLedgerCsv,
  groupDays,
  ledgerTotals,
  monthlySeries,
  peopleGroups,
} from "./daybookModel";
const row = (
  id: string,
  kind: LedgerRow["kind"] = "expense",
  amount_paise = 100,
  more: Partial<LedgerRow> = {},
): LedgerRow => ({
  id,
  user_id: "user",
  kind,
  amount_paise,
  occurred_at: "2026-12-31T18:29:59.999Z",
  person: "Unspecified merchant",
  category: "Coffee",
  note: "",
  source: "manual",
  status: "confirmed",
  due_on: null,
  iou_id: null,
  reference_id: null,
  created_at: "",
  updated_at: "",
  ...more,
});
describe("Daybook financial invariants", () => {
  it("handles 0 and 1 entries; calendar real dates and leap years", () => {
    expect(ledgerTotals([])).toEqual({ expense: 0n, income: 0n, net: 0n, transfers: 0n });
    expect(categoryTotals([])).toEqual([]);
    expect(monthlySeries([], "2026-12")).toEqual([]);
    expect(calendarDays("2024-02").filter(Boolean)).toHaveLength(29);
    expect(daysInMonth("2026-02")).toBe(28);
    expect(monthlySeries([row("a")], "2026-12")).toHaveLength(1);
  });
  it("groups original item labels, remembers explicit corrections, never reclassifies transfer automatically", () => {
    const coffee = row("a"),
      tea = row("b", "expense", 200, { category: "Tea" }),
      wallet = row("w", "expense", 500, { category: "E-wallet top-up" });
    expect(ledgerTitle(coffee)).toBe("Coffee");
    expect(ledgerCategory(coffee)).toBe("Food & drinks");
    expect(categoryTotals([coffee, tea])).toEqual([{ label: "Food & drinks", amount: 300n }]);
    expect(
      suggestedCategory("coffee", [row("c", "expense", 100, { classification: "Work" })]),
    ).toBe("Work");
    expect(transferHint(wallet.category)).toBe(true);
    expect(ledgerTotals([wallet]).expense).toBe(500n);
  });
  it("excludes transfers, IOUs, repayments and unconfirmed values across home, days and reports", () => {
    const rows = [
      row("a", "expense", 250),
      row("b", "income", 1000),
      row("c", "transfer", 900),
      row("d", "receivable", 300),
      row("e", "repayment_in", 100),
      row("f", "expense", 700, { status: "needs_review" }),
    ];
    const totals = ledgerTotals(rows);
    expect(totals).toEqual({ expense: 250n, income: 1000n, net: 750n, transfers: 900n });
    expect(monthly(rows, "2026-12").net).toBe(totals.net);
    expect(groupDays(rows)[0].expense).toBe(totals.expense);
    expect(categoryTotals(rows)[0].amount).toBe(totals.expense);
    expect(activityRows(rows, "money", "", "").map((r) => r.id)).toEqual(["a", "b", "f"]);
    expect(activityRows(rows, "transfer", "", "").map((r) => r.id)).toEqual(["c"]);
  });
  it("sums 1,000 maximum-size entries exactly across IST month boundary", () => {
    const rows = Array.from({ length: 1000 }, (_, i) =>
      row(String(i), "expense", 1_000_000_000_000, {
        occurred_at: i % 2 ? "2026-12-31T18:30:00Z" : "2026-12-31T18:29:59.999Z",
      }),
    );
    expect(ledgerTotals(rows).expense).toBe(1_000_000_000_000_000n);
    expect(groupDays(rows).map((g) => g.expense)).toEqual([
      500_000_000_000_000n,
      500_000_000_000_000n,
    ]);
    expect(monthly(rows, "2027-01").expense).toBe(500_000_000_000_000n);
    expect(cumulativeSeries(rows, "2026-12", 31).at(-1)).toBe(500_000_000_000_000n);
  });
  it("groups people without netting opposite directions or including repayments needing review", () => {
    const rows = [
      row("a", "receivable", 1000, { person: "Rahul" }),
      row("b", "payable", 500, { person: " rahul " }),
      row("c", "repayment_in", 300, { iou_id: "a" }),
      row("d", "repayment_in", 200, { iou_id: "a", status: "needs_review" }),
    ];
    expect(peopleGroups(rows)).toMatchObject([{ name: "Rahul", receive: 700n, pay: 500n }]);
  });
  it("archives exact paise and escapes spreadsheet formula injection", () => {
    expect(exportLedgerCsv([row("a", "expense", 101, { note: "=1+1" })])).toContain('"\'=1+1"');
    expect(exportLedgerCsv([row("a", "expense", 101)])).toContain('"101"');
  });
});
