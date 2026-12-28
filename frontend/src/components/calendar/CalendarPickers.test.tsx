// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReminderSheet, DateTimeSheet } from "./CalendarPickers";
describe("themed Calendar child sheet", () => {
  let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
  const future = new Date(Date.now() + 20 * 86400000);
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
  const click = async (el: HTMLElement) => act(async () => el.click());
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  it("renders custom amount, selectable units, preview and Done without native select or time/date input", async () => {
    const done = vi.fn();
    await act(async () =>
      root.render(
        <ReminderSheet
          choice={{ mode: "offset", minutes: 120 }}
          anchor={future}
          allDay={false}
          recurring={false}
          onClose={() => {}}
          onDone={done}
        />,
      ),
    );
    expect(host.querySelector("select,input[type=date],input[type=time]")).toBeNull();
    expect(host.querySelector('[aria-label="Reminder amount"]')).not.toBeNull();
    expect(host.textContent).toContain("You’ll be reminded");
    await click(button("weeks"));
    await click(button("Done"));
    expect(done).toHaveBeenCalledWith({ mode: "offset", minutes: 20160 });
  });
  it("opens exact date and time within same sheet and backdrop closes only the child", async () => {
    const done = vi.fn(),
      close = vi.fn();
    await act(async () =>
      root.render(
        <ReminderSheet
          choice={{ mode: "offset", minutes: 15 }}
          anchor={future}
          allDay={false}
          recurring={false}
          onClose={close}
          onDone={done}
        />,
      ),
    );
    await click(button("Pick exact date and time"));
    expect(host.querySelectorAll("[role=dialog]")).toHaveLength(1);
    expect(host.querySelector(".cal-picker-days")).not.toBeNull();
    await act(async () =>
      host
        .querySelector(".cal-picker-overlay")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
  });
  it("disables past reminders and exact mode on a recurring item", async () => {
    await act(async () =>
      root.render(
        <ReminderSheet
          choice={{ mode: "offset", minutes: 1440 }}
          anchor={new Date(Date.now() + 60000)}
          allDay={false}
          recurring
          onClose={() => {}}
          onDone={() => {}}
        />,
      ),
    );
    expect(button("Done").disabled).toBe(true);
    expect(button("Pick exact date and time").disabled).toBe(true);
    expect(host.querySelector("[role=alert]")?.textContent).toContain("already passed");
  });
  it("uses themed clock for optional end time and Clear returns empty", async () => {
    const done = vi.fn();
    await act(async () =>
      root.render(<DateTimeSheet type="time" value="" optional onClose={() => {}} onDone={done} />),
    );
    expect(host.querySelector("input,select")).toBeNull();
    await click(button("Clear"));
    expect(done).toHaveBeenCalledWith("");
  });
});
