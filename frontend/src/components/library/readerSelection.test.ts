// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { highlightSegments, selectedPassages } from "./readerSelection";
import type { Annotation } from "../../types/library";
const hl = (text: string, color: Annotation["color"]): Annotation => ({
  id: text, kind: "highlight", page: 1, paragraph: 0, anchorText: text, color, createdAt: "2026-12-25",
});
describe("selection and highlight rendering", () => {
  it("clips multi-node selection across paragraphs and pages", () => {
    const root = document.createElement("div");
    root.innerHTML = '<p data-page="1" data-para="0">Alpha <mark>beta</mark> gamma</p><p data-page="2" data-para="0">delta epsilon</p>';
    document.body.append(root);
    const ps = root.querySelectorAll("p");
    const r = document.createRange();
    r.setStart(ps[0].querySelector("mark")!.firstChild!, 1);
    r.setEnd(ps[1].firstChild!, 5);
    expect(selectedPassages(r, root)).toEqual([{ page: 1, paragraph: 0, text: "eta gamma", start: 7 }, { page: 2, paragraph: 0, text: "delta", start: 0 }]);
    r.setStart(ps[0].firstChild!, 0);
    expect(selectedPassages(r, root)[0].text).toBe("Alpha beta gamma");
    root.remove();
  });
  it("highlights the selected occurrence of repeated words", () => {
    expect(highlightSegments("same word, same word", [{ ...hl("same", "mint"), anchorStart: 11 }])).toEqual([
      { text: "same word, ", color: undefined }, { text: "same", color: "mint" }, { text: " word", color: undefined },
    ]);
  });
  it("keeps overlapping highlights independent, including after one is deleted", () => {
    const older = hl("Alpha beta", "yellow"), newer = hl("beta gamma", "mint");
    expect(highlightSegments("Alpha beta gamma", [newer, older])).toEqual([
      { text: "Alpha ", color: "yellow" }, { text: "beta gamma", color: "mint" },
    ]);
    expect(highlightSegments("Alpha beta gamma", [older])).toEqual([
      { text: "Alpha beta", color: "yellow" }, { text: " gamma", color: undefined },
    ]);
  });
});

it("uses full words in an AI passage without altering native highlight offsets", async()=>{
  const {completePassageWords}=await import("./readerSelection");
  const root=document.createElement("div");
  root.innerHTML='<p data-page="77" data-para="0">An <mark>unseen</mark> idea counts for nothing.</p>';
  const p=root.firstChild!;
  const r=document.createRange();r.setStart(p.firstChild!,0);r.setEnd(p.lastChild!, " idea counts for nothin".length);
  const exact=selectedPassages(r,root)[0];
  expect(exact.text).toBe("An unseen idea counts for nothin");
  expect(completePassageWords(exact,p.textContent!).text).toBe("An unseen idea counts for nothing");
  expect(exact.start).toBe(0);
});
