// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleRow } from "@mypro/shared";
import { SchedulesView } from "./SchedulesView";
import { countdown, groupSchedules } from "./scheduleDisplay";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  runs: vi.fn(),
}));
vi.mock("../../lib/env", () => ({ isApiConfigured: true }));
vi.mock("../../lib/api", () => ({
  ApiError: Error,
  api: { schedules: mocks },
  gmailScopesGrantSend: () => true,
}));
vi.mock("../../lib/useGmail", () => ({
  useGmail: () => ({ loading: false, accounts: [{ scopes: [] }] }),
}));
vi.mock("../../lib/shell", () => ({ inShell: false, requestShellRearm: vi.fn() }));
vi.mock("../../lib/useShellNotifications", () => ({
  useShellNotifications: () => ({ status: null }),
}));

const NOW = Date.parse("2026-12-24T12:00:00Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const row = (id: string, over: Partial<ScheduleRow> = {}): ScheduleRow => ({
  id,
  name: id,
  action_type: "notify",
  action_payload: { body: "Call the dentist" },
  channel: "push",
  recurrence: "once",
  run_at: at(90),
  time_of_day: null,
  day_of_month: null,
  cron_expr: null,
  timezone: "UTC",
  enabled: true,
  requires_confirmation: false,
  next_run_at: at(90),
  last_run_at: null,
  ...over,
});
const done = row("done", {
  action_type: "email",
  action_payload: {
    prompt: "This is a completed message with the full email instructions.",
    to: "test@example.com",
  },
  enabled: false,
  next_run_at: null,
  run_at: at(-30),
  last_run_at: at(-30),
  last_run: { ran_at: at(-30), status: "success", detail: null },
});
const upcoming = row("upcoming");
const paused = row("paused", {
  recurrence: "daily",
  enabled: false,
  next_run_at: null,
  time_of_day: "09:00",
});
const ai = row("ai", {
  action_type: "chat_message",
  action_payload: { prompt: "Read a book" },
  next_run_at: at(300),
  run_at: at(300),
});
const fixtures = [done, ai, paused, upcoming];

describe("Schedule presentation", () => {
  it("sorts upcoming and counts only successful completed one-offs", () => {
    const failed = row("failed", {
      enabled: false,
      next_run_at: null,
      last_run: { ran_at: at(-1), status: "failed", detail: "failed" },
    });
    const recurring = row("recurring", {
      recurrence: "daily",
      next_run_at: at(15),
      last_run: done.last_run,
    });
    const overdue = row("overdue", { next_run_at: at(-1) });
    const groups = groupSchedules([...fixtures, failed, recurring, overdue]);
    expect(groups.upcoming.map((r) => r.id)).toEqual(["overdue", "recurring", "upcoming", "ai"]);
    expect(groups.done.map((r) => r.id)).toEqual(["done"]);
    expect(groups.other.map((r) => r.id)).toEqual(["paused", "failed"]);
    expect(groups.next).toBe(at(-1));
  });

  it("formats countdown boundaries and invalid times without false completion", () => {
    expect(countdown(at(-1), NOW)).toBe("Due now");
    expect(countdown(at(0.5), NOW)).toBe("In <1 min");
    expect(countdown(at(5), NOW)).toBe("In 5m");
    expect(countdown(at(90), NOW)).toBe("In 1h 30m");
    expect(countdown(at(1500), NOW)).toBe("In 1d 1h");
    expect(countdown("invalid", NOW)).toBe("Time pending");
    expect(countdown(null, NOW)).toBe("Time pending");
  });
});

let root: Root;
let container: HTMLDivElement;
const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
  container.querySelector<T>(selector)!;
const button = (label: string, parent: ParentNode = container) =>
  [...parent.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const click = async (element: HTMLElement) => act(async () => element.click());
function pendingList() {
  let resolve!: (rows: ScheduleRow[]) => void;
  let reject!: (error: Error) => void;
  mocks.list.mockReturnValueOnce(
    new Promise<ScheduleRow[]>((yes, no) => {
      resolve = yes;
      reject = no;
    }),
  );
  return { resolve, reject };
}
async function mount() {
  await act(async () => root.render(<SchedulesView />));
}

describe("Schedules page interactions (real hook, mocked server)", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.resetAllMocks();
    mocks.list.mockResolvedValue(fixtures);
    mocks.runs.mockResolvedValue([
      { id: "r1", ran_at: at(-30), status: "success", result: "Delivered", detail: null },
    ]);
    mocks.remove.mockResolvedValue(undefined);
    mocks.update.mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("loads skeletons, then cards with accurate stats, icons and live countdown", async () => {
    const load = pendingList();
    await mount();
    expect(container.querySelectorAll(".sched-skeleton-card")).toHaveLength(2);
    expect(find(".sched-summary").getAttribute("aria-busy")).toBe("true");
    await act(async () => load.resolve(fixtures));
    expect(container.querySelectorAll(".sched-skeleton-card")).toHaveLength(0);
    expect([...container.querySelectorAll(".sched-stat strong")].map((e) => e.textContent)).toEqual(
      ["2", "1"],
    );
    expect(container.querySelectorAll(".sched-row")).toHaveLength(4);
    expect(find(".type-notify .sched-countdown").textContent).toContain("In 1h 30m");
    expect(find(".type-chat_message .sched-countdown").textContent).toContain("In 5h");
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(find(".type-notify .sched-countdown").textContent).toContain("In 1h 29m");
  });

  it("expands Done, reads existing history, reschedules, and keeps deletion confirm", async () => {
    await mount();
    const card = find(".type-email");
    const details = find("#sched-details-done");
    expect(details.hasAttribute("inert")).toBe(true);
    await click(card.querySelector("button")!);
    expect(details.hasAttribute("inert")).toBe(false);
    expect(details.textContent).toContain(done.action_payload.prompt);
    await click(button("History", card));
    expect(mocks.runs).toHaveBeenCalledWith("done");
    expect(card.textContent).toContain("Delivered");
    await click(button("Reschedule", card));
    expect(find(".sched-form textarea").textContent).toContain(done.action_payload.prompt);
    await click(button("Cancel", find(".sched-form")));
    await click(card.querySelector('[aria-label="Delete done"]')!);
    expect(mocks.remove).not.toHaveBeenCalled();
    await click(button("Keep", card));
    await click(card.querySelector('[aria-label="Delete done"]')!);
    await click(button("Delete", card));
    expect(mocks.remove).toHaveBeenCalledWith("done");
    await click(card.querySelector("button")!);
    expect(details.hasAttribute("inert")).toBe(true);
  });

  it("keeps visible cards on refresh and restores refresh after success or failure", async () => {
    await mount();
    const reload = pendingList();
    await click(find(".sched-refresh"));
    expect(find<HTMLButtonElement>(".sched-refresh").disabled).toBe(true);
    expect(find(".sched-refresh").classList.contains("is-refreshing")).toBe(true);
    expect(container.querySelectorAll(".sched-row")).toHaveLength(4);
    await act(async () => reload.reject(new Error("Offline")));
    expect(find<HTMLButtonElement>(".sched-refresh").disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull(); // shared header owns network status; cards remain visible
    expect(container.querySelectorAll(".sched-row")).toHaveLength(4);
    const success = pendingList();
    await click(find(".sched-refresh"));
    await act(async () => success.resolve([]));
    expect(find<HTMLButtonElement>(".sched-refresh").disabled).toBe(false);
    expect(find(".sched-empty").textContent).toContain("Nothing scheduled yet");
    await click(button("New schedule"));
    expect(find(".sched-form")).toBeTruthy();
  });

  it("preserves card DOM identity on refresh and quick expansion reversal", async () => {
    await mount();
    const card = find('[data-sched-motion-id="done"]');
    const toggle = card.querySelector("button")!;
    await click(toggle);
    await click(toggle);
    expect(find("#sched-details-done").hasAttribute("inert")).toBe(true);
    const reload = pendingList();
    await click(find(".sched-refresh"));
    await act(async () => reload.resolve(fixtures.map((item) => ({ ...item }))));
    expect(find('[data-sched-motion-id="done"]')).toBe(card);
  });

  it("uses capped entrance delays and FLIP for a real reorder, not a refresh", async () => {
    const oldAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
    const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }));
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const index = [...container.querySelectorAll("[data-sched-motion-id]")].indexOf(this);
        return new DOMRect(0, Math.max(0, index) * 100, 300, 100);
      });
    try {
      mocks.list.mockResolvedValueOnce([...fixtures, row("more"), row("extra")]);
      await mount();
      expect(animate).toHaveBeenCalledTimes(5);
      expect(
        animate.mock.calls.map(
          (call) => (call as unknown as [Keyframe[], KeyframeAnimationOptions])[1].delay,
        ),
      ).toEqual([0, 35, 70, 105, 140]);
      animate.mockClear();
      const reload = pendingList();
      await click(find(".sched-refresh"));
      await act(async () => reload.resolve([...fixtures, row("more"), row("extra")]));
      expect(animate).not.toHaveBeenCalled();
      const reorder = pendingList();
      await click(find(".sched-refresh"));
      await act(async () =>
        reorder.resolve([
          done,
          { ...ai, next_run_at: at(10) },
          paused,
          upcoming,
          row("more"),
          row("extra"),
        ]),
      );
      expect(animate).toHaveBeenCalled();
      for (const call of animate.mock.calls) {
        const [frames] = call as unknown as [Keyframe[], KeyframeAnimationOptions];
        expect(frames[0].transform).toContain("translateY(");
        expect(frames[0].opacity).toBeUndefined();
      }
    } finally {
      rect.mockRestore();
      if (oldAnimate) Object.defineProperty(HTMLElement.prototype, "animate", oldAnimate);
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

  it("does not start FLIP or entrance animations with reduced motion", async () => {
    const oldAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
    const animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      await mount();
      const card = find('[data-sched-motion-id="done"]');
      await click(card.querySelector("button")!);
      expect(animate).not.toHaveBeenCalled();
      expect(find("#sched-details-done").hasAttribute("inert")).toBe(false);
    } finally {
      if (oldAnimate) Object.defineProperty(HTMLElement.prototype, "animate", oldAnimate);
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

  it("retains the resume operation for paused recurring schedules", async () => {
    await mount();
    const details = find("#sched-details-paused");
    await click(find('[aria-controls="sched-details-paused"]'));
    await click(button("Resume", details));
    expect(mocks.update).toHaveBeenCalledWith(
      "paused",
      expect.objectContaining({ enabled: true, recurrence: "daily" }),
    );
  });
  it('double tap and an ambiguous offline response retain a stable request id', async () => {
    await mount();
    await click(button('New'));
    const textarea=find<HTMLTextAreaElement>('.sched-form textarea');
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(textarea,'Call the dentist');
      textarea.dispatchEvent(new Event('input',{bubbles:true}));
    });
    let fail!:(e:Error)=>void;
    mocks.create.mockReturnValueOnce(new Promise((_ok,no)=>{fail=no}));
    const submit=button('Schedule');
    await act(async()=>{submit.click();submit.click();});
    expect(mocks.create).toHaveBeenCalledTimes(1);
    const request=mocks.create.mock.calls[0][0].request_id;
    expect(request).toBeTruthy();
    await act(async()=>fail(new Error('Response lost — reconnect')));
    expect(find('.sched-form [role=alert]').textContent).toContain('Response lost');
    mocks.create.mockResolvedValueOnce(undefined);
    await click(button('Schedule'));
    expect(mocks.create.mock.calls[1][0].request_id).toBe(request);
  });

  it('shows a form error when device notifications are denied', async()=>{
    vi.stubGlobal('Notification',{permission:'denied'});
    await mount();await click(button('New'));await click(button('Schedule'));
    expect(find('.sched-form [role=alert]').textContent).toContain('Enable and register push');
    expect(mocks.create).not.toHaveBeenCalled();
  });

});
