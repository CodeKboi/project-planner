import { describe, expect, it } from "vitest";
import { parseNote, parseProjectMeta } from "../src/lib/parser";
import { buildTree } from "../src/lib/tree";
import type { Project } from "../src/lib/types";
import { DEFAULT_SETTINGS } from "../src/settings/settings";
import { type Item, neighbour } from "../src/views/board/drag";
import { countHidden, defaultFilter, isFiltered, readFilter, withoutFilters } from "../src/views/board/filter";
import { TaskIds } from "../src/views/board/identity";
import { tokenise } from "../src/views/board/inline";

describe("text on cards", () => {
  it.each([
    ["Buy wood", [{ kind: "text", text: "Buy wood" }]],
    [
      "See [[Shed – Roof|the roof]] #area/garden",
      [
        { kind: "text", text: "See " },
        { kind: "note", target: "Shed – Roof", label: "the roof" },
        { kind: "text", text: " " },
        { kind: "tag", text: "#area/garden" },
      ],
    ],
    ["[site](https://a.b/c_(d))", [{ kind: "url", url: "https://a.b/c_(d)", label: "site" }]],
    ["[note](My%20note.md)", [{ kind: "note", target: "My note.md", label: "note" }]],
    ["go to https://a.b/c.", [{ kind: "text", text: "go to " }, { kind: "url", url: "https://a.b/c", label: "https://a.b/c" }, { kind: "text", text: "." }]],
    ["`[[no]] #no`", [{ kind: "code", text: "[[no]] #no" }]],
    ["**bold *both***", [{ kind: "strong", children: [{ kind: "text", text: "bold *both" }] }, { kind: "text", text: "*" }]],
    ["*soft*", [{ kind: "em", children: [{ kind: "text", text: "soft" }] }]],
    ["snake_case_name", [{ kind: "text", text: "snake_case_name" }]],
    ["2 * 3 * 4", [{ kind: "text", text: "2 * 3 * 4" }]],
    ["issue#4 and #4", [{ kind: "text", text: "issue#4 and #4" }]],
    ["\\#no", [{ kind: "text", text: "#no" }]],
    ["[x](javascript:alert(1))", [{ kind: "text", text: "[x](javascript:alert(1))" }]],
  ])("reads %s", (text, tokens) => {
    expect(tokenise(text)).toEqual(tokens);
  });
});

describe("following tasks", () => {
  const project = (text: string): Project => {
    const note = parseNote(text);
    const meta = parseProjectMeta(text) ?? { id: "x" };
    return { path: "a.md", meta, name: "a", note, tree: buildTree(note.tasks), subProjects: new Map() };
  };
  const uids = (ids: TaskIds, p: Project) =>
    Object.fromEntries(p.note.tasks.map((t) => [t.parsed.title, ids.of(p, p.tree.byLine.get(t.line)!)]));

  it("keeps the ID when lines are added, moved, edited or removed", () => {
    const ids = new TaskIds();
    const first = uids(ids, project("project:: x\n- [ ] A\n- [ ] B\n- [ ] C"));
    expect(new Set(Object.values(first)).size).toBe(3);
    const added = uids(ids, project("project:: x\n- [ ] New\n- [x] A\n- [ ] B\n- [ ] C"));
    expect(added).toMatchObject(first);
    expect(Object.values(first)).not.toContain(added.New);
    const moved = uids(ids, project("project:: x\n- [ ] C\n- [ ] New\n- [x] A\n- [ ] B"));
    expect(moved).toEqual(added);
    const edited = uids(ids, project("project:: x\n- [ ] C\n- [ ] New\n- [x] A longer\n- [ ] B"));
    expect(edited["A longer"]).toBe(first.A);
    const removed = uids(ids, project("project:: x\n- [ ] New\n- [x] A longer\n- [ ] B"));
    expect(removed).toEqual({ New: added.New, "A longer": first.A, B: first.B });
  });
});

describe("following tasks that look alike", () => {
  const project = (path: string, text: string): Project => {
    const note = parseNote(text);
    return { path, meta: { id: "x" }, name: "a", note, tree: buildTree(note.tasks), subProjects: new Map() };
  };
  const list = (ids: TaskIds, p: Project) => p.note.tasks.map((t) => ids.of(p, p.tree.byLine.get(t.line)!));

  it("isn't confused by a line above", () => {
    const ids = new TaskIds();
    const [a, b] = list(ids, project("a.md", "- [ ] Call 📅 2026-03-01\n- [ ] Call 📅 2026-03-02"));
    expect(list(ids, project("a.md", "- [ ] New\n- [ ] Call 📅 2026-03-01\n- [ ] Call 📅 2026-03-02")).slice(1)).toEqual([a, b]);
    expect(list(ids, project("a.md", "- [ ] Call 📅 2026-03-01\n- [ ] Call 📅 2026-03-02"))).toEqual([a, b]);
    expect(list(ids, project("a.md", "- [ ] Call 📅 2026-03-02"))).toEqual([b]);
  });
  it("tells equal lines apart by their order", () => {
    const ids = new TaskIds();
    const [a, b] = list(ids, project("a.md", "- [ ] Same\n- [ ] Same"));
    expect(list(ids, project("a.md", "- [ ] Same\n- [ ] Same\n- [ ] Other")).slice(0, 2)).toEqual([a, b]);
    expect(list(ids, project("a.md", "- [x] Same\n- [ ] Same\n- [ ] Other")).slice(0, 2)).toEqual([a, b]);
  });
  it("goes on after the note is renamed", () => {
    const ids = new TaskIds();
    const before = project("a.md", "- [ ] A\n- [ ] B");
    const uids = list(ids, before);
    expect(list(ids, { ...before, path: "b.md" })).toEqual(uids);
  });
});

describe("filters", () => {
  const { board } = DEFAULT_SETTINGS;
  it("restores what it can use", () => {
    expect(readFilter(null, board)).toEqual(defaultFilter(board));
    expect(readFilter({ groupBy: "nope", laneBy: "person", projects: ["a", 3, "a"], showDone: "yes", search: "x" }, board)).toEqual({
      ...defaultFilter(board), laneBy: "person", projects: ["a"], search: "x",
    });
    const filter = { ...defaultFilter(board), tags: ["#a"], sort: "due" as const };
    expect(readFilter(JSON.parse(JSON.stringify(filter)), board)).toEqual(filter);
  });
  it("clears what hides cards and keeps the layout", () => {
    const filter = { ...defaultFilter(board), laneBy: "tag" as const, tags: ["#a"], showDone: false, projects: ["a"] };
    expect([countHidden(filter), isFiltered(filter)]).toEqual([2, true]);
    expect(withoutFilters(filter)).toEqual({ ...defaultFilter(board), laneBy: "tag" });
  });
});

it("finds the neighbour a card was dropped next to", () => {
  const items = (ids: string) => [...ids].map((id) => ({ id })) as Item[];
  const at = (after: string, id: string) => {
    const next = neighbour(items("abc"), items(after), id);
    return next && `${next.position} ${next.beside.id}`;
  };
  expect([at("bca", "a"), at("cab", "c"), at("acb", "c"), at("abc", "b")]).toEqual(["after c", "before a", "after a", null]);
});
