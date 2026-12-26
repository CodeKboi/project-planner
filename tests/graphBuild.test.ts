import { describe, expect, it } from "vitest";
import { parseNote, parseProjectMeta } from "../src/lib/parser";
import { buildTree } from "../src/lib/tree";
import type { Project } from "../src/lib/types";
import { TaskIds } from "../src/views/board/identity";
import { buildByUid, readId, tasksByUid } from "../src/views/graph/build";

const project = (text: string): Project => {
  const note = parseNote(text);
  const meta = parseProjectMeta(text) ?? { id: "p" };
  return { path: "a.md", meta, name: "a", note, tree: buildTree(note.tasks), subProjects: new Map() };
};

describe("the graph by uid", () => {
  it("keeps the names of nodes and arrows, and open parents, when lines are added above", () => {
    const ids = new TaskIds();
    const options = { showDone: true, showCancelled: false, today: "2026-01-01" };
    const text = "- [ ] One 🆔 one\n- [ ] Two ⛔ one\n    - [ ] Inner";
    const before = project(text);
    const uids = tasksByUid(before, ids);
    const parent = [...uids].find(([, node]) => node.children.length)?.[0] ?? "";
    const first = buildByUid(before, uids, [parent], options);
    expect(first.nodes.map(({ box }) => box)).toEqual([null, null, parent]);

    const after = project(`- [ ] New\n\n${text}`);
    const second = buildByUid(after, tasksByUid(after, ids), [parent], options);
    expect(second.nodes.slice(1).map(({ id, box }) => [id, box])).toEqual(first.nodes.map(({ id, box }) => [id, box]));
    expect(second.edges).toEqual(first.edges);
  });
});

describe("the ID in a code block", () => {
  it("is the first line with text", () => {
    expect(["\n  \n garden-shed \r\nmore", "", " \n"].map(readId)).toEqual(["garden-shed", "", ""]);
  });
});
