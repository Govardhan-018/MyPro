import { describe, it, expect } from "vitest";
import { annotationsToMarkdown, exportFileName } from "./annotationExport";
import type { Annotation } from "../types/library";

const now = new Date("2026-12-07T10:00:00Z");
const book = { title: "The Creative Act", creator: "Rick Rubin" };
const ann = (over: Partial<Annotation>): Annotation => ({
  id: Math.random().toString(36),
  kind: "highlight",
  page: 1,
  paragraph: 0,
  anchorText: "text",
  createdAt: "Earlier",
  ...over,
});

describe("annotationsToMarkdown", () => {
  it("writes a header with author, date and counts", () => {
    const md = annotationsToMarkdown(
      book,
      [ann({ kind: "highlight" }), ann({ kind: "highlight", page: 2 }), ann({ kind: "note", body: "x" })],
      [{ id: "b", page: 9, title: "Seeds", createdAt: "" }],
      { now },
    );
    expect(md.startsWith("# The Creative Act\n")).toBe(true);
    expect(md).toContain("*Rick Rubin* · Exported from MyPro on 7 December 2026 · 2 highlights, 1 note, 1 bookmark");
  });

  it("orders by page and paragraph and groups under chapter headings", () => {
    const md = annotationsToMarkdown(
      book,
      [
        ann({ page: 40, anchorText: "late", chapter: "Two" }),
        ann({ page: 3, paragraph: 2, anchorText: "second" }),
        ann({ page: 3, paragraph: 0, anchorText: "first" }),
      ],
      [],
      { now, chapterFor: (p) => (p < 30 ? "One" : "Two") },
    );
    expect(md.indexOf("> first")).toBeLessThan(md.indexOf("> second"));
    expect(md.indexOf("## One")).toBeLessThan(md.indexOf("> first"));
    expect(md.match(/## One/g)).toHaveLength(1);
    expect(md.indexOf("## Two")).toBeLessThan(md.indexOf("> late"));
  });

  it("formats each kind", () => {
    const md = annotationsToMarkdown(
      book,
      [
        ann({ kind: "highlight", anchorText: "lit", page: 1 }),
        ann({ kind: "quote", anchorText: "said", body: "my comment", page: 2 }),
        ann({ kind: "note", title: "Idea", anchorText: "passage", body: "thought", tags: ["craft", "two words"], page: 3 }),
        ann({ kind: "summary", anchorText: "src", body: "short", page: 4 }),
        ann({ kind: "question", anchorText: "q", body: "why?", page: 5 }),
      ],
      [],
      { now },
    );
    expect(md).toContain("> lit\n\n— p. 1");
    expect(md).toContain("> “said”\n\n— p. 2\n\nmy comment");
    expect(md).toContain("**Idea** · p. 3\n\n> passage\n\nthought\n\n#craft #two-words");
    expect(md).toContain("**Summary** · p. 4\n\n> src\n\nshort");
    expect(md).toContain("**Question** · p. 5\n\n> q\n\nwhy?");
  });

  it("does not repeat a note's text as its own passage", () => {
    const md = annotationsToMarkdown(book, [ann({ kind: "note", anchorText: "same", body: "same" })], [], { now });
    expect(md.match(/same/g)).toHaveLength(1);
  });

  it("quotes multi-line passages line by line", () => {
    const md = annotationsToMarkdown(book, [ann({ anchorText: "one\n\ntwo" })], [], { now });
    expect(md).toContain("> one\n>\n> two");
  });

  it("lists bookmarks in page order and says so when there is nothing", () => {
    const md = annotationsToMarkdown(
      book,
      [],
      [
        { id: "2", page: 30, title: "Later", createdAt: "" },
        { id: "1", page: 4, title: "", createdAt: "" },
      ],
      { now },
    );
    expect(md).toContain("## Bookmarks\n\n- p. 4\n- p. 30 — Later");
    expect(annotationsToMarkdown({ title: "Empty" }, [], [], { now })).toContain("_No highlights, notes or bookmarks yet._");
  });

  it("separates entries but leaves no trailing rule", () => {
    const md = annotationsToMarkdown(book, [ann({ page: 1 }), ann({ page: 2 })], [], { now });
    expect(md.match(/^---$/gm)).toHaveLength(1);
  });
});

describe("exportFileName", () => {
  it("makes a filesystem-safe name", () => {
    expect(exportFileName("The Creative Act: A Way of Being")).toBe("The-Creative-Act-A-Way-of-Being-notes.md");
    expect(exportFileName("???")).toBe("book-notes.md");
  });
});
