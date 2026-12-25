/**
 * Today's motivational quote.
 *
 * A fresh quote on every load, refresh and visit to
 * Today, never the same quote twice in a row: the last one shown is kept in
 * `sessionStorage` and excluded from the next draw.
 */
import { useState } from "react";
import { Quote as QuoteMark } from "lucide-react";
import { QUOTES, type Quote } from "../data/quotes";

/** Pink/indigo preset from the original quote card (9f6933c). The
 * opaque base/padding-box layers preserve the original colour stops; the
 * border-box gradient uses the same two historical endpoint colours. */
export const QUOTE_LOOK = {
  background: "radial-gradient(120% 90% at 0% 0%, rgba(244,114,182,0.20) 0%, transparent 55%) padding-box, radial-gradient(90% 80% at 100% 100%, rgba(99,102,241,0.20) 0%, transparent 62%) padding-box, linear-gradient(#0d0810, #0d0810) padding-box, linear-gradient(135deg, rgba(244,114,182,0.48), rgba(99,102,241,0.48)) border-box",
  accent: "#f5a9cf",
};

const LAST_QUOTE_KEY = "mypro.quote.last";

/**
 * A random index in `[0, length)` that is not `exclude` (when there is any
 * other choice). Pure apart from `random`, so it is tested directly.
 */
export function pickIndex(length: number, exclude: number, random: () => number = Math.random): number {
  if (length <= 1) return 0;
  const usable = exclude >= 0 && exclude < length;
  const n = Math.floor(random() * (usable ? length - 1 : length));
  return usable && n >= exclude ? n + 1 : n;
}

/** The next quote: random, never the one with `lastId`. */
export function pickQuote(quotes: Quote[], lastId: string | null, random: () => number = Math.random): Quote | null {
  if (!quotes.length) return null;
  const exclude = lastId ? quotes.findIndex((q) => q.id === lastId) : -1;
  return quotes[pickIndex(quotes.length, exclude, random)];
}

function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeSession(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* storage blocked — repeats become merely unlikely */
  }
}

/** Draw once per mount, remembering the draw so the next one differs. */
function draw(): Quote | null {
  const quote = pickQuote(QUOTES, readSession(LAST_QUOTE_KEY));
  if (quote) writeSession(LAST_QUOTE_KEY, quote.id);
  return quote;
}

export function QuoteCard({ savedQuote }: { savedQuote?: Quote } = {}) {
  // Lazy initial state: one draw per mount, stable across re-renders.
  const [fallback] = useState(draw);
  const quote = savedQuote ?? fallback;
  if (!quote) return null;
  return (
    <figure
      className="glass-card quote-card"
      style={{ background: QUOTE_LOOK.background, ["--quote-accent" as string]: QUOTE_LOOK.accent }}
    >
      <span className="quote-kicker">
        <QuoteMark size={14} aria-hidden="true" /> {savedQuote ? "FROM YOUR READING" : "TODAY’S QUOTE"}
      </span>
      <blockquote>
        <p>{quote.text}</p>
      </blockquote>
      <figcaption>— {quote.author}</figcaption>
    </figure>
  );
}
