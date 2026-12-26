import { beforeEach, describe, expect, it } from "vitest";
import { parseLine, parseNote, parseProjectMeta } from "../src/lib/parser";
import { serializeLine, setFields } from "../src/lib/serializer";
import { DEFAULT_SYNTAX, type Intent, type TaskRef } from "../src/lib/types";
import { textLostByMerge } from "../src/writer/transfer";
import { Writer } from "../src/writer/Writer";

/** Bugs that got past the other tests, mostly found by trying random notes and edits. */
let files: Map<string, string>;
let writer: Writer;
const [A, B, N] = ["a.md", "b.md", "New.md"];

beforeEach(() => {
  files = new Map();
  writer = new Writer(
    {
      read: (path) => Promise.resolve(files.get(path) ?? ""),
      process: (path, change) => Promise.resolve(void files.set(path, change(files.get(path) ?? ""))),
      create: (path, text) => Promise.resolve(void files.set(path, text)),
      trash: (path) => Promise.resolve(void files.delete(path)),
    },
    () => ({ syntax: DEFAULT_SYNTAX, today: "2026-03-10", writeRollups: false }),
  );
});

function ref(title: string, path = A): TaskRef {
  const task = parseNote(files.get(path) ?? "").tasks.find((t) => t.parsed.title === title);
  if (!task) throw new Error(`no task ${title}`);
  return { path, line: task.line, raw: task.parsed.raw, id: task.parsed.fields.id };
}
/** Runs an edit, checks that undo is exact, and leaves the result in place. */
async function run(before: Record<string, string>, makeIntent: () => Intent): Promise<Record<string, string>> {
  files = new Map(Object.entries(before));
  expect(await writer.dispatch(makeIntent())).toEqual({ ok: true, changed: true });
  const after = new Map(files);
  expect(await writer.undo()).toMatchObject({ ok: true });
  expect(Object.fromEntries(files)).toEqual(before);
  files = after;
  return Object.fromEntries(after);
}
const promote = (title: string) => (): Intent => ({ type: "promote", task: ref(title), newPath: N, projectId: "n", parentId: "a" });
const moveTo = (title: string) => (): Intent => ({ type: "moveTask", task: ref(title), to: { path: B } });
const outline = (text: string) => parseNote(text).tasks.map(({ parsed, nestedUnder, line }) => [parsed.title, nestedUnder === null ? 0 : line - nestedUnder]);

describe("promote and merge back", () => {
  it("edits the right line when a linked subtask above it moves along", async () => {
    const after = await run({ [A]: "- [ ] Cut 🌳 f\n- [ ] Frame 🆔 f\n    About\n- [ ] Roof 📅 2026-07-01" }, promote("Frame"));
    expect(after[A]).toBe("- [ ] Frame [[New]] 🆔 f\n- [ ] Roof 📅 2026-07-01");
    expect(after[N]).toBe("project:: n\nparent_project:: a\n\nAbout\n\n- [ ] Cut\n");
  });
  it("keep the indentation within descriptions", async () => {
    const note = "- [ ] Frame\n    ```py\n    if x:\n        y()\n    ```\n    - point\n        - detail\n    - [ ] cut";
    const after = await run({ [A]: note }, promote("Frame"));
    expect(after[N]).toContain("\n```py\nif x:\n    y()\n```\n- point\n    - detail\n");
    expect(await writer.dispatch({ type: "mergeBack", task: ref("Frame [[New]]"), subPath: N })).toMatchObject({ ok: true });
    expect(files.get(A)).toBe(note.replace(/^ {4}/gm, "\t"));
  });
  it("mention lost properties", () => {
    expect(textLostByMerge("---\nproject: n\nparent_project: a\nmilestones:\n  - name: Launch\n---\n- [ ] a")).toEqual(["milestones:", "- name: Launch"]);
  });
});

describe("the project header", () => {
  it("stays above a task without a section, and one in a section that it is in", async () => {
    const note = "# Garden\nproject:: a\n\n## Design\n- [ ] a";
    for (const section of [null, "Garden"]) {
      const after = await run({ [A]: note }, () => ({ type: "addTask", path: A, section, task: { text: "new" } }));
      expect(after[A]).toBe("# Garden\nproject:: a\n\n- [ ] new\n\n## Design\n- [ ] a");
      expect(parseProjectMeta(after[A] ?? "")?.id).toBe("a");
    }
  });
});

describe("what belongs to a task", () => {
  it("ends at a rule", async () => {
    const after = await run({ [A]: "- [ ] b\n---\nImportant\nmore", [B]: "- [ ] x" }, moveTo("b"));
    expect(after).toEqual({ [A]: "---\nImportant\nmore", [B]: "- [ ] x\n- [ ] b" });
  });
  it("leaves out a task one space deeper, which is beside it", async () => {
    expect(outline("- [ ] a\n - [ ] b")).toEqual([["a", 0], ["b", 0]]);
    expect((await run({ [A]: "- [ ] a\n - [ ] b", [B]: "- [ ] x" }, moveTo("a")))[A]).toBe(" - [ ] b");
  });
  it("needs more room under a number", async () => {
    expect(outline("1. [ ] a\n  2. [ ] b\n   3. [ ] c")).toEqual([["a", 0], ["b", 0], ["c", 0]]);
    expect(outline("1. [ ] a\n   - [ ] b")).toEqual([["a", 0], ["b", 1]]);
    const two = "- [ ] x\n  - [ ] y\n1. [ ] a\n2. [ ] b";
    const indented = await run({ [A]: two }, () => ({ type: "indent", task: ref("b") }));
    expect(outline(indented[A] ?? "").at(-1)).toEqual(["b", 1]);
    const added = await run({ [A]: two }, () => ({ type: "addSubtask", parent: ref("a"), task: { text: "c" } }));
    expect(outline(added[A] ?? "")).toContainEqual(["c", 1]);
  });
  it("isn't hidden by code within a line that looks like a fence", () => {
    expect(outline("```npm i``` installs it\n- [ ] a")).toEqual([["a", 0]]);
  });
});

describe("mixed tabs and spaces", () => {
  const note = "- [ ] t0\n  - [ ] t1\n\t- [ ] t2\n- [ ] z";
  it("keep the hierarchy when moved to another note, promoted or indented", async () => {
    const chain = [["t0", 0], ["t1", 1], ["t2", 1]];
    expect(outline(note).slice(0, 3)).toEqual(chain);
    expect(outline((await run({ [A]: note, [B]: "" }, moveTo("t0")))[B] ?? "")).toEqual(chain);
    expect(outline((await run({ [A]: note }, promote("t0")))[N] ?? "")).toEqual([["t1", 0], ["t2", 1]]);
    const indented = await run({ [A]: `- [ ] top\n${note}` }, () => ({ type: "indent", task: ref("t0") }));
    expect(outline(indented[A] ?? "").slice(1, 4)).toEqual([["t0", 1], ["t1", 1], ["t2", 1]]);
  });
});

describe("fields", () => {
  const set = (raw: string, fields: Parameters<typeof setFields>[1]) => setFields(raw, fields, DEFAULT_SYNTAX);
  it("don't run into text that follows without a space", () => {
    expect(set("- [ ] ⭐Important task", { id: "it" })).toBe("- [ ] ⭐ 🆔 it Important task");
  });
  it("leave an empty checkbox a checkbox", async () => {
    for (const eol of ["", "\r"]) {
      expect(serializeLine(parseLine(`- [ ]${eol}`) ?? fail())).toBe(`- [ ]${eol}`);
      expect(set(`- [x]${eol}`, { done: "2026-03-10" })).toBe(`- [x] ✅ 2026-03-10${eol}`);
    }
  });
  it("can be read back when names have brackets", () => {
    const raw = set("- [ ] a [due:: 2026-03-10]", { people: ["Ana [HR]", "Bo"] });
    expect(parseLine(raw)?.fields.people).toEqual(["Ana (HR)", "Bo"]);
  });
});

describe("undo after changes made elsewhere", () => {
  it("refuses when two places look the same", async () => {
    files = new Map([[A, "- [ ] Call\n- [ ] x\n- [ ] Call"]]);
    await writer.dispatch({ type: "setStatus", task: { ...ref("Call"), line: 0 }, status: "done" });
    files.set(A, `${files.get(A) ?? ""}\n- [x] Call ✅ 2026-03-10\n- [ ] x`);
    const text = files.get(A);
    expect((await writer.undo()).ok).toBe(false);
    expect(files.get(A)).toBe(text);
  });
  it("is still exact without them, however alike the lines are", async () => {
    await run({ [A]: "\n- [ ] a\n\n- [ ] a\n\n- [ ] a\n" }, () => ({ type: "deleteTask", task: { path: A, line: 3, raw: "- [ ] a", id: undefined } }));
  });
});

const fail = (): never => {
  throw new Error("not a task");
};
