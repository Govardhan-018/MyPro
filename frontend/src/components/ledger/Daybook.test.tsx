// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daybook } from "./Daybook";
import type { LedgerRow } from "@mypro/shared";
const r = (
  id: string,
  kind: LedgerRow["kind"],
  amount_paise: number,
  category: string,
): LedgerRow => ({
  id,
  user_id: "u",
  kind,
  amount_paise,
  category,
  person: "Unspecified merchant",
  occurred_at: "2026-12-28T08:00:00Z",
  status: "confirmed",
  source: "manual",
  note: "",
  due_on: null,
  iou_id: null,
  reference_id: null,
  created_at: "",
  updated_at: "",
});
const rows = [
  r("1", "expense", 12345, "Coffee"),
  r("2", "transfer", 200000, "Wallet top-up"),
  r("3", "income", 100000, "Salary"),
];
let host: HTMLDivElement, root: Root;
const onOpen = vi.fn(),
  onAdd = vi.fn(),
  onIou = vi.fn();
const render = async (hidden = false) =>
  act(async () =>
    root.render(
      <Daybook
        rows={rows}
        hidden={hidden}
        initialTab="Daybook"
        today="2026-12-28"
        onOpen={onOpen}
        onAdd={onAdd}
        onIou={onIou}
      />,
    ),
  );
const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === name)!;
const click = async (el: HTMLElement) => act(async () => el.click());
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe("Daybook interaction", () => {
  it("opens day, filters activity by category and exposes transfer without counting it", async () => {
    await render();
    expect(host.textContent).toContain("₹123.45");
    expect(host.textContent).toContain("Wallet top-up");
    await click(button("Categories"));
    await click(button("Food & drinks₹123.45"));
    expect(host.textContent).toContain("Coffee");
    expect(host.textContent).not.toContain("Wallet top-up");
    await click(host.querySelector(".daybook-entry")!);
    expect(onOpen).toHaveBeenCalledWith(rows[0]);
    await click(button("Activity"));
    await click(button("Transfer"));
    expect(onAdd).toHaveBeenCalledWith("transfer");
  });
  it("hides values, charts, heat intensity and CSV export on all tabs", async () => {
    await render(true);
    expect(host.textContent).not.toContain("123.45");
    expect(host.querySelector('[style*="--heat: 0"]')).toBeTruthy();
    expect(host.querySelector('[aria-label*="spent"]')).toBeNull();
    await click(button("Reports"));
    expect(host.textContent).toContain("chart proportions hidden");
    expect(host.querySelector("svg.daybook-chart")).toBeNull();
    await click(button("Activity"));
    expect(button("CSV").disabled).toBe(true);
    expect(host.textContent).not.toContain("123.45");
    await click(button("Categories"));
    expect(host.textContent).not.toContain("123.45");
  });
  it("renders sparse and empty-month states without zero-filled trend", async () => {
    await render();
    await click(button("Reports"));
    await click(button("Trend"));
    expect(host.textContent).toContain("Only one recorded month");
    await click(host.querySelector('[aria-label="Next month"]')!);
    await click(host.querySelector(".daybook-report-switch button:first-child")!);
    expect(host.textContent).toContain("No spending recorded");
  });
});
