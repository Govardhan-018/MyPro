/** MyPro's thread: one continuous stroke travels through a knot and exits
 * along a straight section. No layout animation or per-character timers. */
export function ThreadLine({ phase }: { phase: "history" | "thinking" | "reply" }) {
  return (
    <span className={`chat-thread chat-thread-${phase}`} aria-hidden="true">
      <svg viewBox="0 0 132 32" fill="none">
        <path className="chat-thread-stroke" pathLength="100"
          d="M2 16 H32 C43 16 42 5 54 5 C76 5 76 27 56 27 C35 27 41 6 62 6 C81 6 76 16 97 16 H130"
          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
