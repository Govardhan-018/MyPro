import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  AlarmClock,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  Plus,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import {
  AgentOfflineError,
  api,
  forgetAgentBase,
  type AgentTurnSummary,
  type DisplayBlock,
  type EffortMode,
  type PendingActionRow,
  type ReceiptRow,
  type AssistantMessageRow,
} from "../../lib/api";
import { isApiConfigured } from "../../lib/env";
import { Loading, SkeletonBlock, SkeletonLine, prefersReducedMotion } from "../ui";
import { characterInitial } from "./CharacterPanel";
import { Markdown } from "./Markdown";
import { ApprovalCard, type ApprovalOutcome } from "./ApprovalCard";
import { AgentPlanCard } from "./AgentPlanCard";
import { ResultBlocks } from "./ResultBlocks";
import {
  chatDay,
  chatDayLabel,
  ChatTimeoutError,
  HISTORY_TIMEOUT_MS,
  REPLY_TIMEOUT_MS,
  scheduledInstruction,
  withChatDeadline,
} from "./chatDisplay";

type ChatMessage = {
  id: string;
  from: "user" | "ai";
  text: string;
  time: string;
  createdAt: string;
  receipts?: ReceiptRow[];
  /** What the agent planned and what verification made of it (Phase 19). */
  agent?: AgentTurnSummary;
  /** Cards built from the turn's tool results, rendered under the reply. */
  blocks?: DisplayBlock[] | null;
  /** Arrived in this session (animate it); history renders at once. */
  fresh?: boolean;
  /** Sent unprompted by the assistant, and which signal sent it. */
  proactive?: string | null;
};

/** "AK" from "ak@…" or a display name — the user's own initials, not a constant. */
function userInitials(email: string | null | undefined): string {
  const local = (email ?? "")
    .split("@")[0]
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim();
  if (!local) return "You";
  const parts = local.split(" ");
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : local.slice(0, 2)).toUpperCase();
}

/**
 * One message. Memoised: typing in the composer re-renders the view, and a
 * long conversation must not re-render (or re-parse) every message per key.
 */
const ChatMessageRow = memo(function ChatMessageRow({
  message: m,
  avatar,
}: {
  message: ChatMessage;
  avatar: string;
}) {
  const scheduled = m.from === "user" ? scheduledInstruction(m.text) : null;
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copyStatus === "idle") return;
    const timer = window.setTimeout(() => setCopyStatus("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(m.text);
      setCopyStatus("copied");
    } catch {
      // Older Android WebViews may not expose the Clipboard API.
      const field = document.createElement("textarea");
      field.value = m.text;
      field.style.cssText = "position:fixed;left:-10000px;top:0";
      const focused = document.activeElement as HTMLElement | null;
      document.body.append(field);
      try {
        field.select();
        setCopyStatus(document.execCommand("copy") ? "copied" : "failed");
      } catch {
        setCopyStatus("failed");
      } finally {
        field.remove();
        focused?.focus({ preventScroll: true });
      }
    }
  };
  return (
    <div
      className={`message ${m.from}${scheduled !== null ? " scheduled-message" : ""}${m.fresh ? " message-fresh" : ""}`}
    >
      <div className="message-avatar" aria-hidden="true">
        {avatar}
      </div>
      <div className="message-bubble">
        {m.proactive != null && (
          <span className="message-proactive">{proactiveLabel(m.proactive)}</span>
        )}
        {scheduled !== null ? (
          <>
            <span className="scheduled-message-label">
              <AlarmClock size={14} /> Scheduled task
            </span>
            <p className="message-user-text">{scheduled}</p>
          </>
        ) : m.from === "ai" ? (
          <Markdown text={m.text} />
        ) : (
          <p className="message-user-text">{m.text}</p>
        )}
        <ResultBlocks blocks={m.blocks} />
        <AgentPlanCard agent={m.agent} />
        {m.receipts && m.receipts.length > 0 && (
          <div className="receipt-cards">
            {m.receipts.map((r) => (
              <ReceiptCard key={r.id} receipt={r} />
            ))}
          </div>
        )}
        <div className="message-meta">
          <time dateTime={m.createdAt}>{m.time}</time>
          <button
            type="button"
            className="chat-copy"
            aria-label={copyStatus === "copied" ? "Copied" : "Copy message"}
            onClick={() => void copy()}
          >
            {copyStatus === "copied" ? <Check size={13} /> : <Copy size={13} />}
            {copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Copy failed" : "Copy"}
          </button>
        </div>
      </div>
    </div>
  );
});

/** The kicker on an unprompted message: why it arrived without being asked. */
function proactiveLabel(signal: string): string {
  switch (signal) {
    case "discovery":
      return "Thought you'd want this";
    case "morning":
      return "Morning brief";
    case "interest":
      return "Update on something you follow";
    case "weekly":
      return "Sunday letter";
    default:
      return "Unprompted";
  }
}

function receiptTone(status: ReceiptRow["status"]): "ok" | "bad" | "wait" {
  if (status === "success") return "ok";
  if (status === "failed" || status === "denied") return "bad";
  return "wait";
}

/** A thing the companion did, rendered inline under its reply. */
function ReceiptCard({ receipt }: { receipt: ReceiptRow }) {
  const tone = receiptTone(receipt.status);
  return (
    <div className={`receipt-card receipt-${tone}`}>
      <span className="receipt-icon">
        {tone === "ok" ? (
          <Check size={13} />
        ) : tone === "bad" ? (
          <X size={13} />
        ) : (
          <Clock3 size={13} />
        )}
      </span>
      <div className="receipt-body">
        <span className="receipt-summary">{receipt.summary || receipt.skill}</span>
        {receipt.error && <span className="receipt-error">{receipt.error}</span>}
      </div>
      <span className="receipt-skill">{receipt.skill}</span>
    </div>
  );
}

function fmtTime(iso?: string | null): string {
  if (!iso) return "Just now";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "Just now"
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

type FailedTurn = { id: string; text: string; mode: EffortMode | null; uncertain: boolean };

function historyMessage(row: AssistantMessageRow): ChatMessage {
  return {
    id: row.id,
    from: row.role === "assistant" ? "ai" : "user",
    text: row.content ?? "",
    time: fmtTime(row.created_at),
    createdAt: row.created_at,
    blocks: row.blocks,
    proactive: row.is_proactive ? (row.proactive_signal ?? "") : null,
  };
}

function ChatSkeleton() {
  return (
    <div className="chat-skeleton" role="status" aria-label="Loading conversation history">
      <div className="chat-date">
        <SkeletonLine width={80} height={12} />
      </div>
      {[0, 1].map((index) => (
        <Fragment key={index}>
          <div className="message user">
            <div className="message-bubble chat-placeholder-user">
              <SkeletonLine width="86%" height={14} />
              <SkeletonLine width="52%" height={14} />
              <SkeletonLine width={38} height={10} />
            </div>
          </div>
          <div className="message ai">
            <SkeletonBlock width={28} height={28} radius={9} />
            <div className="message-bubble chat-placeholder-ai">
              <SkeletonLine width="95%" height={14} />
              <SkeletonLine width="89%" height={14} />
              <SkeletonLine width="64%" height={14} />
              <SkeletonLine width={42} height={10} />
            </div>
          </div>
        </Fragment>
      ))}
    </div>
  );
}

export function AssistantView({
  userEmail,
  IntroAnimation,
}: {
  userEmail?: string | null;
  IntroAnimation: ComponentType<{ thinking: boolean }>;
}) {
  const configured = isApiConfigured;
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(configured);
  const [contextLoading, setContextLoading] = useState(configured);
  const [clearing, setClearing] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [failedTurn, setFailedTurn] = useState<FailedTurn | null>(null);
  const [turnMode, setTurnMode] = useState<EffortMode | null>(null);
  const [characterName, setCharacterName] = useState("MyPro");
  const [agentOnline, setAgentOnline] = useState<boolean | null>(null);
  const [pending, setPending] = useState<PendingActionRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Synchronous locks also cover multiple taps / Enter events in one render.
  const sending = useRef(false);
  const reading = useRef(configured);
  const loadingContext = useRef(configured);
  const wiping = useRef(false);
  const queuedRefresh = useRef(false);
  const refreshHistory = useRef<() => void>(() => {});
  const refreshContext = useRef<() => void>(() => {});
  const attempts = useRef(0);
  const lifecycle = useRef(0);
  const conversationVersion = useRef(0);
  const localId = useRef(0);
  const conversationRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const scrollToBottom = useCallback((smooth = true) => {
    const el = conversationRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto",
    });
    atBottom.current = true;
    setShowJump(false);
  }, []);
  const onConversationScroll = useCallback(() => {
    const el = conversationRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottom.current = near;
    setShowJump(!near);
  }, []);
  const lastMessage = messages[messages.length - 1];
  useLayoutEffect(() => {
    if (!lastMessage && !isThinking) return;
    if (atBottom.current) scrollToBottom(Boolean(lastMessage?.fresh));
    else setShowJump(true);
  }, [lastMessage, isThinking, scrollToBottom]);
  useEffect(() => {
    const el = conversationRef.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [messages.length > 0]);

  const composerRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const resize = () => {
      const el = composerRef.current;
      if (!el || !el.isConnected) return;
      const style = getComputedStyle(el);
      const line = parseFloat(style.lineHeight) || 23.2;
      const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, line * 5 + padding)}px`;
    };
    resize();
    window.addEventListener("resize", resize);
    // The app keeps the chat mounted but hidden on other tabs; recalculate
    // after it becomes visible or the input width changes.
    const field = composerRef.current?.parentElement;
    let width = field?.clientWidth ?? 0;
    const observer =
      field && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (field.clientWidth !== width) {
              width = field.clientWidth;
              if (width > 0) resize();
            }
          })
        : null;
    if (field && observer) observer.observe(field);
    return () => {
      window.removeEventListener("resize", resize);
      observer?.disconnect();
    };
  }, [message]);

  const flushRefresh = () => {
    if (queuedRefresh.current) {
      queuedRefresh.current = false;
      refreshHistory.current();
    }
  };

  // The existing history endpoint supplies the visible context. Persona
  // discovery is also bounded; the actual model context is loaded on the agent
  // during send, for which the same sending lock stays held.
  useEffect(() => {
    const life = ++lifecycle.current;
    const active = () => lifecycle.current === life;
    if (!configured)
      return () => {
        ++lifecycle.current;
      };
    reading.current = false;
    loadingContext.current = false;
    let loadedOnce = false;

    const loadHistory = async () => {
      if (!active()) return;
      if (sending.current || wiping.current || reading.current) {
        queuedRefresh.current = true;
        return;
      }
      reading.current = true;
      setHistoryLoading(true);
      setHistoryError(null);
      try {
        const history = await withChatDeadline(
          api.assistant.messages(50),
          HISTORY_TIMEOUT_MS,
          "History took too long to load.",
        );
        if (!active()) return;
        const freshHistory = loadedOnce;
        loadedOnce = true;
        setAgentOnline(true);
        setMessages((current) => {
          const prior = new Map(current.map((m) => [m.id, m]));
          return history
            .filter((m) => m.role === "user" || m.role === "assistant")
            .map((row) => {
              const next = historyMessage(row);
              const existing = prior.get(row.id);
              // Retain the live-only receipt/plan cards for already-rendered replies.
              const wasLocalUser =
                row.role === "user" &&
                current.some(
                  (m) =>
                    m.id.startsWith("u-") &&
                    m.text === next.text &&
                    Math.abs(Date.parse(m.createdAt) - Date.parse(next.createdAt)) <
                      HISTORY_TIMEOUT_MS + REPLY_TIMEOUT_MS,
                );
              return existing
                ? { ...existing, ...next, blocks: next.blocks ?? existing.blocks }
                : { ...next, fresh: freshHistory && !wasLocalUser };
            });
        });
      } catch (caught) {
        if (active())
          setHistoryError(
            caught instanceof Error ? caught.message : "Could not load your conversation.",
          );
      } finally {
        if (active()) {
          reading.current = false;
          setHistoryLoading(false);
          if (queuedRefresh.current) {
            queuedRefresh.current = false;
            void loadHistory();
          }
        }
      }
    };
    refreshHistory.current = () => void loadHistory();
    void loadHistory();
    const onServerMessage = () => void loadHistory();
    window.addEventListener("mypro:assistant-updated", onServerMessage);

    const loadContext = async () => {
      if (!active() || loadingContext.current) return;
      loadingContext.current = true;
      setContextLoading(true);
      setContextError(null);
      try {
        const loaded = await withChatDeadline(
          api.assistant.persona(),
          HISTORY_TIMEOUT_MS,
          "Context took too long to load.",
        );
        const name = (loaded as { name?: string } | null)?.name?.trim();
        if (active() && name) setCharacterName(name);
      } catch (caught) {
        if (active())
          setContextError(
            caught instanceof Error ? caught.message : "Could not load assistant context.",
          );
      } finally {
        if (active()) {
          loadingContext.current = false;
          setContextLoading(false);
        }
      }
    };
    refreshContext.current = () => void loadContext();
    void loadContext();

    const poll = async () => {
      try {
        const status = await api.nodes.status();
        if (active()) setAgentOnline(Boolean(status.agent?.online));
      } catch {
        if (active()) setAgentOnline(null);
      }
      try {
        const queue = await api.skills.pending();
        if (active()) setPending(queue);
      } catch {
        /* agent asleep — keep the queue as-is */
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, 30_000);
    return () => {
      ++lifecycle.current;
      window.clearInterval(timer);
      window.removeEventListener("mypro:assistant-updated", onServerMessage);
      refreshHistory.current = () => {};
      refreshContext.current = () => {};
      queuedRefresh.current = false;
    };
  }, [configured]);

  const offline = configured && agentOnline === false;
  const loading = historyLoading || contextLoading;
  const blocked = loading || isThinking || clearing;
  const send = async (retry?: FailedTurn) => {
    const clean = (retry?.text ?? message).trim();
    if (
      !clean ||
      sending.current ||
      reading.current ||
      loadingContext.current ||
      wiping.current ||
      (offline && !retry)
    )
      return;
    sending.current = true;
    const life = lifecycle.current;
    const version = conversationVersion.current;
    const active = () => lifecycle.current === life && conversationVersion.current === version;
    const attempt = ++attempts.current;
    const mode = retry ? retry.mode : turnMode;
    const id = retry?.id ?? `u-${Date.now()}-${++localId.current}`;
    const createdAt = new Date().toISOString();
    atBottom.current = true;
    setMessages((current) =>
      current.some((m) => m.id === id)
        ? current
        : [...current, { id, from: "user", text: clean, time: "Just now", createdAt, fresh: true }],
    );
    if (!retry) setMessage("");
    setError(null);
    setFailedTurn(null);
    setIsThinking(true);

    let timedOut = false;
    try {
      if (!configured) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1450));
        if (active())
          setMessages((current) => [
            ...current,
            {
              id: `a-${Date.now()}`,
              from: "ai",
              text: "I’ve reviewed your request alongside your calendar, library, and private records. I can organize the next step and keep everything aligned for you.",
              time: "Just now",
              createdAt: new Date().toISOString(),
              fresh: true,
            },
          ]);
        return;
      }
      // A UI deadline cannot cancel the agent or undo an action. If a timed-out
      // request later completes, reload the server's history instead of reposting.
      const work = api.assistant.send(clean, mode ?? undefined);
      void work.then(
        () => {
          if (timedOut && active()) {
            if (attempts.current === attempt) {
              setFailedTurn(null);
              setError(null);
            }
            refreshHistory.current();
          }
        },
        () => {},
      );
      const result = await withChatDeadline(
        work,
        REPLY_TIMEOUT_MS,
        "The reply is taking longer than expected. It may still finish.",
      );
      if (!active()) return;
      setAgentOnline(true);
      setMessages((current) => [
        ...current.filter((m) => m.id !== result.message.id),
        {
          ...historyMessage(result.message),
          receipts: result.receipts,
          agent: result.agent,
          blocks: result.agent?.blocks ?? result.message.blocks,
          fresh: true,
        },
      ]);
      api.skills
        .pending()
        .then((queue) => {
          if (active()) setPending(queue);
        })
        .catch(() => {});
    } catch (caught) {
      timedOut = caught instanceof ChatTimeoutError;
      if (!active()) return;
      if (caught instanceof AgentOfflineError) {
        setAgentOnline(false);
        forgetAgentBase();
        setError("Your laptop agent is asleep, so the assistant can’t reply right now.");
      } else {
        setError(caught instanceof Error ? caught.message : "Something went wrong.");
      }
      setFailedTurn({ id, text: clean, mode, uncertain: !(caught instanceof AgentOfflineError) });
    } finally {
      if (active()) {
        sending.current = false;
        setIsThinking(false);
        flushRefresh();
      }
    }
  };

  /** Approve (and, for an email, send) — optionally with the card's edits. */
  const approvePending = async (
    id: string,
    edits?: { to?: string; subject?: string; body?: string },
  ): Promise<ApprovalOutcome> => {
    try {
      const outcome = await api.skills.approve(id, edits);
      // Sent: drop it after the card has shown "Sent". Failed for certain:
      // the server put it back in the queue with the reason — reload it.
      window.setTimeout(
        () =>
          api.skills
            .pending()
            .then(setPending)
            .catch(() => {}),
        outcome.ok ? 2500 : 0,
      );
      return outcome;
    } catch (caught) {
      api.skills
        .pending()
        .then(setPending)
        .catch(() => {});
      throw caught;
    }
  };

  const rejectPending = async (id: string) => {
    setPending((queue) => queue.filter((item) => item.id !== id));
    try {
      await api.skills.reject(id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the request.");
      api.skills
        .pending()
        .then(setPending)
        .catch(() => {});
    }
  };

  const clearConversation = async () => {
    if (sending.current || reading.current || loadingContext.current || wiping.current) return;
    wiping.current = true;
    setClearing(true);
    ++conversationVersion.current;
    try {
      if (configured) {
        try {
          await api.assistant.clear("wipe");
        } catch {
          /* existing best-effort clear behavior */
        }
      }
      setMessages([]);
      setFailedTurn(null);
      setError(null);
      setHistoryError(null);
      setShowJump(false);
      atBottom.current = true;
    } finally {
      wiping.current = false;
      setClearing(false);
      flushRefresh();
    }
  };

  return (
    <div className="assistant-view chat-polish">
      <main className="assistant-main">
        <div className="assistant-top">
          <div className="assistant-identity">
            <span className="assistant-identity-mark">
              <Sparkles size={16} />
            </span>
            <span className="assistant-identity-name" title={characterName}>
              {characterName}
            </span>
            {configured && (
              <span
                className={`agent-dot ${agentOnline === null ? "unknown" : agentOnline ? "online" : "offline"}`}
                title={
                  agentOnline === null
                    ? "Connecting to your agent"
                    : agentOnline
                      ? "Agent online"
                      : "Agent asleep — wake your laptop"
                }
                aria-label={
                  agentOnline === null
                    ? "Connecting"
                    : agentOnline
                      ? "Agent online"
                      : "Agent asleep"
                }
              />
            )}
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              className="chat-new"
              disabled={blocked}
              onClick={() => void clearConversation()}
              aria-label="New conversation"
              title="New conversation"
            >
              <Plus size={19} />
            </button>
          )}
        </div>
        <div className={`assistant-center ${messages.length || historyLoading ? "chatting" : ""}`}>
          {historyLoading && messages.length === 0 ? (
            <ChatSkeleton />
          ) : messages.length === 0 ? (
            <div className="assistant-intro">
              <IntroAnimation thinking={isThinking} />
              <span className="section-kicker">YOUR COMPANION</span>
              <h1>How can I help?</h1>
              <p>Your time, knowledge and health — in one place.</p>
            </div>
          ) : (
            <div
              className="conversation"
              ref={conversationRef}
              onScroll={onConversationScroll}
              role="log"
              aria-live="polite"
              aria-label="Conversation"
            >
              <div className="conversation-inner">
                {messages.map((m, index) => {
                  const label = chatDayLabel(m.createdAt);
                  const newDay =
                    label &&
                    (index === 0 ||
                      chatDay(m.createdAt) !== chatDay(messages[index - 1].createdAt));
                  return (
                    <Fragment key={m.id}>
                      {newDay && (
                        <div className="chat-date">
                          <span>{label}</span>
                        </div>
                      )}
                      <ChatMessageRow
                        message={m}
                        avatar={
                          m.from === "ai"
                            ? characterInitial(characterName)
                            : userInitials(userEmail)
                        }
                      />
                    </Fragment>
                  );
                })}
                {isThinking && (
                  <div className="message ai loading-message message-fresh">
                    <div className="message-avatar" aria-hidden="true">
                      {characterInitial(characterName)}
                    </div>
                    <div className="message-bubble thinking-bubble" role="status">
                      <span>{characterName} is thinking</span>
                      <span className="typing-dots" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
          {showJump && messages.length > 0 && (
            <button
              type="button"
              className="chat-jump"
              onClick={() => scrollToBottom()}
              aria-label="Scroll to latest message"
            >
              <ChevronDown size={15} /> Latest
            </button>
          )}
        </div>
        {pending.length > 0 && (
          <div className="approval-queue" aria-label="Waiting for your approval">
            {pending.map((item) => (
              <ApprovalCard
                key={item.id}
                item={item}
                onApprove={approvePending}
                onReject={rejectPending}
              />
            ))}
          </div>
        )}
        <div className="composer">
          {(historyError || contextError || error) && (
            <div className="chat-feedback-stack">
              {historyError && (
                <div className="chat-feedback" role="alert">
                  <span>{historyError}</span>
                  <button type="button" disabled={blocked} onClick={() => refreshHistory.current()}>
                    Retry history
                  </button>
                </div>
              )}
              {contextError && (
                <div className="chat-feedback" role="alert">
                  <span>{contextError}</span>
                  <button type="button" disabled={blocked} onClick={() => refreshContext.current()}>
                    Retry context
                  </button>
                </div>
              )}
              {error && (
                <div className="chat-feedback" role="alert">
                  <span>
                    {error}
                    {failedTurn?.uncertain &&
                      " The previous request may have run; retry only if safe."}
                  </span>
                  {failedTurn && (
                    <button type="button" disabled={blocked} onClick={() => void send(failedTurn)}>
                      Retry
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {configured && (
            <div className="chat-composer-header">
              <div className="chat-effort">
                <label htmlFor="chat-effort-mode">Effort</label>
                <select
                  id="chat-effort-mode"
                  className="chat-effort-select"
                  aria-label="Effort for the next message"
                  value={turnMode ?? "default"}
                  onChange={(e) => setTurnMode(e.target.value as EffortMode)}
                >
                  <option value="light">Light</option>
                  <option value="default">Normal</option>
                  <option value="deep">Deep</option>
                </select>
              </div>
              <span className="chat-composer-status" role="status">
                {historyLoading
                  ? "Loading history…"
                  : contextLoading
                    ? "Loading context…"
                    : clearing
                      ? "Clearing…"
                      : isThinking
                        ? "Replying…"
                        : offline
                          ? "Agent offline"
                          : ""}
              </span>
            </div>
          )}
          <div className="composer-field">
            <textarea
              ref={composerRef}
              rows={1}
              aria-label="Message"
              enterKeyHint="send"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!blocked && !offline) void send();
                }
              }}
              placeholder={offline ? "Write a message while offline…" : "Ask MyPro anything..."}
            />
            <div className="composer-tools">
              <button
                type="button"
                className={`send-button ${isThinking ? "sending" : ""}`}
                onClick={() => void send()}
                disabled={blocked || offline || !message.trim()}
                aria-label={isThinking ? "Sending" : "Send"}
              >
                {isThinking ? <Loading variant="inline" size={17} /> : <Send size={19} />}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
