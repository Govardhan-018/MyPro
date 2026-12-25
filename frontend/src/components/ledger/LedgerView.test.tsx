// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LedgerView } from "./LedgerView";
import { sheetPointer, setSheetTestWidth } from "../../lib/sheetSwipeTest";
import { modalBlocked } from "../../lib/useTabSwipe";

vi.mock("../../lib/api", () => ({ api: { ledger: { list: async () => [] } } }));
describe.each(["monochrome", "color"])("Ledger quick-entry sheet swipes (%s)", (theme) => {
  let host: HTMLDivElement, root: Root;
  const q = (s: string) => document.querySelector<HTMLElement>(s)!;
  const click = (el: HTMLElement) => act(async () => el.click());
  const active = () => q(".pocket-mode [aria-selected=true]").textContent;
  const amount = () => q(".pocket-entry-panel[data-active=true] output").textContent;
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
    HTMLElement.prototype.scrollIntoView = vi.fn();
    host = document.createElement("div"); host.className = theme === "color" ? "app-shell color-mode" : "app-shell"; document.body.append(host); root = createRoot(host);
    await act(async () => root.render(<LedgerView />));
    await click(q('[aria-label="Add entry"]'));
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it("animates both panels from a shared drag offset, commits at 30%, keeps amount and respects boundaries", async () => {
    const viewport = q(".pocket-tab-group .sheet-tab-viewport"); setSheetTestWidth(viewport);
    const group = q(".pocket-tab-group");
    await click(q('.pocket-keypad [aria-label="1"]'));
    await click(q('.pocket-keypad [aria-label="2"]'));
    await act(async () => { sheetPointer(viewport, "pointerdown", 300, 100); sheetPointer(viewport, "pointermove", 150, 102); });
    expect(group.style.getPropertyValue("--sheet-drag")).toContain("-38");
    await act(async () => sheetPointer(q(".pocket-entry-panel[data-active=true] output"), "lostpointercapture", 150, 102));
    expect(group.style.getPropertyValue("--sheet-drag")).toContain("-38");
    expect(active()).toBe("Spent");
    expect(modalBlocked()).toBe(true);
    await act(async () => sheetPointer(viewport, "pointerup", 150, 102));
    expect(active()).toContain("get"); expect(amount()).toBe("12");
    await act(async () => { sheetPointer(viewport, "pointerdown", 300, 100); sheetPointer(viewport, "pointermove", 140, 100); sheetPointer(viewport, "pointerup", 140, 100); });
    expect(active()).toContain("give"); expect(amount()).toBe("12");
    await act(async () => { sheetPointer(viewport, "pointerdown", 300, 100); sheetPointer(viewport, "pointermove", 140, 100); sheetPointer(viewport, "pointerup", 140, 100); });
    expect(active()).toContain("give");
    await click(q("#quick-tab-expense")); expect(amount()).toBe("12");
    q("#quick-choice-expense").focus();
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 490 });
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(amount()).toBe("12");
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(amount()).toBe("12");
  });
  it("yields to vertical movement, the edge, keyboard inputs and keypad", async () => {
    const viewport = q(".pocket-tab-group .sheet-tab-viewport"); setSheetTestWidth(viewport);
    const attempt = async (target: HTMLElement, x: number, dx: number, dy: number) => act(async () => { sheetPointer(target, "pointerdown", x, 100); sheetPointer(target, "pointermove", x+dx, 100+dy); sheetPointer(target, "pointerup", x+dx, 100+dy); });
    await attempt(viewport, 300, -10, 150);
    await attempt(viewport, 385, -150, 0);
    await attempt(q('#quick-choice-expense'), 300, -150, 0);
    await attempt(q('.pocket-keypad'), 300, -150, 0);
    expect(active()).toBe("Spent");
  });
});
