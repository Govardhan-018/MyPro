import { describe, expect, it } from "vitest";
import { fold, normalizeQuery, searchBooks, snippet, type SearchableBook } from "./librarySearch";

const page = (n: number, paragraphs: string[], heading?: string) => ({
  page: n,
  paragraphs,
  ...(heading ? { heading } : {}),
});

const creative: SearchableBook = {
  id: "b1",
  title: "The Creative Act",
  creator: "Rick Rubin",
  doc: {
    pageCount: 300,
    toc: [
      { id: "c2", title: "Attention", page: 40 },
      { id: "c1", title: "Beginnings", page: 1 },
    ],
    pages: {
      "12": page(12, ["Nothing about attention here.", "Start where you are."]),
      "41": page(41, ["Attention is the doorway. Attention again.", "Unrelated."]),
      "2": page(2, ["The ATTENTION we bring shapes the work."]),
    },
  },
};

const deep: SearchableBook = {
  id: "b2",
  title: "Deep Work",
  doc: {
    pageCount: 200,
    toc: [],
    pages: {
      "5": page(5, ["Focus is a skill; attention residue is real."], "Rule 1"),
    },
  },
};

describe("fold", () => {
  it("folds case, accents and typographic quotes without changing length", () => {
    const text = "Café “Naïve” don’t — ÉTÉ";
    const folded = fold(text);
    expect(folded).toBe('cafe "naive" don\'t - ete');
    expect(folded.length).toBe(text.length);
  });

  it("collapses the query's whitespace", () => {
    expect(normalizeQuery("  Don’t   STOP ")).toBe("don't stop");
  });
});

describe("snippet", () => {
  it("keeps short paragraphs whole", () => {
    expect(snippet("a big idea", 2, 3)).toEqual({ before: "a ", match: "big", after: " idea" });
  });

  it("cuts long text on word boundaries with ellipses", () => {
    const text = `${"lorem ".repeat(30)}needle ${"ipsum ".repeat(40)}`;
    const at = text.indexOf("needle");
    const s = snippet(text, at, 6);
    expect(s.match).toBe("needle");
    expect(s.before.startsWith("…")).toBe(true);
    expect(s.before.slice(1).startsWith("lorem")).toBe(true);
    expect(s.after.endsWith("…")).toBe(true);
    expect(s.after.trimEnd().slice(0, -1).endsWith("ipsum")).toBe(true);
  });
});

describe("searchBooks", () => {
  it("needs at least three characters", () => {
    expect(searchBooks([creative], "at")).toEqual([]);
    expect(searchBooks([creative], "   ")).toEqual([]);
  });

  it("finds paragraphs in reading order, once per paragraph, with chapters", () => {
    const [result] = searchBooks([creative], "attention");
    expect(result.id).toBe("b1");
    expect(result.total).toBe(3);
    expect(result.hits.map((h) => [h.page, h.paragraph])).toEqual([
      [2, 0],
      [12, 0],
      [41, 0],
    ]);
    expect(result.hits.map((h) => h.chapter)).toEqual(["Beginnings", "Beginnings", "Attention"]);
    // The original text, not the folded one.
    expect(result.hits[0].match).toBe("ATTENTION");
  });

  it("prefers the page's own heading over the outline", () => {
    const [result] = searchBooks([deep], "residue");
    expect(result.hits[0].chapter).toBe("Rule 1");
  });

  it("ranks books by hits and leaves out books without any", () => {
    const results = searchBooks([deep, creative], "attention");
    expect(results.map((r) => r.id)).toEqual(["b1", "b2"]);
    expect(searchBooks([deep, creative], "doorway").map((r) => r.id)).toEqual(["b1"]);
    expect(searchBooks([deep, creative], "nowhere to be found")).toEqual([]);
  });

  it("matches across accents and curly quotes", () => {
    const book: SearchableBook = {
      id: "b3",
      title: "Notes",
      doc: { pageCount: 1, toc: [], pages: { "1": page(1, ["Don’t rush the café scene."]) } },
    };
    expect(searchBooks([book], "don't rush")[0].hits[0].match).toBe("Don’t rush");
    expect(searchBooks([book], "CAFE")[0].hits[0].match).toBe("café");
  });

  it("keeps the first few hits but counts them all, up to a cap", () => {
    const many: SearchableBook = {
      id: "b4",
      title: "Many",
      doc: {
        pageCount: 50,
        toc: [],
        pages: Object.fromEntries(
          Array.from({ length: 40 }, (_, i) => [String(i + 1), page(i + 1, ["the word echo appears"])]),
        ),
      },
    };
    const [r] = searchBooks([many], "echo", { perBook: 3 });
    expect(r.hits).toHaveLength(3);
    expect(r.total).toBe(40);
    expect(r.capped).toBe(false);
    const [capped] = searchBooks([many], "echo", { perBook: 3, maxPerBook: 10 });
    expect(capped.total).toBe(10);
    expect(capped.capped).toBe(true);
  });

  it("survives a document with missing pieces", () => {
    const broken = { id: "b5", title: "Broken", doc: { pageCount: 0, pages: {} } } as unknown as SearchableBook;
    expect(searchBooks([broken], "anything")).toEqual([]);
  });
});
