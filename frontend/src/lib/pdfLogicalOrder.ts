/** Use a PDF's own tag tree only when it accounts for every nonempty run.
 * Never drop an artifact, untagged footnote or malformed structure entry. */
export interface MarkedRun { type?: string; id?: string; str?: string }
export interface TagNode { type?: string; id?: string; children?: TagNode[] }
export function logicalTextOrder<T extends MarkedRun>(items: T[], tree: TagNode | null): { item: T; group?: number }[] {
  const native = () => items.filter(item => typeof item.str === "string").map(item => ({ item }));
  if (!tree) return native();
  const ids: string[] = [];
  const walk = (node: TagNode) => {
    if (node.type === "content" && node.id) ids.push(node.id);
    node.children?.forEach(walk);
  };
  walk(tree);
  if (!ids.length || new Set(ids).size !== ids.length) return native();
  const ranks = new Map(ids.map((id, i) => [id, i]));
  const stack: (string | undefined)[] = [];
  const ordered: { item: T; group: number; index: number }[] = [];
  for (const item of items) {
    if (item.type === "beginMarkedContent" || item.type === "beginMarkedContentProps") stack.push(item.id);
    else if (item.type === "endMarkedContent") stack.pop();
    else if (typeof item.str === "string") {
      const id = [...stack].reverse().find(id => id && ranks.has(id));
      const group = id === undefined ? undefined : ranks.get(id);
      if (group === undefined) {
        if (item.str.trim()) return native();
        continue;
      }
      ordered.push({ item, group, index: ordered.length });
    }
  }
  return ordered.sort((a, b) => a.group - b.group || a.index - b.index);
}
