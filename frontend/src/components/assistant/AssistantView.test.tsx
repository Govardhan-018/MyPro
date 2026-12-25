// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessageRow, SendResult } from "@mypro/shared";
import { AssistantView } from "./AssistantView";
import {
  chatDay,
  chatDayLabel,
  HISTORY_TIMEOUT_MS,
  REPLY_TIMEOUT_MS,
  scheduledInstruction,
} from "./chatDisplay";

const mocks = vi.hoisted(() => ({
  messages: vi.fn(),
  persona: vi.fn(),
  send: vi.fn(),
  clear: vi.fn(),
  status: vi.fn(),
  pending: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
  forgetAgentBase: vi.fn(),
}));
vi.mock("../../lib/env", () => ({ isApiConfigured: true }));
vi.mock("../../lib/api", () => ({
  AgentOfflineError: class extends Error {},
  forgetAgentBase: mocks.forgetAgentBase,
  api: {
    assistant: {
      messages: mocks.messages,
      persona: mocks.persona,
      send: mocks.send,
      clear: mocks.clear,
    },
    nodes: { status: mocks.status },
    skills: { pending: mocks.pending, approve: mocks.approve, reject: mocks.reject },
  },
}));

const now = new Date("2026-12-24T16:00:00Z");
const history = (
  id: string,
  role: AssistantMessageRow["role"],
  content: string,
  at = now.toISOString(),
): AssistantMessageRow => ({ id, role, content, created_at: at });
const reply = (id = "reply"): SendResult => ({
  message: history(id, "assistant", "**Ready**"),
  receipts: [],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("chat presentation helpers", () => {
  it("uses local dates rather than UTC and recognizes only the existing scheduled marker", () => {
    expect(chatDay("2026-12-24T02:00:00Z")).toBe("2026-12-23");
    expect(chatDayLabel(now.toISOString(), now)).toBe("Today");
    expect(chatDayLabel("2026-12-23T16:00:00Z", now)).toBe("Yesterday");
    expect(chatDayLabel("not a date", now)).toBe("");
    expect(scheduledInstruction("⏰ Scheduled task: Read a book")).toBe("Read a book");
    expect(scheduledInstruction("Scheduled task: Read a book")).toBeNull();
  });
});

let root: Root;
let container: HTMLDivElement;
const Intro = () => <div>Welcome animation</div>;
const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
  container.querySelector<T>(selector)!;
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const composer = () => find<HTMLTextAreaElement>("textarea[aria-label='Message']");
const sendButton = () => find<HTMLButtonElement>(".send-button");
const click = (el: HTMLElement) => act(async () => el.click());
const type = (value: string) =>
  act(async () => {
    const el = composer();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const enter = () =>
  act(async () => {
    composer().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
const mount = () =>
  act(async () =>
    root.render(<AssistantView userEmail="test@example.com" IntroAnimation={Intro} />),
  );

describe("Assistant chat UI (mock server, real component)", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.resetAllMocks();
    localStorage.clear();
    mocks.messages.mockResolvedValue([]);
    mocks.persona.mockResolvedValue({ name: "MyPro" });
    mocks.status.mockResolvedValue({ agent: { online: true } });
    mocks.pending.mockResolvedValue([]);
    mocks.send.mockResolvedValue(reply());
    mocks.clear.mockResolvedValue({ ok: true, mode: "wipe" });
    vi.stubGlobal("confirm", vi.fn(() => true));
    HTMLElement.prototype.scrollTo = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows the history thread and blocks Send/Enter through history and context loading, while allowing typing", async () => {
    const hist = deferred<AssistantMessageRow[]>();
    const persona = deferred<{ name: string }>();
    mocks.messages.mockReturnValueOnce(hist.promise);
    mocks.persona.mockReturnValueOnce(persona.promise);
    await mount();
    expect(find(".chat-history-loading")).toBeTruthy();
    await type("Draft while loading");
    expect(composer().value).toBe("Draft while loading");
    expect(composer().disabled).toBe(false);
    expect(sendButton().disabled).toBe(true);
    await enter();
    expect(mocks.send).not.toHaveBeenCalled();
    await act(async () => hist.resolve([]));
    expect(find(".chat-history-loading")).toBeNull();
    expect(sendButton().disabled).toBe(true);
    await enter();
    expect(mocks.send).not.toHaveBeenCalled();
    await act(async () => persona.resolve({ name: "MyPro" }));
    expect(sendButton().disabled).toBe(false);
    expect(find(".assistant-identity-name").textContent).toBe("MyPro");
    expect(find(".assistant-top select")).toBeNull();
    expect(find(".composer select")).toBeNull();
    expect(find(".effort-chip").textContent).toContain("Normal");
  });

  it("gates repeated Send/Enter with a pending bubble and keeps a new draft", async () => {
    const response = deferred<SendResult>();
    mocks.send.mockReturnValueOnce(response.promise);
    await mount();
    await click(find(".effort-chip"));
    await click(button("Deep"));
    expect(find(".effort-chip").textContent).toContain("Deep");
    expect(JSON.parse(localStorage.getItem("mypro.pref.assistantEffort")!)).toBe("deep");
    await type("Original");
    await enter();
    expect(mocks.send).toHaveBeenCalledWith("Original", "deep");
    expect(find(".thinking-bubble")?.textContent).toContain("MyPro is thinking");
    const pendingBubble = find(".thinking-bubble");
    expect(sendButton().disabled).toBe(true);
    await type("Next draft");
    await enter();
    await click(sendButton());
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await act(async () => response.resolve(reply()));
    expect(find(".thinking-bubble")).toBeNull();
    expect(find(".message.ai .message-bubble")).toBe(pendingBubble);
    expect(find(".message.ai .md strong")?.textContent).toBe("Ready");
    expect(composer().value).toBe("Next draft");
    expect(sendButton().disabled).toBe(false);
    expect(container.querySelectorAll(".message-fresh")).toHaveLength(2);
  });

  it.each(["monochrome", "color"])("keeps the effort chip and draft at 390px through keyboard-sized resize (%s)", async (theme) => {
    container.className = theme === "color" ? "app-shell color-mode" : "app-shell";
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    await mount();
    await type("Draft while choosing effort");
    composer().focus();
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 490 });
    await act(async () => window.dispatchEvent(new Event("resize")));
    await click(find(".effort-chip"));
    await click(button("Deep"));
    expect(find(".effort-chip").textContent).toContain("Deep");
    expect(composer().value).toBe("Draft while choosing effort");
    expect(find(".effort-popover").textContent).toContain("More planning and verification.");
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(composer().value).toBe("Draft while choosing effort");
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount();
    expect(find(".effort-chip").textContent).toContain("Deep");
  });

  it("releases the send lock on error and retries the original text/mode, not the new draft", async () => {
    const response = deferred<SendResult>();
    mocks.send.mockReturnValueOnce(response.promise);
    await mount();
    await type("First attempt");
    await click(sendButton());
    await type("Another draft");
    await act(async () => response.reject(new Error("Disconnected")));
    expect(find(".chat-feedback")?.textContent).toContain("Disconnected");
    expect(sendButton().disabled).toBe(false);
    expect(button("Retry")).toBeTruthy();
    await click(find(".effort-chip"));
    await click(button("Light"));
    await click(button("Retry"));
    expect(mocks.send).toHaveBeenLastCalledWith("First attempt", undefined);
    expect(container.querySelectorAll(".message.user")).toHaveLength(1);
    expect(composer().value).toBe("Another draft");
    expect(button("Retry")).toBeUndefined();
  });

  it("expires history/context loading, allows new input and provides retries for both", async () => {
    mocks.messages.mockReturnValueOnce(new Promise(() => {}));
    mocks.persona.mockReturnValueOnce(new Promise(() => {}));
    await mount();
    await type("Open after timeout");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HISTORY_TIMEOUT_MS);
    });
    expect(sendButton().disabled).toBe(false);
    expect(button("Retry history")).toBeTruthy();
    expect(button("Retry context")).toBeTruthy();
    await click(button("Retry history"));
    await click(button("Retry context"));
    expect(container.querySelectorAll(".chat-feedback")).toHaveLength(0);
    expect(composer().value).toBe("Open after timeout");
  });

  it("unblocks a timed-out reply without automatically resending and reloads a late completion", async () => {
    const response = deferred<SendResult>();
    mocks.send.mockReturnValueOnce(response.promise);
    await mount();
    await type("Slow request");
    await click(sendButton());
    await type("New draft");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS);
    });
    expect(find(".thinking-bubble")).toBeNull();
    expect(sendButton().disabled).toBe(false);
    expect(button("Retry")).toBeTruthy();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    mocks.messages.mockResolvedValueOnce([
      history("saved-user", "user", "Slow request"),
      reply().message,
    ]);
    await act(async () => response.resolve(reply()));
    expect(mocks.messages).toHaveBeenCalledTimes(2);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(button("Retry")).toBeUndefined();
    expect(container.querySelectorAll(".message.user")).toHaveLength(1);
    expect(container.querySelectorAll(".message.ai")).toHaveLength(1);
    expect(composer().value).toBe("New draft");
  });

  it("defers notification history reload until send finishes and preserves user draft", async () => {
    const response = deferred<SendResult>();
    mocks.send.mockReturnValueOnce(response.promise);
    await mount();
    await type("Question");
    await click(sendButton());
    await type("Draft");
    await act(async () => window.dispatchEvent(new Event("mypro:assistant-updated")));
    expect(mocks.messages).toHaveBeenCalledTimes(1);
    mocks.messages.mockResolvedValueOnce([
      history("stored-question", "user", "Question"),
      reply().message,
      history("scheduled", "user", "⏰ Scheduled task: Read"),
    ]);
    await act(async () => response.resolve(reply()));
    expect(mocks.messages).toHaveBeenCalledTimes(2);
    expect(find(".scheduled-message-label")?.textContent).toContain("Scheduled task");
    expect(container.querySelectorAll(".message.ai")).toHaveLength(1);
    expect(composer().value).toBe("Draft");
  });

  it("renders historical dates and scheduled tasks without entrance animations; copies full original content", async () => {
    const scheduled = "⏰ Scheduled task: Review a book";
    mocks.messages.mockResolvedValueOnce([
      history("old", "user", "Yesterday", "2026-12-23T16:00:00Z"),
      history("schedule", "user", scheduled),
      history("a", "assistant", "Hello **there**"),
      history("tool", "tool", "hidden tool"),
    ]);
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    await mount();
    expect([...container.querySelectorAll(".chat-date span")].map((e) => e.textContent)).toEqual([
      "Yesterday",
      "Today",
    ]);
    expect(container.querySelectorAll(".message-fresh")).toHaveLength(0);
    expect(find(".scheduled-message .message-user-text")?.textContent).toBe("Review a book");
    await click(find(".scheduled-message .chat-copy"));
    expect(clipboard.writeText).toHaveBeenCalledWith(scheduled);
    expect(find(".scheduled-message .chat-copy").textContent).toContain("Copied");
    expect(container.textContent).not.toContain("hidden tool");
  });

  it("caps the growing composer at five computed text lines", async () => {
    await mount();
    const el = composer();
    el.style.lineHeight = "24px";
    el.style.paddingTop = "8px";
    el.style.paddingBottom = "8px";
    Object.defineProperty(el, "scrollHeight", { value: 400, configurable: true });
    await type("One\nTwo\nThree\nFour\nFive\nSix");
    expect(el.style.height).toBe("136px");
    Object.defineProperty(el, "scrollHeight", { value: 40, configurable: true });
    await type("One");
    expect(el.style.height).toBe("40px");
  });

  it("keeps optimistic and reply DOM identities when history refreshes", async () => {
    await mount();
    await type("Question");
    await enter();
    const user = find(".message.user");
    const assistant = find(".message.ai");
    await act(async () => vi.advanceTimersByTime(400));
    mocks.messages.mockResolvedValueOnce([
      history("persisted-user", "user", "Question"),
      reply().message,
    ]);
    await act(async () => window.dispatchEvent(new Event("mypro:assistant-updated")));
    expect(find(".message.user")).toBe(user);
    expect(find(".message.ai")).toBe(assistant);
    expect(container.querySelectorAll(".message-fresh")).toHaveLength(0);
    await type("Draft");
    expect(find(".message.user")).toBe(user);
  });

  it("does not pull a reader down when sending or receiving while reading history", async () => {
    mocks.messages.mockResolvedValueOnce([history("old", "assistant", "Old reply")]);
    const response = deferred<SendResult>();
    mocks.send.mockReturnValueOnce(response.promise);
    await mount();
    const conversation = find(".conversation");
    Object.defineProperty(conversation, "scrollHeight", { value: 800 });
    Object.defineProperty(conversation, "clientHeight", { value: 200 });
    conversation.scrollTop = 100;
    await act(async () => conversation.dispatchEvent(new Event("scroll")));
    await type("Question");
    await enter();
    await act(async () => response.resolve(reply()));
    await act(async () => vi.advanceTimersByTime(400));
    expect(conversation.scrollTop).toBe(100);
    expect(find(".chat-jump")).toBeTruthy();
  });

  it("shows Latest when the reader scrolls away from the bottom and supports a new conversation", async () => {
    mocks.messages.mockResolvedValueOnce([history("a", "assistant", "Hello")]);
    await mount();
    const conversation = find(".conversation");
    Object.defineProperty(conversation, "scrollHeight", { value: 800 });
    Object.defineProperty(conversation, "clientHeight", { value: 200 });
    conversation.scrollTop = 100;
    await act(async () => conversation.dispatchEvent(new Event("scroll")));
    expect(find(".chat-jump")).toBeTruthy();
    await click(find(".chat-jump"));
    expect(find(".chat-jump")).toBeNull();
    await click(find(".chat-new"));
    expect(mocks.clear).toHaveBeenCalledWith("wipe");
    expect(find(".assistant-intro")).toBeTruthy();
  });
  it("does not clear chat if confirmation is cancelled", async () => {
    mocks.messages.mockResolvedValueOnce([history("a", "assistant", "Keep this reply")]);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await mount();
    await click(find(".chat-new"));
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Keep this reply");
  });

  it("keeps chat and reports failure when the database clear rejects", async () => {
    mocks.messages.mockResolvedValueOnce([history("a", "assistant", "Keep this reply")]);
    mocks.clear.mockRejectedValueOnce(new Error("Database unavailable"));
    await mount();
    await click(find(".chat-new"));
    expect(container.textContent).toContain("Keep this reply");
    expect(find("[role=alert]").textContent).toContain("Could not confirm");
  });

  it("does not accept an unverified success response", async () => {
    mocks.messages.mockResolvedValueOnce([history("a", "assistant", "Keep this reply")]);
    mocks.clear.mockResolvedValueOnce({ ok: false, mode: "wipe" });
    await mount();
    await click(find(".chat-new"));
    expect(container.textContent).toContain("Keep this reply");
    expect(find("[role=alert]").textContent).toContain("Could not confirm");
  });

  it("keeps history visible while waiting for a verified clear", async () => {
    mocks.messages.mockResolvedValueOnce([history("a", "assistant", "Keep this reply")]);
    const clear = deferred<{ ok: boolean; mode: string }>();
    mocks.clear.mockReturnValueOnce(clear.promise);
    await mount();
    await click(find(".chat-new"));
    expect(container.textContent).toContain("Keep this reply");
    expect(find<HTMLButtonElement>(".chat-new").disabled).toBe(true);
    await act(async () => clear.resolve({ ok: true, mode: "wipe" }));
    expect(find(".assistant-intro")).toBeTruthy();
  });

});
