import { beforeEach, describe, expect, it } from "vitest";
import { parseNote } from "../src/lib/parser";
import { setTag } from "../src/lib/serializer";
import { buildTree } from "../src/lib/tree";
import { DEFAULT_SYNTAX, type Intent, type TaskRef } from "../src/lib/types";
import { linksCutByMove, textLostByMerge } from "../src/writer/transfer";
import { Writer } from "../src/writer/Writer";

let files: Map<string, string>;
let writer: Writer;
let failOn: string | null;
let writeRollups: boolean;
const [A, B, N] = ["a.md", "b.md", "Sub.md"];

beforeEach(() => {
  files = new Map();
  failOn = null;
  writeRollups = false;
  const guard = (path: string) => {
    if (path === failOn) throw new Error("disk full");
  };
  writer = new Writer(
    {
      read: (path) => {
        const text = files.get(path);
        return text === undefined ? Promise.reject(new Error("missing")) : Promise.resolve(text);
      },
      process: async (path, change) => {
        guard(path);
        const text = files.get(path);
        if (text === undefined) throw new Error("missing");
        files.set(path, change(text));
        await Promise.resolve();
      },
      create: async (path, text) => {
        guard(path);
        if (files.has(path)) throw new Error("exists");
        files.set(path, text);
        await Promise.resolve();
      },
      trash: async (path) => {
        guard(path);
        files.delete(path);
        await Promise.resolve();
      },
    },
    () => ({ syntax: DEFAULT_SYNTAX, today: "2026-03-10", writeRollups }),
  );
});

const tasksOf = (path: string) => parseNote(files.get(path) ?? "").tasks;
function ref(title: string, path = A): TaskRef {
  const task = tasksOf(path).find((t) => t.parsed.title === title);
  if (!task) throw new Error(`no task ${title}`);
  return { path, line: task.line, raw: task.parsed.raw, id: task.parsed.fields.id };
}
/** Runs an edit, checks undo restores every file exactly, and leaves the result in place. */
async function run(before: Record<string, string>, makeIntent: () => Intent): Promise<Record<string, string>> {
  files = new Map(Object.entries(before));
  expect(await writer.dispatch(makeIntent())).toEqual({ ok: true, changed: true });
  const after = new Map(files);
  expect(await writer.undo()).toMatchObject({ ok: true });
  expect(Object.fromEntries(files)).toEqual(before);
  files = after;
  return Object.fromEntries(after);
}
async function refused(before: Record<string, string>, makeIntent: () => Intent): Promise<void> {
  files = new Map(Object.entries(before));
  expect((await writer.dispatch(makeIntent())).ok).toBe(false);
  expect(Object.fromEntries(files)).toEqual(before);
}

describe("setTag", () => {
  it("swaps, adds and removes only the tag", () => {
    expect(setTag("- [ ] Fix #a now 📅 2026-03-06 ^x", { from: "#a", to: "#b" })).toBe("- [ ] Fix #b now 📅 2026-03-06 ^x");
    expect(setTag("- [ ] Fix #ab #a", { from: "#a", to: "#c" })).toBe("- [ ] Fix #ab #c");
    expect(setTag("- [ ] Fix 📅 2026-03-06 #a", { from: "#a" })).toBe("- [ ] Fix 📅 2026-03-06");
    expect(setTag("- [ ] Fix 📅 2026-03-06", { to: "#a" })).toBe("- [ ] Fix #a 📅 2026-03-06");
    expect(setTag("- [ ] Fix #a #b", { from: "#a", to: "#b" })).toBe("- [ ] Fix #b");
    expect(setTag("- [ ] Fix #a", { to: "#a" })).toBe("- [ ] Fix #a");
    expect(setTag("- [ ] 📅 2026-03-06", { to: "#a" })).toBe("- [ ] #a 📅 2026-03-06");
  });
});

describe("adding tasks", () => {
  it("adds at the end of the note when no section is given, with a status", async () => {
    const add: Intent = { type: "addTask", path: A, task: { text: "new #t", status: "done" } };
    expect(await run({ [A]: "project:: a\n\n## S\n- [ ] x\n" }, () => add)).toEqual({ [A]: "project:: a\n\n## S\n- [ ] x\n- [x] new #t ✅ 2026-03-10\n" });
  });
});

describe("placeTask", () => {
  const note = "- [ ] a\n\ttext a\n- [ ] b\n- [ ] c\n\t- [ ] d\n- [ ] e";
  const place = (task: string, beside: string, position: "before" | "after"): (() => Intent) => () => ({ type: "placeTask", task: ref(task), beside: ref(beside), position });
  it("puts a subtree beside a sibling", async () => {
    expect(await run({ [A]: note }, place("a", "c", "after"))).toEqual({ [A]: "- [ ] b\n- [ ] c\n\t- [ ] d\n- [ ] a\n\ttext a\n- [ ] e" });
    expect(await run({ [A]: note }, place("e", "a", "before"))).toEqual({ [A]: "- [ ] e\n- [ ] a\n\ttext a\n- [ ] b\n- [ ] c\n\t- [ ] d" });
    expect(await run({ [A]: "- [ ] a\r\n- [ ] b" }, place("a", "b", "after"))).toEqual({ [A]: "- [ ] b\r\n- [ ] a" });
  });
  it("refuses tasks that aren't siblings", async () => {
    await refused({ [A]: note }, place("a", "d", "after"));
    await refused({ [A]: "- [ ] a\n## S\n- [ ] b" }, place("a", "b", "after"));
  });
});

describe("moveTask within a note", () => {
  const move = (title: string, section: string | null, change?: Extract<Intent, { type: "moveTask" }>["change"]): (() => Intent) => () => ({ type: "moveTask", task: ref(title), to: { path: A, section }, change });
  it("moves the subtree under the heading", async () => {
    expect(await run({ [A]: "project:: a\n\n## S\n- [ ] a\n\ttext\n\t- [ ] b\n- [ ] c\n\n## T\n" }, move("a", "T")))
      .toEqual({ [A]: "project:: a\n\n## S\n- [ ] c\n\n## T\n- [ ] a\n\ttext\n\t- [ ] b\n" });
    expect(await run({ [A]: "project:: a\n\n## S\n- [ ] a\n" }, move("a", null))).toEqual({ [A]: "project:: a\n\n- [ ] a\n\n## S\n" });
  });
  it("keeps a nested task's parent with a link", async () => {
    expect(await run({ [A]: "## S\n- [ ] Big frame\n\t- [ ] b\n\t\t- [ ] c\n\n## T\n- [ ] d" }, move("b", "T")))
      .toEqual({ [A]: "## S\n- [ ] Big frame 🆔 big-frame\n\n## T\n- [ ] d\n- [ ] b 🌳 big-frame\n\t- [ ] c" });
  });
  it("applies a change in the same edit, and only the change if the section stays", async () => {
    expect(await run({ [A]: "## S\n- [ ] a\n\n## T\n" }, move("a", "T", { status: "done", fields: { priority: "high" } })))
      .toEqual({ [A]: "## S\n\n## T\n- [x] a ✅ 2026-03-10 ⏫\n" });
    expect(await run({ [A]: "## S\n- [ ] a\n- [ ] b" }, move("a", "S", { tag: { to: "#x" } }))).toEqual({ [A]: "## S\n- [ ] a #x\n- [ ] b" });
  });
});

describe("moveTask to another note", () => {
  const source = [
    "project:: a", "", "## S", "- [ ] pre 🆔 pre", "- [ ] big 🆔 big ⛔ pre", "    text", "    - [ ] kid 🆔 kid", "        - [ ] deep ⛔ kid",
    "- [ ] post ⛔ big,pre", "", "## T", "- [ ] linked 🌳 kid ⛔ pre", "    linked text", "- [ ] other ⛔ kid",
  ].join("\n");
  const move = (): Intent => ({ type: "moveTask", task: ref("big"), to: { path: B, section: "In" } });

  it("takes everything along, in the destination's style, and cuts links both ways", async () => {
    const after = await run({ [A]: source, [B]: "project:: b\r\n\r\n## In\r\n- [ ] x 🆔 kid\r\n\t- [ ] y\r\n" }, move);
    expect(after[A]).toBe("project:: a\n\n## S\n- [ ] pre 🆔 pre\n- [ ] post ⛔ pre\n\n## T\n- [ ] other");
    expect(after[B]).toBe([
      "project:: b", "", "## In", "- [ ] x 🆔 kid", "\t- [ ] y", "- [ ] big 🆔 big", "\ttext", "\t- [ ] kid 🆔 kid-2", "\t\t- [ ] deep ⛔ kid-2", "\t\t- [ ] linked", "\t\t\tlinked text", "",
    ].join("\r\n"));
  });
  it("lists the links it will cut", () => {
    const tree = buildTree(parseNote(source).tasks);
    const node = tree.byId.get("big");
    expect(node && linksCutByMove(node).map(({ task, on }) => `${task.task.parsed.title}>${on.task.parsed.title}`).sort())
      .toEqual(["big>pre", "linked>pre", "other>kid", "post>big"]);
  });
  it("leaves both notes alone if either can't be written", async () => {
    for (const path of [A, B]) {
      failOn = path;
      await refused({ [A]: source, [B]: "project:: b\n\n## In\n" }, move);
    }
    failOn = null;
    await refused({ [A]: source, [B]: "project:: b\n" }, move);
  });
});

describe("sub-projects", () => {
  const note = [
    "project:: a", "", "- [ ] pre 🆔 pre", "- [/] Frame 🆔 frame ⛔ pre 📅 2026-03-10", "  About the frame", "  - [x] cut 🆔 cut", "  - [ ] weld ⛔ cut,pre", "    - [ ] grind",
    "- [ ] post ⛔ frame,cut", "", "## Build", "- [ ] linked 🌳 frame",
  ].join("\n");
  const promote = (): Intent => ({ type: "promote", task: ref("Frame"), newPath: N, projectId: "sub", parentId: "a" });

  it("promotes a subtree and leaves one linked line", async () => {
    const after = await run({ [A]: note }, promote);
    expect(after[A]).toBe("project:: a\n\n- [ ] pre 🆔 pre\n- [/] Frame [[Sub]] 🆔 frame ⛔ pre 📅 2026-03-10\n- [ ] post ⛔ frame\n\n## Build");
    expect(after[N]).toBe("---\nproject: sub\nparent_project: a\n---\n\nAbout the frame\n\n- [x] cut 🆔 cut\n- [ ] weld ⛔ cut\n  - [ ] grind\n- [ ] linked\n");
  });
  it("won't promote over an existing note", async () => {
    await refused({ [A]: note, [N]: "mine" }, promote);
  });
  it("merges back what it promoted", async () => {
    files = new Map([[A, note]]);
    await writer.dispatch(promote());
    const after = await run(Object.fromEntries(files), () => ({ type: "mergeBack", task: ref("Frame [[Sub]]"), subPath: N }));
    expect(after).toEqual({
      [A]: "project:: a\n\n- [ ] pre 🆔 pre\n- [/] Frame 🆔 frame ⛔ pre 📅 2026-03-10\n\tAbout the frame\n\t- [x] cut 🆔 cut\n\t- [ ] weld ⛔ cut\n\t\t- [ ] grind\n\t- [ ] linked\n- [ ] post ⛔ frame\n\n## Build",
    });
  });
  it("renames IDs that clash and says which text is lost", async () => {
    const sub = "project:: sub\nparent_project:: a\n\n## One\nprose\n- [ ] x 🆔 pre\n- [ ] y 🌳 pre\n- [ ] z ⛔ pre\n";
    const after = await run({ [A]: "project:: a\n- [ ] pre 🆔 pre\n- [ ] F [[Sub|the frame]]", [N]: sub }, () => ({ type: "mergeBack", task: ref("F [[Sub|the frame]]"), subPath: N }));
    expect(after[A]).toBe("project:: a\n- [ ] pre 🆔 pre\n- [ ] F\n\t- [ ] x 🆔 pre-2\n\t\t- [ ] y\n\t- [ ] z ⛔ pre-2");
    expect(textLostByMerge(sub)).toEqual(["One", "prose"]);
    expect(textLostByMerge("project:: sub\nparent_project:: a\n\nAbout\n\n- [ ] x\n  text\n")).toEqual([]);
  });
  it("points a note at another parent, in either form", async () => {
    const set: Intent = { type: "setParentProject", path: N, id: "z" };
    expect(await run({ [N]: "---\nproject: s\nparent_project: a\n---\n" }, () => set)).toEqual({ [N]: "---\nproject: s\nparent_project: z\n---\n" });
    expect(await run({ [N]: "---\nproject: s\nparent_project: a\n---\n" }, () => set)).toEqual({ [N]: "---\nproject: s\nparent_project: z\n---\n" });
  });
});

describe("undo of joined edits and roll-ups", () => {
  it("undoes a joined edit together with the one before", async () => {
    files = new Map([[A, "- [ ] a"], [B, "- [ ] b"]]);
    await writer.dispatch({ type: "setStatus", task: ref("a"), status: "done" });
    await writer.dispatch({ type: "setStatus", task: ref("b", B), status: "done" }, { join: true });
    await writer.undo();
    expect(Object.fromEntries(files)).toEqual({ [A]: "- [ ] a", [B]: "- [ ] b" });
    expect((await writer.undo()).ok).toBe(false);
  });
  it("writes roll-ups to parents only when turned on", async () => {
    writeRollups = true;
    const before = "- [ ] a 📊 5\n\t- [ ] b 🛫 2026-03-01 🔚 2026-03-04\n\t- [ ] c 📅 2026-03-08";
    expect(await run({ [A]: before }, () => ({ type: "setStatus", task: ref("b"), status: "done" })))
      .toEqual({ [A]: "- [ ] a 📊 50 🛫 2026-03-01 🔚 2026-03-08\n\t- [x] b 🛫 2026-03-01 🔚 2026-03-04 ✅ 2026-03-10\n\t- [ ] c 📅 2026-03-08" });
  });
});

describe("companion notes", () => {
  const add = (title: string) => (): Intent => ({ type: "addCompanion", task: ref(title), newPath: "Notes/Frame.md", content: "About it\n" });

  it("creates the note and links it after the text, before the fields and the block ID", async () => {
    const after = await run({ [A]: "- [ ] Frame #wood 📅 2026-03-12 ^x1\n\t- [ ] Cut\n" }, add("Frame #wood"));
    expect(after).toEqual({ [A]: "- [ ] Frame #wood [[Frame]] 📅 2026-03-12 ^x1\n\t- [ ] Cut\n", "Notes/Frame.md": "About it\n" });
  });
  it("won't replace an existing note", async () => {
    await refused({ [A]: "- [ ] Frame\n", "Notes/Frame.md": "mine" }, add("Frame"));
  });
});
