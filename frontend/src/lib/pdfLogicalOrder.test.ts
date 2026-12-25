import { describe, expect, it } from "vitest";
import { logicalTextOrder } from "./pdfLogicalOrder";
const items = [
  { type: "beginMarkedContentProps", id: "b" }, { str: "second" }, { type: "endMarkedContent" },
  { type: "beginMarkedContentProps", id: "a" }, { str: "first" }, { type: "endMarkedContent" },
];
const tree = { children: [{ type: "content", id: "a" }, { type: "content", id: "b" }] };
describe("PDF tag order", () => {
  it("uses fully mapped logical reading order", () => {
    expect(logicalTextOrder(items, tree).map(i => i.item.str)).toEqual(["first", "second"]);
  });
  it("keeps all native text if a tag is missing or untagged text exists", () => {
    expect(logicalTextOrder([...items, { str: "footnote" }], tree).map(i => i.item.str)).toEqual(["second", "first", "footnote"]);
    expect(logicalTextOrder(items, { children: [tree.children[0]] }).map(i => i.item.str)).toEqual(["second", "first"]);
  });
});
