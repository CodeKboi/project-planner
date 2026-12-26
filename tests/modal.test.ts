import { describe, expect, it, vi } from "vitest";
import { parseNote } from "../src/lib/parser";
import { buildTree } from "../src/lib/tree";
import type { Project, TaskNode } from "../src/lib/types";
import { statusCharErrors } from "../src/settings/SettingsTab";
import { candidates, draftOf, findTask, linkTo, planEdit, rebase, TaskSession, type Draft } from "../src/ui/EditTaskModal";

vi.mock("obsidian", () => ({ Modal: class {}, SuggestModal: class {}, PluginSettingTab: class {} }));
vi.mock("../src/ui/EditTask.svelte", () => ({ default: {} }));

function project(...lines: string[]): Project {
  const note = parseNote(["project:: p", ...lines].join("\n"));
  return { path: "p.md", meta: { id: "p" }, name: "p", note, tree: buildTree(note.tasks), subProjects: new Map() };
}
/** Line 1 is the first one passed to `project`. */
function at(p: Project, line: number): TaskNode {
  const node = p.tree.byLine.get(line);
  if (!node) throw new Error(`no task on line ${line}`);
  return node;
}
const titles = (nodes: TaskNode[]) => nodes.map((n) => n.task.parsed.title);

describe("planEdit", () => {
  const base = draftOf(at(project("- [ ] Weld 🆔 weld ⛔ cut 📅 2026-02-31 👤 Ravi, Ana 📊 40"), 1));
  const plan = (change: Partial<Draft>) => planEdit(base, { ...base, ...change });

  it("plans nothing for an untouched form, invalid date included", () => {
    expect(plan({})).toEqual({ edit: null, dependencies: [], parent: null });
    expect(plan({ people: " Ravi,Ana ", text: "Weld " }).edit).toBeNull();
  });
  it("sends only what changed, and null for what was cleared", () => {
    expect(plan({ text: "Weld it", progress: null, starred: true, people: "" }).edit).toEqual({
      text: "Weld it",
      fields: { progress: null, starred: true, people: null },
    });
    expect(plan({ removed: ["due"] }).edit).toEqual({ fields: { due: null } });
    expect(plan({ removed: ["due"], due: "2026-03-01" }).edit).toEqual({ fields: { due: "2026-03-01" } });
  });
  it("keeps links to tasks without an ID out of the edit", () => {
    const bare = { line: 4, raw: "- [ ] Bare", title: "Bare" };
    const known = { ...bare, id: "known" };
    expect(plan({ dependsOn: [...base.dependsOn, bare], parent: bare })).toEqual({
      edit: null,
      dependencies: [bare],
      parent: bare,
    });
    expect(plan({ dependsOn: [known], parent: known }).edit).toEqual({ fields: { dependsOn: ["known"], parent: "known" } });
    expect(plan({ dependsOn: [] }).edit).toEqual({ fields: { dependsOn: null } });
  });
});

describe("rebase", () => {
  it("keeps unsaved edits and takes outside changes to the rest", () => {
    const before = project("- [ ] A ⛔ x,y 📅 2026-03-01", "- [ ] Bare");
    const base = draftOf(at(before, 1));
    const draft: Draft = { ...base, text: "A2", dependsOn: [...base.dependsOn.slice(1), linkTo(at(before, 2))] };
    const after = project("- [ ] A ⛔ x,y,z 📅 2026-03-09", "- [ ] Bare 🆔 bare");
    const next = draftOf(at(after, 1));
    const result = rebase(base, draft, next, after, []);
    expect(result).toMatchObject({ text: "A2", due: "2026-03-09" });
    expect(result.dependsOn.map((d) => d.id)).toEqual(["y", "z", "bare"]);
  });
  it("counts a dependency as saved once the note has it", () => {
    const before = project("- [ ] A", "- [ ] Bare");
    const base = draftOf(at(before, 1));
    const draft: Draft = { ...base, dependsOn: [linkTo(at(before, 2))] };
    const after = project("- [ ] A ⛔ bare", "- [ ] Bare 🆔 bare");
    const next = draftOf(at(after, 1));
    expect(planEdit(next, rebase(base, draft, next, after, [])).edit).toBeNull();
  });
});

describe("findTask", () => {
  it("goes by ID, then nearest exact text, then the same line and title", () => {
    const old = project("- [ ] A 🆔 a", "- [ ] B", "- [ ] C");
    const now = project("- [ ] B", "- [ ] X", "- [ ] X", "- [ ] B", "- [x] A2 🆔 a");
    expect(findTask(now, linkTo(at(old, 1)))?.task.line).toBe(5);
    expect(findTask(now, linkTo(at(old, 2)))?.task.line).toBe(1);
    expect(findTask(now, linkTo(at(old, 3)))).toBeUndefined();
    expect(findTask(now, linkTo(at(old, 3)), true)?.task.line).toBe(3);
    expect(findTask(project("- [ ] A", "- [x] B ✅ 2026-01-01"), linkTo(at(old, 2)))?.task.line).toBe(2);
  });
});

describe("candidates", () => {
  const p = project(
    "- [ ] Frame 🆔 frame",
    "    - [ ] Joints",
    "- [ ] Weld 🆔 weld ⛔ frame",
    "- [ ] Paint ⛔ weld",
    "- [ ] Free",
  );
  it("leaves out what would create a cycle", () => {
    expect(titles(candidates(p, at(p, 1), "blocker"))).toEqual(["Free"]);
    expect(titles(candidates(p, at(p, 4), "blocker"))).toEqual(["Frame", "Joints", "Weld", "Free"]);
    expect(titles(candidates(p, at(p, 1), "parent"))).toEqual(["Weld", "Paint", "Free"]);
  });
});

describe("statusCharErrors", () => {
  const chars = { todo: " ", "in-progress": "/", done: "x", cancelled: "-" };
  it("wants four different single characters", () => {
    expect(statusCharErrors(chars)).toEqual({});
    expect(Object.keys(statusCharErrors({ ...chars, done: "" }))).toEqual(["done"]);
    expect(Object.keys(statusCharErrors({ ...chars, done: "-" }))).toEqual(["done", "cancelled"]);
  });
});

describe("an open window", () => {
  const start = (...lines: string[]) => {
    let current = project(...lines);
    const api = { store: { getProject: () => current } } as unknown as Parameters<typeof TaskSession.start>[1];
    const session = TaskSession.start({} as never, api, "p.md", current.note.tasks[0]?.line ?? 0);
    return { session, title: () => session?.node.task.parsed.title, set: (...next: string[]) => (current = project(...next)) };
  };
  it("stays with a task that is renamed elsewhere, and closes when it is gone", () => {
    const { session, title, set } = start("- [ ] Weld", "- [ ] Paint");
    set("- [/] Weld the frame", "- [ ] Paint");
    expect(session?.refresh()).toBe(true);
    expect(title()).toBe("Weld the frame");
    set("- [ ] Paint");
    expect(session?.refresh()).toBe(false);
  });
});
