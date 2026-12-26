import { describe, expect, it } from "vitest";
import { buildGraph, layoutGraph } from "../src/lib/graph";
import type { Direction, GraphNode, GraphOptions, Placed, TaskGraph } from "../src/lib/graphTypes";
import { parseNote } from "../src/lib/parser";
import { buildTree } from "../src/lib/tree";
import type { Project } from "../src/lib/types";

const TODAY = "2026-03-04";

function project(...lines: string[]): Project {
  const note = parseNote(["project:: p", ...lines].join("\n"));
  return { path: "p.md", meta: { id: "p", color: "red" }, name: "P", note, tree: buildTree(note.tasks), subProjects: new Map() };
}
const title = (node: GraphNode) => node.task.task.parsed.title;

function graph(p: Project, { expand = [], ...change }: Partial<GraphOptions> & { expand?: string[] } = {}): TaskGraph {
  const lines = [...p.tree.byLine.values()].filter((n) => expand.includes(n.task.parsed.title)).map((n) => n.task.line);
  return buildGraph(p, { showDone: true, showCancelled: true, expanded: new Set(lines), today: TODAY, ...change });
}
const titles = (g: TaskGraph) => g.nodes.map(title);
function named(g: TaskGraph, name: string): GraphNode {
  const node = g.nodes.find((n) => title(n) === name);
  if (!node) throw new Error(`no node ${name}`);
  return node;
}
function arrows(g: TaskGraph): string[] {
  const name = (id: string) => g.nodes.filter((n) => n.id === id).map(title).join();
  return g.edges.map((e) => `${name(e.from)}${e.active ? " → " : " ⇢ "}${name(e.to)}`).sort();
}

describe("states", () => {
  it("tells done, next, later and cancelled apart", () => {
    const g = graph(project("- [x] A 🆔 a", "- [ ] B 🆔 b ⛔ a", "- [/] C ⛔ b", "- [-] D ⛔ b", "- [/] E"));
    expect(g.nodes.map((n) => [title(n), n.state, n.inProgress])).toEqual([
      ["A", "done", false], ["B", "next", false], ["C", "later", true], ["D", "cancelled", false], ["E", "next", true],
    ]);
    expect(g.counts).toEqual({ done: 1, next: 2, later: 1, cancelled: 1 });
  });

  it("passes a parent's blockers to its subtasks, and waits for a blocker's subtasks", () => {
    const g = graph(project("- [x] A 🆔 a", "  - [ ] A1", "- [ ] B ⛔ a", "  - [ ] B1"), { expand: ["B"] });
    expect([named(g, "B").state, named(g, "B1").state]).toEqual(["later", "later"]);
    expect(arrows(g)).toEqual(["A → B"]);
  });

  it("marks only open tasks overdue", () => {
    const g = graph(project("- [ ] A 📅 2026-03-03", "- [ ] B 📅 2026-03-04", "- [x] C 📅 2026-03-03"));
    expect(g.nodes.filter((n) => n.overdue).map(title)).toEqual(["A"]);
  });
});

describe("filters and boxes", () => {
  const nested = project(
    "- [ ] A 🆔 a", "  - [x] A1 🆔 a1", "  - [ ] A2 🆔 a2", "    - [ ] A2x ⛔ a1", "- [ ] B ⛔ a2", "- [-] C", "  - [-] C1",
  );

  it("shows top-level tasks, and the contents of expanded ones after their box", () => {
    expect(titles(graph(nested))).toEqual(["A", "B", "C"]);
    const g = graph(nested, { expand: ["A", "A2"] });
    expect(titles(g)).toEqual(["A", "A1", "A2", "A2x", "B", "C"]);
    expect(named(g, "A2x").box).toBe(named(g, "A2").id);
    expect([named(g, "A").box, named(g, "A").expanded, named(g, "B").expandable]).toEqual([null, true, false]);
  });

  it("ignores expansion inside a collapsed parent", () => {
    expect(titles(graph(nested, { expand: ["A2"] }))).toEqual(["A", "B", "C"]);
  });

  it("hides done and cancelled tasks but still counts them", () => {
    const g = graph(nested, { expand: ["A"], showDone: false, showCancelled: false });
    expect(titles(g)).toEqual(["A", "A2", "B"]);
    expect(g.counts).toEqual({ done: 1, next: 3, later: 1, cancelled: 2 });
  });

  it("isn't expandable when every subtask is hidden", () => {
    const node = named(graph(project("- [ ] A", "  - [x] A1"), { showDone: false, expand: ["A"] }), "A");
    expect([node.expandable, node.expanded]).toEqual([false, false]);
  });

  it("keeps a finished parent that has open subtasks", () => {
    const g = graph(project("- [x] A", "  - [ ] A1"), { showDone: false, showCancelled: false });
    expect(titles(g)).toEqual(["A"]);
  });
});

describe("arrows", () => {
  it("end at the collapsed parent, once, and are open if any of them is", () => {
    const p = project("- [ ] A", "  - [x] A1 🆔 a1", "  - [ ] A2 🆔 a2", "- [ ] B ⛔ a1", "  - [ ] B1 ⛔ a2");
    expect(arrows(graph(p))).toEqual(["A → B"]);
    expect(arrows(graph(p, { expand: ["A", "B"] }))).toEqual(["A1 ⇢ B", "A2 → B1"]);
  });

  it("don't loop within a collapsed parent or join a box to its contents", () => {
    const p = project("- [ ] A 🆔 a", "  - [ ] A1 🆔 a1", "  - [ ] A2 ⛔ a1", "  - [ ] A3 ⛔ a");
    expect(arrows(graph(p))).toEqual([]);
    expect(arrows(graph(p, { expand: ["A"] }))).toEqual(["A1 → A2"]);
  });

  it("disappear with a hidden blocker", () => {
    const g = graph(project("- [x] A 🆔 a", "- [ ] B ⛔ a"), { showDone: false });
    expect(arrows(g)).toEqual([]);
  });
});

describe("layout", () => {
  const plain = { width: 160, height: 48 };
  const place = (g: TaskGraph, direction: Direction = "LR") =>
    layoutGraph(g, (n) => (n.expanded ? { width: 120, height: 32 } : plain), direction);
  function at(places: Map<string, Placed>, g: TaskGraph, name: string): Placed {
    const found = places.get(named(g, name).id);
    if (!found) throw new Error(`${name} has no place`);
    return found;
  }
  const edgesOf = ({ x, y, width, height }: Placed) => ({
    left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2,
  });
  function expectTidy(g: TaskGraph, places: Map<string, Placed>): void {
    expect(places.size).toBe(g.nodes.length);
    for (const a of g.nodes) {
      const p = edgesOf(at(places, g, title(a)));
      expect(Object.values(p).every(Number.isFinite)).toBe(true);
      if (a.box !== null) {
        const box = places.get(a.box);
        if (!box) throw new Error("no box");
        const b = edgesOf(box);
        expect(p.left > b.left && p.right < b.right && p.top >= b.top + 32 && p.bottom < b.bottom).toBe(true);
      }
      for (const other of g.nodes) {
        if (other === a || other.box !== a.box) continue;
        const q = edgesOf(at(places, g, title(other)));
        const apart = p.right <= q.left || q.right <= p.left || p.bottom <= q.top || q.bottom <= p.top;
        expect(apart, `${title(a)} overlaps ${title(other)}`).toBe(true);
      }
    }
  }
  const boxed = project(
    "- [ ] A", "  - [ ] A1 🆔 a1", "  - [ ] A2 🆔 a2 ⛔ a1", "    - [ ] A2x", "    - [ ] A2y",
    "- [ ] B 🆔 b", "  - [ ] B1 ⛔ a2", "- [ ] C ⛔ b", "- [ ] D", "- [ ] E",
  );

  it.each(["LR", "TB"] as const)("puts blockers first and keeps boxes around their contents (%s)", (direction) => {
    const g = graph(boxed, { expand: ["A", "A2", "B"] });
    const places = place(g, direction);
    expectTidy(g, places);
    const [start, end] = direction === "LR" ? (["left", "right"] as const) : (["top", "bottom"] as const);
    for (const [from, to] of [["A1", "A2"], ["A", "B"], ["B", "C"]] as const) {
      expect(edgesOf(at(places, g, from))[end]).toBeLessThan(edgesOf(at(places, g, to))[start]);
    }
  });

  it("starts at the origin and gives plain nodes their own size", () => {
    const g = graph(project("- [ ] A 🆔 a", "- [ ] B ⛔ a"));
    const places = place(g);
    expect(edgesOf(at(places, g, "A"))).toMatchObject({ left: 0, top: 0, right: 160, bottom: 48 });
  });

  it("copes with circles and with no tasks", () => {
    const g = graph(project("- [ ] A 🆔 a ⛔ c", "- [ ] B 🆔 b ⛔ a", "- [ ] C 🆔 c ⛔ b", "- [ ] D 🆔 d ⛔ d"));
    expectTidy(g, place(g));
    expect(place(graph(project("text"))).size).toBe(0);
  });

  it("spreads unlinked tasks over rows, in note order", () => {
    const g = graph(project(...Array.from({ length: 20 }, (_, i) => `- [ ] T${i}`)));
    const places = place(g);
    expectTidy(g, places);
    const order = [...g.nodes].sort((a, b) => {
      const [p, q] = [at(places, g, title(a)), at(places, g, title(b))];
      return p.y - q.y || p.x - q.x;
    });
    expect(order).toEqual(g.nodes);
    expect(new Set([...places.values()].map((p) => p.y)).size).toBeGreaterThan(2);
  });

  it("handles 300 tasks quickly", () => {
    const lines = Array.from({ length: 300 }, (_, i) => {
      const waits = [i - 3, i - 11].filter((n) => n >= 0 && i % 7 !== 0).map((n) => `t${n}`);
      return `- [ ] T${i} 🆔 t${i}${waits.length ? ` ⛔ ${waits.join(",")}` : ""}`;
    });
    const p = project(...lines);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      const g = graph(p);
      expect(place(g).size).toBe(300);
      best = Math.min(best, performance.now() - start);
    }
    console.log(`300 tasks: ${Math.round(best)} ms`);
    expect(best).toBeLessThan(700);
  });
});
