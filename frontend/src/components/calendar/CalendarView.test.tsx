// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarView } from "./CalendarView";
const state = vi.hoisted(() => ({
  create: vi.fn(async () => {}),
  update: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  items: [] as any[],
}));
vi.mock("../../lib/useAgenda", () => ({
  useAgenda: () => ({
    items: state.items,
    loading: false,
    error: null,
    calendar: {
      createEvent: state.create,
      updateEvent: state.update,
      deleteEvent: state.remove,
      reload: () => {},
    },
    schedules: { loading: false },
    scheduleFor: () => undefined,
  }),
  dayOrder: (items: any[]) => items,
}));
vi.mock("./MonthDeck", () => ({ MonthDeck: () => null }));
describe("Calendar event and reminder forms", () => {
  let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
  const text = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
  const click = async (el: HTMLElement) => act(async () => el.click());
  const field = (prefix: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button[aria-label]")].find((el) =>
      el.getAttribute("aria-label")?.startsWith(prefix),
    )!;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }));
    state.items = [];
    state.create.mockClear();
    state.update.mockClear();
    state.remove.mockClear();
    history.replaceState({}, "", "#calendar");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  it("opens themed pickers, Back closes only child, event title and draft survive", async () => {
    await act(async () => root.render(<CalendarView />));
    await click(text("New"));
    await click(text("Event"));
    expect(host.querySelector("select,input[type=date],input[type=time]")).toBeNull();
    const title = host.querySelector<HTMLInputElement>('input[placeholder="Event title"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        title,
        "Keep this draft",
      );
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(field("REMIND ME:"));
    expect(host.querySelector('[role=dialog][aria-label="Remind me"]')).not.toBeNull();
    await act(async () => {
      history.back();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(host.querySelector('[role=dialog][aria-label="Quick add"]')).not.toBeNull();
    expect(title.value).toBe("Keep this draft");
    expect(host.querySelector(".cal-sheet")?.hasAttribute("inert")).toBe(false);
  });
  it("calendar reminder add form has the same custom picker", async () => {
    await act(async () => root.render(<CalendarView />));
    await click(text("New"));
    await click(field("REMIND ME:"));
    await click(text("Custom"));
    expect(host.querySelector('[aria-label="Reminder amount"]')).not.toBeNull();
    await click(text("5 minutes before"));
    await click(text("Done"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(field("REMIND ME:").textContent).toContain("5 minutes before");
    expect(host.querySelector('[aria-label="Quick add"]')).not.toBeNull();
  });
});
