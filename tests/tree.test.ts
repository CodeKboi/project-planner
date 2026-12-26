import { describe, expect, it } from "vitest";
import { buildTree, effectiveBlockers, isBlocked, subtree } from "../src/lib/tree";
import type { FieldKey, FieldValues, Status, Task, TaskNode, TaskTree } from "../src/lib/types";

interface Options extends Partial<FieldValues> {
  under?: number;
  status?: Status;
  invalid?: FieldKey[];
}

function task(line: number, { under, status = "todo", invalid = [], ...fields }: Options = {}): Task {
  return {
    line,
    endLine: line,
    nestedUnder: under ?? null,
    section: null,
    description: "",
    parsed: {
      raw: "",
      prefix: "- [",
      indent: "",
      statusChar: " ",
      status,
      afterStatus: "] ",
      segments: [],
      title: `Task ${line}`,
      tags: [],
      links: [],
      fields,
      invalid,
    },
  };
}

/** One task per entry, on lines 0, 1, 2… */
const build = (...options: Options[]) => buildTree(options.map((option, line) => task(line, option)));
const lines = (nodes: TaskNode[]) => nodes.map((node) => node.task.line);
const warnings = (tree: TaskTree) => tree.warnings.map(({ kind, line }) => `${line} ${kind}`);
function at(tree: TaskTree, line: number): TaskNode {
  const node = tree.byLine.get(line);
  if (!node) throw new Error(`no task on line ${line}`);
  return node;
}
function expectEachOnce(tree: TaskTree, count: number) {
  const all = lines(tree.roots.flatMap(subtree)).sort((a, b) => a - b);
  expect(all).toEqual(Array.from({ length: count }, (_, i) => i));
}

describe("hierarchy", () => {
  it("handles an empty note", () => {
    expect(build()).toEqual({ roots: [], byLine: new Map(), byId: new Map(), warnings: [] });
  });

  it("puts nested children before linked ones, each in note order", () => {
    const tree = build({ parent: "a" }, { id: "a" }, { under: 1 }, { under: 2 }, { under: 1 }, { parent: "a" });
    expect(lines(tree.roots)).toEqual([1]);
    expect(lines(at(tree, 1).children)).toEqual([2, 4, 0, 5]);
    expect(lines(subtree(at(tree, 1)))).toEqual([1, 2, 3, 4, 0, 5]);
    expect([1, 2, 3, 0].map((line) => at(tree, line).depth)).toEqual([0, 1, 2, 1]);
    expect(at(tree, 3).parent).toBe(at(tree, 2));
    expect(tree.warnings).toEqual([]);
  });

  it("lets nesting win over a different parent link", () => {
    const tree = build({ id: "a" }, { id: "b" }, { under: 1, parent: "a" }, { under: 1, parent: "b" });
    expect(lines(at(tree, 1).children)).toEqual([2, 3]);
    expect(at(tree, 0).children).toEqual([]);
    expect(warnings(tree)).toEqual(["2 parent-conflict"]);
  });

  it("makes a task with an unknown parent a root, unless it is nested", () => {
    const tree = build({ parent: "nope" }, { under: 0, parent: "nope" });
    expect(lines(tree.roots)).toEqual([0]);
    expect(lines(at(tree, 0).children)).toEqual([1]);
    expect(warnings(tree)).toEqual(["0 broken-parent", "1 broken-parent"]);
  });

  it.each<[string, Options[], string[], number[]]>([
    ["self", [{ id: "a", parent: "a" }], ["0 parent-cycle"], [0]],
    ["links", [{ id: "a", parent: "b" }, { id: "b", parent: "c" }, { id: "c", parent: "a" }], ["2 parent-cycle"], [2]],
    ["link to a nested child", [{ parent: "b" }, { id: "b", under: 0 }], ["0 parent-cycle"], [0]],
    [
      "nesting and links, with a tail",
      [{ id: "a", parent: "c" }, { id: "b", under: 0 }, { id: "c", parent: "b" }, { parent: "a" }],
      ["2 parent-cycle"],
      [2],
    ],
  ])("cuts a cycle: %s", (_name, options, expected, roots) => {
    const tree = build(...options);
    expect(warnings(tree)).toEqual(expected);
    expect(lines(tree.roots)).toEqual(roots);
    expectEachOnce(tree, options.length);
  });
});

describe("IDs, dependencies and invalid fields", () => {
  it("keeps the first of duplicate IDs", () => {
    const tree = build({ id: "a" }, { id: "a" }, { id: "a" }, { dependsOn: ["a"] });
    expect(tree.byId.get("a")).toBe(at(tree, 0));
    expect(lines(at(tree, 3).blockers)).toEqual([0]);
    expect(warnings(tree)).toEqual(["1 duplicate-id", "2 duplicate-id"]);
  });

  it("resolves and deduplicates dependencies and flags unknown ones", () => {
    const tree = build({ id: "a" }, { dependsOn: ["a", "nope", "a"] });
    expect(lines(at(tree, 1).blockers)).toEqual([0]);
    expect(lines(at(tree, 0).dependents)).toEqual([1]);
    expect(warnings(tree)).toEqual(["1 broken-dependency"]);
  });

  it("flags unreadable fields", () => {
    expect(warnings(build({ invalid: ["due", "progress"] }))).toEqual(["0 invalid-field", "0 invalid-field"]);
  });

  it.each<[string, Options[], number[]]>([
    ["self", [{ id: "a", dependsOn: ["a"] }], [0]],
    [
      "a loop, but not the tasks before or after it",
      [
        { id: "a", dependsOn: ["b"] },
        { id: "b", dependsOn: ["a", "c"] },
        { id: "c" },
        { dependsOn: ["a"] },
      ],
      [0, 1],
    ],
    ["a child waiting on its parent", [{ id: "a" }, { under: 0, dependsOn: ["a"] }], [1]],
    ["a parent waiting on its child", [{ dependsOn: ["b"] }, { id: "b", under: 0 }], [0]],
    [
      "two subtrees waiting on each other",
      [{ id: "a" }, { under: 0, dependsOn: ["b"] }, { id: "b" }, { under: 2, dependsOn: ["a"] }],
      [1, 3],
    ],
    ["not siblings", [{}, { id: "a", under: 0 }, { under: 0, dependsOn: ["a"] }], []],
    ["not a diamond", [{ id: "a" }, { id: "b", dependsOn: ["a"] }, { id: "c", dependsOn: ["a"] }, { dependsOn: ["b", "c"] }], []],
  ])("dependency cycles: %s", (_name, options, expected) => {
    expect(warnings(build(...options))).toEqual(expected.map((line) => `${line} dependency-cycle`));
  });
});

describe("blocking", () => {
  it("inherits blockers from ancestors, own first, without repeats", () => {
    const tree = build({ id: "a" }, { id: "b" }, { dependsOn: ["a", "b"] }, { under: 2 }, { under: 3, dependsOn: ["b"] });
    expect(lines(effectiveBlockers(at(tree, 4)))).toEqual([1, 0]);
    expect(lines(at(tree, 4).blockers)).toEqual([1]);
    expect(isBlocked(at(tree, 3))).toBe(true);
    expect(isBlocked(at(tree, 0))).toBe(false);
  });

  it.each<[Status, Status, boolean]>([
    ["done", "done", false],
    ["done", "cancelled", false],
    ["cancelled", "done", false],
    ["done", "todo", true],
    ["done", "in-progress", true],
    ["in-progress", "done", true],
  ])("blocker %s with a %s grandchild: blocked is %s", (blocker, grandchild, expected) => {
    const tree = build({ id: "a", status: blocker }, { under: 0, status: "done" }, { under: 1, status: grandchild }, { dependsOn: ["a"] });
    expect(isBlocked(at(tree, 3))).toBe(expected);
  });
});

describe("progress", () => {
  const progress = (...options: Options[]) => at(build(...options), 0).rollup;

  it("averages children, counting done as 100 and unknown as 0", () => {
    const rollup = progress({ progress: 99 }, { under: 0, status: "done" }, { under: 0 }, { under: 0, progress: 50 });
    expect(rollup).toMatchObject({ progress: 50, progressRolledUp: true, childDone: 1, childTotal: 3 });
  });

  it("averages rolled-up values, not leaves", () => {
    expect(progress({}, { under: 0 }, { under: 1, status: "done" }, { under: 1, status: "done" }, { under: 0 }).progress).toBe(50);
  });

  it("weights by hours only when every counted child has them", () => {
    const done: Options = { under: 0, status: "done", hours: 3 };
    expect(progress({}, done, { under: 0, hours: 1 }).progress).toBe(75);
    expect(progress({}, done, { under: 0 }).progress).toBe(50);
    expect(progress({}, done, { under: 0, hours: 0 }).progress).toBe(50);
    expect(progress({}, done, { under: 0, hours: 1 }, { under: 0, status: "cancelled" }).progress).toBe(75);
  });

  it("treats a task with only cancelled children as a leaf", () => {
    const rollup = progress({ progress: 30, due: "2026-03-05" }, { under: 0, status: "cancelled", start: "2026-03-01" });
    expect(rollup).toEqual({
      progress: 30,
      progressRolledUp: false,
      start: undefined,
      end: "2026-03-05",
      datesRolledUp: false,
      childDone: 0,
      childTotal: 0,
    });
  });

  it("leaves an open leaf without progress undefined", () => {
    expect(progress({}).progress).toBeUndefined();
    expect(progress({ status: "done", progress: 40 }).progress).toBe(100);
  });
});

describe("dates", () => {
  it("spans the children, through every level, ignoring cancelled ones", () => {
    const tree = build(
      { due: "2026-03-31" },
      { under: 0 },
      { under: 1, start: "2026-03-04", end: "2026-03-06", due: "2026-03-20" },
      { under: 0, start: "2026-03-05", due: "2026-03-09" },
      { under: 0, status: "cancelled", start: "2026-01-01", end: "2026-12-31", due: "2026-12-31" },
    );
    expect(at(tree, 0).rollup).toMatchObject({ start: "2026-03-04", end: "2026-03-09", datesRolledUp: true });
    expect(at(tree, 2).rollup).toMatchObject({ end: "2026-03-06", datesRolledUp: false });
    expect(tree.warnings).toEqual([]);
  });

  it("falls back to the parent's due when no child has dates", () => {
    expect(at(build({ due: "2026-03-05" }, { under: 0 }), 0).rollup).toMatchObject({ end: "2026-03-05", datesRolledUp: false });
  });

  it("keeps a parent's own dates and warns on children outside them", () => {
    const tree = build(
      { start: "2026-03-02", end: "2026-03-10" },
      { under: 0, start: "2026-03-02", end: "2026-03-10" },
      { under: 0, start: "2026-03-01" },
      { under: 0, due: "2026-03-11" },
      { under: 0, start: "2026-03-12" },
      { under: 0, status: "cancelled", start: "2026-01-01" },
    );
    expect(at(tree, 0).rollup).toMatchObject({ start: "2026-03-02", end: "2026-03-10", datesRolledUp: false });
    expect(warnings(tree)).toEqual([2, 3, 4].map((line) => `${line} child-outside-parent-dates`));
  });

  it("warns once when a child is only due after its parent", () => {
    const child: Options = { under: 0, due: "2026-03-11" };
    expect(warnings(build({ due: "2026-03-10" }, child))).toEqual(["1 child-due-after-parent"]);
    expect(warnings(build({ start: "2026-03-01", due: "2026-03-10" }, child))).toEqual(["1 child-due-after-parent"]);
    expect(warnings(build({ due: "2026-03-10" }, { ...child, status: "cancelled" }))).toEqual([]);
  });

  it("checks a child's end against the parent's due when the parent has no end", () => {
    const tree = build({ start: "2026-03-01", due: "2026-03-10" }, { under: 0, end: "2026-03-11" });
    expect(warnings(tree)).toEqual(["1 child-outside-parent-dates"]);
  });
});

describe("scale", () => {
  const deep = 5000;

  it("survives deep nesting", () => {
    const tree = build(...Array.from({ length: deep }, (_, i): Options => (i ? { under: i - 1 } : {})));
    expect(at(tree, deep - 1).depth).toBe(deep - 1);
    expectEachOnce(tree, deep);
  });

  it("survives long link and dependency loops", () => {
    const loop = Array.from({ length: deep }, (_, i): Options => {
      const next = `t${(i + 1) % deep}`;
      return { id: `t${i}`, parent: next, dependsOn: [next] };
    });
    const tree = build(...loop);
    expect(tree.warnings.filter(({ kind }) => kind === "parent-cycle")).toHaveLength(1);
    expectEachOnce(tree, deep);
  });

  it("builds 500 tasks in under 10 ms", () => {
    const tasks = Array.from({ length: 500 }, (_, i) =>
      task(i, { id: `t${i}`, under: i % 5 ? i - (i % 5) : undefined, dependsOn: i > 5 ? [`t${i - 5}`, `t${i - 6}`] : [] }),
    );
    // The best of several runs, so a busy machine doesn't fail the test.
    const times = Array.from({ length: 20 }, () => {
      const start = performance.now();
      buildTree(tasks);
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(10);
  });
});
