import { describe, expect, it } from "vitest";
import {
  categories,
  formatPaise,
  ledgerMonth,
  monthShift,
  monthly,
  outstanding,
  parsePaise,
  paiseDecimal,
  type LedgerRow,
} from "./ledger";
const row = (
  id: string,
  kind: LedgerRow["kind"],
  amount_paise: number,
  extra: Partial<LedgerRow> = {},
): LedgerRow => ({
  id,
  user_id: "a",
  kind,
  amount_paise,
  occurred_at: "2026-12-01T00:00:00+05:30",
  person: "Friend",
  category: "",
  note: "",
  due_on: null,
  iou_id: null,
  source: "manual",
  reference_id: null,
  status: "confirmed",
  created_at: "",
  updated_at: "",
  ...extra,
});
describe("ledger integer arithmetic", () => {
  it("parses exactly to paise without floating point math", () => {
    expect(parsePaise("0.10") + parsePaise("0.20")).toBe(30);
    expect(parsePaise("9999999999.99")).toBe(999999999999);
    expect(paiseDecimal(1n)).toBe("0.01");
    expect(formatPaise(-123456789n)).toBe("−₹12,34,567.89");
    for (const v of [
      "0",
      "-1",
      "0.001",
      "1e3",
      "NaN",
      "10000000000.01",
      "1.2.3",
    ])
      expect(() => parsePaise(v)).toThrow();
  });
  it("computes partial and complete repayments, reopening after edit/delete", () => {
    const iou = row("x", "receivable", 10000);
    const p = row("p", "repayment_in", 3000, { iou_id: iou.id });
    const q = row("q", "repayment_in", 7000, { iou_id: iou.id });
    expect(outstanding(iou, [iou, p])).toBe(7000n);
    expect(outstanding(iou, [iou, p, q])).toBe(0n);
    expect(outstanding(iou, [iou, p, { ...q, amount_paise: 6000 }])).toBe(
      1000n,
    );
    expect(outstanding(iou, [iou, q])).toBe(3000n);
  });
  it("does not include principal, repayments or unconfirmed entries in monthly net/categories", () => {
    const rows = [
      row("i", "income", 11000, { category: "Salary" }),
      row("e", "expense", 3000, { category: "Food" }),
      row("l", "receivable", 3500),
      row("b", "payable", 5000),
      row("r", "repayment_in", 2500),
      row("p", "repayment_out", 4000),
      row("review", "expense", 9999, { status: "needs_review" }),
    ];
    expect(monthly(rows, "2026-12")).toEqual({
      income: 11000n,
      expense: 3000n,
      net: 8000n,
    });
    expect(categories(rows, "2026-12", "expense")).toEqual([
      { label: "Food & drinks", amount: 3000n },
    ]);
  });
  it("uses IST month boundaries and year rollover", () => {
    const before = "2026-12-31T18:29:59.999Z",
      after = "2026-12-31T18:30:00.000Z";
    expect(ledgerMonth(before)).toBe("2026-12");
    expect(ledgerMonth(after)).toBe("2027-01");
    expect(monthShift("2026-12", 1)).toBe("2027-01");
    expect(monthShift("2027-01", -1)).toBe("2026-12");
    const rows = [
      row("a", "income", 1, { occurred_at: before }),
      row("b", "income", 2, { occurred_at: after }),
    ];
    expect(monthly(rows, "2026-12").net).toBe(1n);
    expect(monthly(rows, "2027-01").net).toBe(2n);
  });
  it("ignores payments needing review when computing outstanding", () => {
    const iou = row("x", "payable", 100),
      p = row("p", "repayment_out", 100, {
        iou_id: "x",
        status: "needs_review",
      });
    expect(outstanding(iou, [iou, p])).toBe(100n);
  });
  it("sums beyond JS safe-integer range exactly", () => {
    const entries = Array.from({ length: 10000 }, (_, i) =>
      row(String(i), "income", 999999999999),
    );
    expect(monthly(entries, "2026-12").net).toBe(9999999999990000n);
  });
});
