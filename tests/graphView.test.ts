import { describe, expect, it } from "vitest";
import type { GraphNode, Placed } from "../src/lib/graphTypes";
import { parseNote, parseProjectMeta } from "../src/lib/parser";
import { buildTree } from "../src/lib/tree";
import type { Project } from "../src/lib/types";
import { TaskIds } from "../src/views/board/identity";
import { layoutLabel, plainTitle, wrap } from "../src/views/graph/label";
import { step } from "../src/views/graph/navigate";
import { route, toSegments } from "../src/views/graph/route";
import { findSaved, type GraphState, readState } from "../src/views/graph/state";

const project = (text: string): Project => {
  const note = parseNote(text);
  const meta = parseProjectMeta(text) ?? { id: "p" };
  return { path: "a.md", meta, name: "a", note, tree: buildTree(note.tasks), subProjects: new Map() };
};
const place = (x: number, y: number, width = 100, height = 30): Placed => ({ x, y, width, height });

describe("text in nodes", () => {
  const measure = (text: string) => text.length;
  it("wraps between words and cuts long ones", () => {
    expect(wrap("one two three", 7, 3, measure)).toEqual(["one two", "three"]);
    expect(wrap("abcdefghij", 4, 3, measure)).toEqual(["abcd", "efgh", "ij"]);
  });
  it("ends in an ellipsis within the width", () => {
    const lines = wrap("one two three four five six", 7, 2, measure);
    expect(lines).toEqual(["one two", "three…"]);
    expect(wrap("abcdefghij", 4, 2, measure)).toEqual(["abcd", "efg…"]);
  });
  it("leaves out the Markdown", () => {
    expect(plainTitle("See [[Shed – Roof|the roof]] and **[docs](https://a.b)** `x` #tag")).toBe("See the roof and docs x #tag");
    expect(plainTitle("")).toBe("Untitled task");
  });
  it("makes room for the button and the overdue sign", () => {
    const { tree } = project("- [ ] A task with a name");
    const task = tree.roots[0];
    if (!task) throw new Error("no task");
    const node: GraphNode = { id: "0", task, state: "next", inProgress: false, overdue: false, box: null, expandable: false, expanded: false };
    const wide = (text: string) => text.length * 6;
    const plain = layoutLabel(node, 13, wide);
    expect(layoutLabel({ ...node, expandable: true, overdue: true }, 13, wide).width).toBeGreaterThan(plain.width + 60);
  });
});

describe("arrows", () => {
  const passes = (points: { x: number; y: number }[], { x, y, width, height }: Placed) =>
    points.slice(1).some((to, i) => {
      const from = points[i] ?? to;
      return Array.from({ length: 101 }, (_, n) => n / 100).some(
        (t) => Math.abs(from.x + (to.x - from.x) * t - x) < width / 2 && Math.abs(from.y + (to.y - from.y) * t - y) < height / 2,
      );
    });
  it("run straight when nothing is in the way", () => {
    expect(route(place(0, 0), place(200, 50), [place(100, 200)], "LR")).toHaveLength(2);
  });
  it("pass between stacked nodes", () => {
    const column = [-80, -30, 20, 70].map((y) => place(200, y, 100, 40));
    const points = route(place(0, 0), place(600, 0), [...column, place(400, 0)], "LR");
    for (const node of [...column, place(400, 0)]) expect(passes(points, node)).toBe(false);
  });
  it("do the same from top to bottom", () => {
    const between = place(10, 100);
    const points = route(place(0, 0), place(0, 200), [between], "TB");
    expect(passes(points, between)).toBe(false);
  });
  it("become weights along the line between the ends", () => {
    const { weights, distances } = toSegments([{ x: 100, y: 10 }], place(0, 0), place(200, 0), "LR");
    expect(weights).toEqual([0.5]);
    expect(distances).toEqual([10]);
  });
});

describe("arrow keys", () => {
  const places = new Map([
    ["a", place(0, 0)],
    ["b", place(200, 100)],
    ["c", place(200, 0)],
    ["d", place(0, 60)],
  ]);
  const edges = [{ id: "a>b", from: "a", to: "b", active: true }];
  it("follow the dependencies first", () => {
    expect(step("a", "ArrowRight", edges, places, "LR")).toBe("b");
    expect(step("b", "ArrowLeft", edges, places, "LR")).toBe("a");
    expect(step("a", "ArrowDown", edges, places, "TB")).toBe("b");
  });
  it("otherwise go to the nearest on that side", () => {
    expect(step("d", "ArrowRight", edges, places, "LR")).toBe("b");
    expect(step("a", "ArrowDown", edges, places, "LR")).toBe("d");
    expect(step("a", "ArrowUp", edges, places, "LR")).toBeNull();
  });
});

describe("saved state", () => {
  const fallback: GraphState = { project: "p", showDone: true, showCancelled: false, expanded: [{ line: 1, title: "A" }] };
  it("keeps what is usable", () => {
    expect(readState({ project: 3, showDone: "no", expanded: [{ line: 2, title: "B" }, null, { line: "x" }] }, fallback)).toEqual({
      ...fallback,
      expanded: [{ line: 2, title: "B" }],
    });
    expect(readState(null, fallback)).toEqual(fallback);
  });
  it("forgets expanded tasks of another project", () => {
    expect(readState({ project: "q" }, fallback).expanded).toEqual([]);
  });
  it("finds expanded tasks again unless they are ambiguous", () => {
    const now = project("- [ ] New\n- [ ] A\n- [ ] B\n- [ ] B");
    const ids = new TaskIds();
    const [a, b] = [now.tree.byLine.get(1), now.tree.byLine.get(3)];
    if (!a || !b) throw new Error("no task");
    const saved = [{ line: 0, title: "A" }, { line: 9, title: "B" }, { line: 3, title: "B" }, { line: 0, title: "Gone" }];
    expect(findSaved(now, saved, ids)).toEqual([ids.of(now, a), ids.of(now, b)]);
  });
});
