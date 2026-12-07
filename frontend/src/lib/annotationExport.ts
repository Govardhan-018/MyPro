/**
 * A book's highlights, notes and bookmarks as Markdown (Phase 14.6) — for
 * pasting into Notion, Obsidian or any notes app, or keeping as a file.
 *
 * Pure and dependency-free so it is tested on its own. Grouped by chapter in
 * reading order; the chapter comes from the annotation itself when it was
 * stamped at creation, else from `chapterFor` (the book's outline).
 */
import type { Annotation, BookmarkItem } from "../types/library";

export interface ExportBook {
  title: string;
  creator?: string;
}

export interface ExportOptions {
  /** Which chapter a page belongs to; used when an annotation has none. */
  chapterFor?: (page: number) => string | undefined;
  /** Stamped in the header; injectable for tests. */
  now?: Date;
}

const KIND_LABEL: Record<Annotation["kind"], [string, string]> = {
  highlight: ["highlight", "highlights"],
  quote: ["quote", "quotes"],
  note: ["note", "notes"],
  summary: ["summary", "summaries"],
  question: ["question", "questions"],
};

const plural = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;

/** Every line of `text` as a Markdown block quote (blank lines kept inside it). */
const quote = (text: string) =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");

/** One annotation as a Markdown block. */
function entry(a: Annotation): string {
  const where = `p. ${a.page}`;
  const tags = a.tags?.length ? `\n\n${a.tags.map((t) => `#${t.replace(/\s+/g, "-")}`).join(" ")}` : "";
  const anchor = a.anchorText?.trim();
  const body = a.body?.trim();
  const title = a.title?.trim();

  switch (a.kind) {
    case "highlight":
      return `${quote(anchor || "")}\n\n— ${where}${tags}`;
    case "quote":
      return `${quote(`“${anchor}”`)}\n\n— ${where}${body ? `\n\n${body}` : ""}${tags}`;
    case "note": {
      const head = title ? `**${title}** · ${where}` : `**Note** · ${where}`;
      // A note made without a selection stores its own text as the anchor.
      const passage = anchor && anchor !== body ? `\n\n${quote(anchor)}` : "";
      return `${head}${passage}${body ? `\n\n${body}` : ""}${tags}`;
    }
    case "summary":
    case "question": {
      const label = a.kind === "summary" ? "Summary" : "Question";
      const passage = anchor ? `\n\n${quote(anchor)}` : "";
      return `**${label}** · ${where}${passage}${body ? `\n\n${body}` : ""}${tags}`;
    }
  }
}

export function annotationsToMarkdown(
  book: ExportBook,
  annotations: readonly Annotation[],
  bookmarks: readonly BookmarkItem[] = [],
  options: ExportOptions = {},
): string {
  const now = options.now ?? new Date();
  const ordered = [...annotations].sort((a, b) => a.page - b.page || a.paragraph - b.paragraph);

  const counts = (Object.keys(KIND_LABEL) as Annotation["kind"][])
    .map((kind) => [kind, ordered.filter((a) => a.kind === kind).length] as const)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => plural(n, KIND_LABEL[kind]));
  if (bookmarks.length) counts.push(plural(bookmarks.length, ["bookmark", "bookmarks"]));

  const lines: string[] = [`# ${book.title}`, ""];
  const byline = [
    book.creator ? `*${book.creator}*` : "",
    `Exported from MyPro on ${now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}`,
    counts.join(", "),
  ].filter(Boolean);
  lines.push(byline.join(" · "), "");

  if (!ordered.length && !bookmarks.length) {
    lines.push("_No highlights, notes or bookmarks yet._", "");
    return lines.join("\n");
  }

  // Consecutive annotations in the same chapter share one heading.
  let chapter: string | undefined;
  for (const a of ordered) {
    const next = a.chapter || options.chapterFor?.(a.page) || "Notes";
    if (next !== chapter) {
      chapter = next;
      lines.push(`## ${chapter}`, "");
    }
    lines.push(entry(a), "", "---", "");
  }
  // The rule after the last entry of the list is noise.
  if (lines.at(-2) === "---") lines.splice(-2, 2);

  if (bookmarks.length) {
    lines.push("## Bookmarks", "");
    for (const bm of [...bookmarks].sort((a, b) => a.page - b.page)) {
      lines.push(`- p. ${bm.page}${bm.title ? ` — ${bm.title}` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** A file name for the export: the title, filesystem-safe, plus "-notes.md". */
export function exportFileName(title: string): string {
  const safe = title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
  return `${safe || "book"}-notes.md`;
}
