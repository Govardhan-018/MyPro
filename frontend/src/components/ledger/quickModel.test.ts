import { describe, it, expect } from "vitest";
import {
  appendKey,
  duePreset,
  relativeDue,
  quickPayload,
  repaymentPayload,
  recentOptions,
} from "./quickModel";
import { habitSwipeAxis, SWIPE_THRESHOLD } from "../habits/useHabitSwipe";
import { monthly, outstanding, type LedgerRow } from "@mypro/shared";
const time = "2026-12-31T18:29:59Z";
const row = (
  body: ReturnType<typeof quickPayload>,
  id = "00000000-0000-4000-8000-000000000001",
): LedgerRow => ({ ...body, id, user_id: "u", created_at: time, updated_at: time });
describe("Pocket entry and swipe", () => {
  it("keypad caps decimals and preserves exact paise", () => {
    const amount = ["0", ".", "1", "9", "9"].reduce(appendKey, "");
    expect(amount).toBe("0.19");
    expect(quickPayload("expense", amount, "Food", null, time).amount_paise).toBe(19);
    expect(appendKey(amount, "backspace")).toBe("0.1");
    expect(() => quickPayload("expense", "0", "", null, time)).toThrow();
  });
  it("supports an undated IOU, never counts lending or repayments as spending", () => {
    const r = row(quickPayload("receivable", "1200.01", "A", null, time));
    const p = row(repaymentPayload(r, 20001n, time), "p");
    expect(r.due_on).toBeNull();
    expect(outstanding(r, [r, p])).toBe(100000n);
    expect(monthly([r, p], "2026-12").expense).toBe(0n);
    expect(() => quickPayload("payable", "10", "", null, time)).toThrow();
  });
  it("uses IST December/January boundaries for due chips and reports", () => {
    const now = new Date("2026-12-31T18:30:00Z");
    expect(duePreset("tomorrow", now)).toBe("2027-01-02");
    expect(duePreset("week", now)).toBe("2027-01-08");
    expect(duePreset("month", now)).toBe("2027-01-31");
    expect(relativeDue("2026-12-31", "2027-01-01")).toContain("Overdue");
    const a = row(quickPayload("expense", "0.01", "Food", null, time));
    const b = row(quickPayload("expense", "0.02", "Food", null, now.toISOString()), "b");
    expect(monthly([a, b], "2026-12").expense).toBe(1n);
    expect(monthly([a, b], "2027-01").expense).toBe(2n);
  });
  it("chips stay unique and both IOU directions reuse recent people", () => {
    const a = row(quickPayload("payable", "1", "A", null, time));
    const b = row(quickPayload("receivable", "2", "a", null, time), "b");
    expect(recentOptions([a, b], "receivable")).toEqual(["A"]);
  });
  it("only clearly horizontal movement locks swipe, with deliberate release distance", () => {
    expect(habitSwipeAxis(4, 4)).toBe(null);
    expect(habitSwipeAxis(25, 30)).toBe("y");
    expect(habitSwipeAxis(25, 4)).toBe("x");
    expect(SWIPE_THRESHOLD).toBe(85);
  });
});
