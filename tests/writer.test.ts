import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { parseMilestones, parseNote } from "../src/lib/parser";
import { DEFAULT_SYNTAX, type Intent, type TaskRef } from "../src/lib/types";
import { Writer } from "../src/writer/Writer";

let files: Record<string, string>;
let writes: number;
let writer: Writer;
const P = "p.md";

beforeEach(() => {
  files = {};
  writes = 0;
  writer = new Writer(
    {
      process(path, change) {
        const before = files[path];
        if (before === undefined) return Promise.reject(new Error("missing"));
        const after = change(before);
        if (after !== before) writes++;
        files[path] = after;
        return Promise.resolve();
      },
      read: (path) => Promise.resolve(files[path] ?? ""),
      create: () => Promise.reject(new Error("not used")),
      trash: () => Promise.reject(new Error("not used")),
    },
    () => ({ syntax: DEFAULT_SYNTAX, today: "2026-03-10", writeRollups: false }),
  );
});

function ref(title: string): TaskRef {
  const task = parseNote(files[P] ?? "").tasks.find((t) => t.parsed.title === title);
  if (!task) throw new Error(`no task ${title}`);
  return { path: P, line: task.line, raw: task.parsed.raw, id: task.parsed.fields.id };
}
/** Runs an edit, checks that undo restores the exact text, and returns the edited text. */
async function run(before: string, makeIntent: () => Intent): Promise<string> {
  files[P] = before;
  expect(await writer.dispatch(makeIntent())).toEqual({ ok: true, changed: true });
  const after = files[P];
  expect(writes).toBe(1);
  expect(await writer.undo()).toMatchObject({ ok: true });
  expect(files[P]).toBe(before);
  files[P] = after;
  return after;
}
const refused = async (before: string, makeIntent: () => Intent) => {
  files[P] = before;
  const result = await writer.dispatch(makeIntent());
  expect(result.ok).toBe(false);
  expect(files[P]).toBe(before);
  return result.ok ? "" : result.reason;
};

describe("single-line edits", () => {
  it("changes only the intended tokens of the sample note", async () => {
    const before = readFileSync("samples/Garden shed.md", "utf8");
    const after = await run(before, () => ({ type: "edit", task: ref("Weld the frame"), fields: { due: "2026-03-12" } }));
    expect(after).toBe(before.replace("🔚 2026-03-11 📅 2026-03-11", "🔚 2026-03-11 📅 2026-03-12"));
  });
  it("edits text, fields and status in one write", async () => {
    expect(await run("- [ ] a 📅 2026-03-06\n", () => ({ type: "edit", task: ref("a"), text: "b", fields: { due: null, progress: 5 }, status: "in-progress" })))
      .toBe("- [/] b 📊 5\n");
  });
  it("keeps CRLF line endings", async () => {
    expect(await run("- [ ] a\r\n- [ ] b\r\n", () => ({ type: "addSubtask", parent: ref("a"), task: { text: "c" } }))).toBe("- [ ] a\r\n\t- [ ] c\r\n- [ ] b\r\n");
  });
});

describe("finding the line", () => {
  const intent = (task: TaskRef): Intent => ({ type: "setStatus", task, status: "in-progress" });
  it("follows a task that moved, by ID and then by text", async () => {
    files[P] = "- [ ] a 🆔 x\n- [ ] b";
    const [a, b] = [ref("a"), ref("b")];
    files[P] = "new\n\n- [ ] a changed 🆔 x\n- [ ] b";
    await writer.dispatch(intent(a));
    await writer.dispatch(intent(b));
    expect(files[P]).toBe("new\n\n- [/] a changed 🆔 x\n- [/] b");
  });
  it("aborts when the line changed, vanished or is ambiguous", async () => {
    files[P] = "- [ ] a\n- [ ] b";
    const a = ref("a");
    for (const text of ["- [ ] a edited\n- [ ] b", "- [ ] b", "x\n\n- [ ] a\n- [ ] a", ""]) {
      files[P] = text;
      expect((await writer.dispatch(intent(a))).ok).toBe(false);
      expect(files[P]).toBe(text);
    }
    expect(await writer.dispatch(intent({ ...a, path: "gone.md" }))).toMatchObject({ ok: false });
  });
});

describe("status cascade", () => {
  it("ticks the parents of the last open child, across links, ignoring cancelled ones", async () => {
    expect(await run("- [ ] a 🆔 a\n\t- [x] b\n\t- [-] c\n\n## S\n- [ ] d 🌳 a", () => ({ type: "setStatus", task: ref("d"), status: "done" })))
      .toBe("- [x] a 🆔 a ✅ 2026-03-10\n\t- [x] b\n\t- [-] c\n\n## S\n- [x] d 🌳 a ✅ 2026-03-10");
  });
  it("reopens done parents when a child is reopened", async () => {
    expect(await run("- [x] a ✅ 2026-01-01\n\t- [x] b\n\t\t- [x] c", () => ({ type: "setStatus", task: ref("c"), status: "todo" })))
      .toBe("- [ ] a\n\t- [ ] b\n\t\t- [ ] c");
  });
  it("completes open descendants only when asked", async () => {
    const before = "- [ ] a\n\t- [ ] b\n\t- [-] c";
    expect(await run(before, () => ({ type: "setStatus", task: ref("a"), status: "done" }))).toBe("- [x] a ✅ 2026-03-10\n\t- [ ] b\n\t- [-] c");
    writes = 0;
    expect(await run(before, () => ({ type: "setStatus", task: ref("a"), status: "done", completeChildren: true })))
      .toBe("- [x] a ✅ 2026-03-10\n\t- [x] b ✅ 2026-03-10\n\t- [-] c");
  });
  it("reconciles a box ticked by hand", async () => {
    expect(await run("- [ ] a\n\t- [x] b", () => ({ type: "reconcile", path: P, tasks: [ref("b")] }))).toBe("- [x] a ✅ 2026-03-10\n\t- [x] b ✅ 2026-03-10");
    files[P] = "- [x] a ✅ 2026-01-01";
    expect(await writer.dispatch({ type: "reconcile", path: P, tasks: [ref("a")] })).toEqual({ ok: true, changed: false });
  });
  it("reconciles several boxes ticked before the note was saved", async () => {
    expect(await run("- [ ] a 🆔 a\n\t- [x] b\n\t- [x] c\n- [x] d 🌳 a", () => ({ type: "reconcile", path: P, tasks: [ref("b"), ref("c"), ref("d")] })))
      .toBe("- [x] a 🆔 a ✅ 2026-03-10\n\t- [x] b ✅ 2026-03-10\n\t- [x] c ✅ 2026-03-10\n- [x] d 🌳 a ✅ 2026-03-10");
    writes = 0;
    expect(await run("- [x] a\n\t- [x] b\n\t- [ ] c", () => ({ type: "reconcile", path: P, tasks: [ref("b"), ref("c")] })))
      .toBe("- [ ] a\n\t- [x] b ✅ 2026-03-10\n\t- [ ] c");
  });
  it("completes the subtasks of a parent ticked by hand when asked, and then its own parent", async () => {
    expect(await run("- [ ] top\n\t- [x] a\n\t\t- [ ] b\n\t\t- [-] c", () => ({ type: "reconcile", path: P, tasks: [ref("a")], completeChildren: true })))
      .toBe("- [x] top ✅ 2026-03-10\n\t- [x] a ✅ 2026-03-10\n\t\t- [x] b ✅ 2026-03-10\n\t\t- [-] c");
  });
});

describe("links between tasks", () => {
  it("adds a dependency and gives the blocker an ID", async () => {
    expect(await run("- [ ] Weld the frame\n- [ ] b", () => ({ type: "addDependency", task: ref("b"), on: ref("Weld the frame") })))
      .toBe("- [ ] Weld the frame 🆔 weld-frame\n- [ ] b ⛔ weld-frame");
  });
  it("removes a dependency", async () => {
    expect(await run("- [ ] a 🆔 a\n- [ ] b ⛔ a", () => ({ type: "removeDependency", task: ref("b"), id: "a" }))).toBe("- [ ] a 🆔 a\n- [ ] b");
  });
  it("refuses dependency cycles, including through the hierarchy", async () => {
    await refused("- [ ] a 🆔 a ⛔ b\n- [ ] b 🆔 b", () => ({ type: "addDependency", task: ref("b"), on: ref("a") }));
    await refused("- [ ] a 🆔 a ⛔ b\n- [ ] b 🆔 b", () => ({ type: "edit", task: ref("b"), fields: { dependsOn: ["a"] } }));
    await refused("- [ ] a\n- [ ] b", () => ({ type: "addDependency", task: ref("a"), on: ref("a") }));
    await refused("- [ ] a\n\t- [ ] b", () => ({ type: "addDependency", task: ref("a"), on: ref("b") }));
    await refused("- [ ] a\n\t- [ ] b", () => ({ type: "addDependency", task: ref("b"), on: ref("a") }));
    await refused("- [ ] a 🆔 a\n\t- [ ] b ⛔ c\n- [ ] c 🆔 c", () => ({ type: "addDependency", task: ref("c"), on: ref("a") }));
  });
  it("still lets an existing cycle be edited away", async () => {
    expect(await run("- [ ] a 🆔 a ⛔ b\n- [ ] b 🆔 b ⛔ a", () => ({ type: "edit", task: ref("b"), fields: { dependsOn: null, progress: 1 } })))
      .toBe("- [ ] a 🆔 a ⛔ b\n- [ ] b 🆔 b 📊 1");
  });
  it("sets and clears a parent link", async () => {
    expect(await run("- [ ] a\n- [ ] b", () => ({ type: "setParent", task: ref("b"), parent: ref("a") }))).toBe("- [ ] a 🆔 a\n- [ ] b 🌳 a");
    writes = 0;
    expect(await run("- [ ] a 🆔 a\n- [ ] b 🌳 a", () => ({ type: "setParent", task: ref("b"), parent: null }))).toBe("- [ ] a 🆔 a\n- [ ] b");
  });
  it("refuses parent cycles and links that nesting would override", async () => {
    await refused("- [ ] a 🌳 b\n- [ ] b 🆔 b", () => ({ type: "setParent", task: ref("b"), parent: ref("a") }));
    await refused("- [ ] a\n\t- [ ] b\n- [ ] c", () => ({ type: "setParent", task: ref("b"), parent: ref("c") }));
  });
});

describe("structure", () => {
  it("adds a task at the end of a section", async () => {
    const add = (section: string | null): (() => Intent) => () => ({ type: "addTask", path: P, section, task: { text: "new", fields: { due: "2026-03-12" } } });
    const line = "- [ ] new 📅 2026-03-12";
    const before = "project:: p\n\n## A\n- [ ] a\n\t- [ ] b\n\n## B\n";
    expect(await run(before, add("A"))).toBe(`project:: p\n\n## A\n- [ ] a\n\t- [ ] b\n${line}\n\n## B\n`);
    writes = 0;
    expect(await run(before, add("B"))).toBe(`${before}${line}\n`);
    writes = 0;
    expect(await run(before, add(null))).toBe(`project:: p\n\n${line}\n\n## A\n- [ ] a\n\t- [ ] b\n\n## B\n`);
    writes = 0;
    expect(await run("project:: p", add(null))).toBe(`project:: p\n\n${line}`);
    await refused(before, add("Missing"));
  });
  it("adds a subtask after the last descendant, in the note's indentation, reopening a done parent", async () => {
    expect(await run("- [x] a\n  - [x] b\n    about b\n\n- [ ] c", () => ({ type: "addSubtask", parent: ref("a"), task: { text: "n" } })))
      .toBe("- [ ] a\n  - [x] b\n    about b\n  - [ ] n\n\n- [ ] c");
  });
  it("indents with descendants and descriptions", async () => {
    expect(await run("- [ ] a\n- [ ] b 🌳 z\n    about b\n    - [ ] c\n- [ ] d", () => ({ type: "indent", task: ref("b") })))
      .toBe("- [ ] a\n    - [ ] b\n        about b\n        - [ ] c\n- [ ] d");
    await refused("- [ ] a\n- [ ] b", () => ({ type: "indent", task: ref("a") }));
    await refused("- [ ] a\n\n## S\n- [ ] b", () => ({ type: "indent", task: ref("b") }));
    await refused("- [ ] a\n\nprose\n\n- [ ] b", () => ({ type: "indent", task: ref("b") }));
  });
  it("outdents past later siblings, so they keep their parent", async () => {
    expect(await run("- [ ] a\n\t- [ ] b\n\t\t- [ ] c\n\t- [ ] d\n- [ ] e", () => ({ type: "outdent", task: ref("b") })))
      .toBe("- [ ] a\n\t- [ ] d\n- [ ] b\n\t- [ ] c\n- [ ] e");
    writes = 0;
    expect(await run("- [ ] a 🆔 a\n- [ ] b 🌳 a", () => ({ type: "outdent", task: ref("b") }))).toBe("- [ ] a 🆔 a\n- [ ] b");
    await refused("- [ ] a", () => ({ type: "outdent", task: ref("a") }));
  });
  it("reorders whole subtrees, also at the end of a file without a newline", async () => {
    expect(await run("- [ ] a\n\t- [ ] b\n- [ ] c\n\ttext", () => ({ type: "reorder", task: ref("a"), direction: "down" }))).toBe("- [ ] c\n\ttext\n- [ ] a\n\t- [ ] b");
    await refused("- [ ] a\n- [ ] b", () => ({ type: "reorder", task: ref("a"), direction: "up" }));
  });
  it("deletes a subtree and reconnects the chain", async () => {
    expect(await run("- [ ] a 🆔 a\n- [ ] b 🆔 b ⛔ a\n\t- [ ] k 🆔 k\n- [ ] c ⛔ b\n- [ ] d ⛔ a,b\n- [ ] e 🌳 k", () => ({ type: "deleteTask", task: ref("b") })))
      .toBe("- [ ] a 🆔 a\n- [ ] c ⛔ a\n- [ ] d ⛔ a\n- [ ] e");
  });
});

describe("milestones", () => {
  const move = (name: string, date = "2026-04-01"): Intent => {
    const milestone = parseMilestones(files[P] ?? "").find((m) => m.name === name);
    if (!milestone) throw new Error(`no milestone ${name}`);
    return { type: "moveMilestone", path: P, milestone, date };
  };
  const front = (...lines: string[]) => ["---", "project: p", "milestones:", ...lines, "---", "- [ ] a 2026-03-01"].join("\r\n");
  it("changes only the characters of the date", async () => {
    for (const line of ["  - {date: 2026-03-01, name: A 2026-03-01} # 2026-03-01", "  - {name: 2026-03-01, date: '2026-03-01'}"]) {
      writes = 0;
      const before = front(line, "  - name: B", '    date:  "2026-03-02"  # 2026-03-02');
      const name = line.includes("A") ? "A 2026-03-01" : "2026-03-01";
      expect(await run(before, () => move(name))).toBe(before.replace("date: 2026-03-01", "date: 2026-04-01").replace("'2026-03-01'", "'2026-04-01'"));
      writes = 0;
      expect(await run(before, () => move("B"))).toBe(before.replace('"2026-03-02"', '"2026-04-01"'));
    }
  });
  it("finds a milestone that moved, and never takes another one with the same date", async () => {
    const [a, b] = [["  - name: A", "    date: 2026-03-01"], ["  - name: B", "    date: 2026-03-01"]] as const;
    files[P] = front(...a, ...b);
    const intent = move("A");
    files[P] = front(...b, ...a);
    expect(await writer.dispatch(intent)).toEqual({ ok: true, changed: true });
    expect(files[P]).toBe(front(...b, a[0], "    date: 2026-04-01"));
    for (const text of [front(...b), front("  - name: A", "    date: 2026-03-05"), front("", ...a, ...a), "project:: p"]) {
      files[P] = text;
      expect(await writer.dispatch(intent)).toEqual({ ok: false, reason: "The milestone changed in the note, so nothing was written. Try again." });
      expect(files[P]).toBe(text);
    }
  });
});

describe("rescheduling", () => {
  it("reports the shift, and is one write and one step to undo", async () => {
    const before = "- [ ] a 🆔 a 🔚 2026-03-05\r\n\r\ntext\r\n- [ ] b 🆔 b ⛔ a 🛫 2026-03-06\r\n- [ ] c ⛔ b [end:: 2026-03-08]\r\n";
    files[P] = before;
    for (const intent of [
      { type: "edit", task: ref("a"), fields: { end: "2026-03-07" } }, { type: "shiftTask", task: ref("a"), days: 2 },
    ] satisfies Intent[]) {
      writes = 0;
      expect(await writer.dispatch(intent)).toEqual({ ok: true, changed: true, shifted: { count: 2, days: 2 } });
      expect(writes).toBe(1);
      expect(files[P]).toBe(before.replace("03-08", "03-10").replace("03-06", "03-08").replace("03-05", "03-07"));
      expect(await writer.undo()).toEqual({ ok: true, changed: true });
      expect(files[P]).toBe(before);
    }
  });
});

describe("undo", () => {
  it("reverts edits newest first and reports an empty stack", async () => {
    files[P] = "- [ ] a";
    await writer.dispatch({ type: "setStatus", task: ref("a"), status: "in-progress" });
    await writer.dispatch({ type: "edit", task: ref("a"), fields: { progress: 5 } });
    await writer.undo();
    expect(files[P]).toBe("- [/] a");
    await writer.undo();
    expect(files[P]).toBe("- [ ] a");
    expect((await writer.undo()).ok).toBe(false);
  });
  it("keeps later typing elsewhere in the note", async () => {
    files[P] = "- [ ] a\n- [ ] b";
    await writer.dispatch({ type: "deleteTask", task: ref("a") });
    files[P] = `intro\n\n${files[P]} typed`;
    expect((await writer.undo()).ok).toBe(false);
    files[P] = "- [ ] a\n- [ ] b\n- [ ] c";
    await writer.dispatch({ type: "setStatus", task: ref("a"), status: "in-progress" });
    files[P] = `intro\n\n${files[P]} typed`;
    expect((await writer.undo()).ok).toBe(true);
    expect(files[P]).toBe("intro\n\n- [ ] a\n- [ ] b\n- [ ] c typed");
  });
  it("runs overlapping edits one after the other", async () => {
    files[P] = "- [ ] a\n- [ ] b";
    await Promise.all([
      writer.dispatch({ type: "setStatus", task: ref("a"), status: "in-progress" }),
      writer.dispatch({ type: "setStatus", task: ref("b"), status: "in-progress" }),
    ]);
    expect(files[P]).toBe("- [/] a\n- [/] b");
  });
});

describe("random restructuring", () => {
  it("never loses, duplicates or changes a line, and always undoes exactly", async () => {
    const start = "project:: p\r\n\r\n## A\r\n- [ ] a\r\n\ttext a\r\n\t- [ ] b\r\n\t\t- [ ] c\r\n\t\t\ttext c\r\n\t- [ ] d\r\n- [ ] e\r\n\t- [ ] f\r\n\r\n- [ ] g\r\n## B\r\n- [ ] h\r\n- [ ] i";
    const content = (text = "") => text.split("\n").map((line) => line.trim()).sort();
    const history = [start];
    files[P] = start;
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 400; i++) {
      const task = ref("abcdefghi"[next(9)] ?? "a");
      const intents: Intent[] = [
        { type: "indent", task }, { type: "outdent", task }, { type: "reorder", task, direction: "up" }, { type: "reorder", task, direction: "down" },
      ];
      const result = await writer.dispatch(intents[next(4)] as Intent);
      if (result.ok && result.changed) history.push(files[P] ?? "");
      expect(content(files[P])).toEqual(content(start));
    }
    expect(history.length).toBeGreaterThan(100);
    for (const text of history.slice(-90, -1).reverse()) {
      expect((await writer.undo()).ok).toBe(true);
      expect(files[P]).toBe(text);
    }
  });
});

describe("roll-ups with nested parents", () => {
  it("keeps a nested parent's own dates when its subtasks have none, and passes them on", async () => {
    const { withRollups } = await import("../src/writer/apply");
    const text = "- [ ] top\n  - [ ] mid 🛫 2026-03-02 🔚 2026-03-05\n    - [ ] leaf\n";
    const after = withRollups(text, { syntax: DEFAULT_SYNTAX, today: "2026-03-01", writeRollups: true }).split("\n");
    expect(after[0]).toContain("🛫 2026-03-02 🔚 2026-03-05");
    expect(after[1]).toContain("🛫 2026-03-02 🔚 2026-03-05");
  });
});
