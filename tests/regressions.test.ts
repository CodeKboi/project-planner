import { beforeEach, describe, expect, it } from "vitest";
import { convertHeader, insertionLine, parseLine, parseNote, parseProjectMeta } from "../src/lib/parser";
import { fieldsToEmoji, serializeLine, setFields } from "../src/lib/serializer";
import { byteLength, companionName } from "../src/lib/companion";
import { addDays, shiftDate } from "../src/lib/dates";
import { DEFAULT_SETTINGS, readSettings } from "../src/settings/settings";
import { resizedFields } from "../src/views/gantt/drag";
import { buildTree } from "../src/lib/tree";
import { DEFAULT_SYNTAX, type Intent, type Project, type TaskRef } from "../src/lib/types";
import { filledTasks } from "../src/store/ProjectIndex";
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
    expect(after[N]).toBe("---\nproject: n\nparent_project: a\n---\n\nAbout\n\n- [ ] Cut\n");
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
    const raw = setFields("- [ ] a [due:: 2026-03-10]", { people: ["Ana [HR]", "Bo"] }, { ...DEFAULT_SYNTAX, defaultStyle: "dataview" });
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

describe("converting old project notes", () => {
  it("makes properties of the fields and leaves the rest", () => {
    expect(convertHeader("project:: tea\nproject_color:: #4a9\n\n## A\n- [ ] x\n")).toBe('---\nproject: tea\nproject_color: "#4a9"\n---\n\n## A\n- [ ] x\n');
    expect(convertHeader("# Tea\nproject:: tea\ntext")).toBe("---\nproject: tea\n---\n\n# Tea\ntext");
    expect(convertHeader("---\ntags: [a]\n---\nproject:: tea\nparent_project:: b\n\n- [ ] x")).toBe("---\nproject: tea\nparent_project: b\ntags: [a]\n---\n\n- [ ] x");
    expect(convertHeader("project:: tea\r\n- [ ] x\r\n")).toBe("---\r\nproject: tea\r\n---\r\n\r\n- [ ] x\r\n");
    expect(convertHeader("project:: tea")).toBe("---\nproject: tea\n---\n");
    expect(convertHeader("project:: tea\nproject:: two\nproject_name:: 7: a")).toBe('---\nproject: tea\nproject_name: "7: a"\n---\n\nproject:: two');
  });
  it("results in a project, and only touches notes that are none yet", () => {
    expect(parseProjectMeta(convertHeader("project:: tea\nproject_name:: A \"b\"\n") ?? "")).toMatchObject({ id: "tea" });
    for (const text of ["text", "project:: Not Valid", "---\nproject: a\n---\nproject:: a", "- [ ] x\nproject:: late", "```\nproject:: code\n```", "project::"]) expect(convertHeader(text)).toBeNull();
  });
  it("can be undone", async () => {
    const after = await run({ [A]: "project:: tea\n\n- [ ] x" }, () => ({ type: "convertProject", path: A }));
    expect(after[A]).toBe("---\nproject: tea\n---\n\n- [ ] x");
  });
});

describe("where a block is inserted", () => {
  const after = (text: string, line: number) => text.split("\n")[insertionLine(text, line)];
  it("is below what it would break", () => {
    expect(after("- [ ] a\n\n    - [ ] b\n    - [ ] c\n\nend", 0)).toBe("    - [ ] c");
    expect(after("- [ ] a\n- [ ] b\n    text\n\nend", 0)).toBe("    text");
    expect(after("---\nproject: p\n---\n- [ ] a", 1)).toBe("- [ ] a");
    expect(after("---\nproject: p\n---\n\n- [ ] a", 1)).toBe("---");
    expect(insertionLine("---\nproject: p\n---\n\n- [ ] a", 1)).toBe(2);
    expect(insertionLine("```\ncode\n\nmore\n```\n\nend", 1)).toBe(4);
    expect(after("one\ntwo\n\nend", 0)).toBe("two");
    expect(insertionLine("one\n\nend", 1)).toBe(1);
    expect(insertionLine("", 0)).toBe(0);
  });
});

describe("dates at the edges", () => {
  it("stay readable", () => {
    expect(addDays("9999-12-30", 5)).toBe("9999-12-31");
    expect(addDays("0001-01-02", -5)).toBe("0001-01-01");
    expect(shiftDate("9999-12-30", 1e5, false)).toBe("9999-12-31");
  });
  it("are both written if they were the wrong way round", () => {
    const bar = { guessed: undefined } as unknown as Parameters<typeof resizedFields>[0];
    const dates = { start: "2026-03-01", end: "2026-03-04" };
    expect(resizedFields(bar, "end", dates)).toEqual({ end: dates.end });
    expect(resizedFields(bar, "end", dates, true)).toEqual(dates);
  });
});

describe("names", () => {
  it("of people that have nothing to write remove the field", () => {
    expect(setFields("- [ ] a 👤 Ann", { people: ["🎉"] }, DEFAULT_SYNTAX)).toBe("- [ ] a");
    expect(setFields("- [ ] a", { people: ["🎉"] }, DEFAULT_SYNTAX)).toBe("- [ ] a");
  });
  it("of companion notes fit the file system, without half characters", () => {
    const name = companionName("🎉".repeat(200));
    expect(byteLength(name)).toBeLessThanOrEqual(240);
    expect(name).toBe("🎉".repeat(60));
    expect(companionName("Run `npm test`")).toBe("Run npm test");
  });
});

describe("saved settings", () => {
  it("fall back one by one where they are damaged", () => {
    for (const saved of [null, undefined, "x", [], { board: null, presets: {}, syntax: 3 }]) expect(readSettings(saved)).toEqual(DEFAULT_SETTINGS);
    const mixed = readSettings({
      autocomplete: "sometimes", autocompleteMinChars: "2", newer: 1, board: { groupBy: "nothing", cardFields: ["due", "nope"], allLevels: true },
      syntax: { statusChars: { todo: "x", done: "x" }, stampDates: false }, activity: { "a.md": { h: "2026-03-01" }, "b.md": 3 }, presets: [{ name: "A", filter: {} }, 7],
    });
    expect(mixed).toMatchObject({
      autocomplete: "auto", autocompleteMinChars: 3, newer: 1, board: { groupBy: "status", cardFields: ["due"], allLevels: true, weekStart: 1 },
      syntax: { statusChars: DEFAULT_SYNTAX.statusChars, stampDates: false }, activity: { "a.md": { h: "2026-03-01" } }, presets: [{ name: "A" }],
    });
    expect(DEFAULT_SETTINGS.activity).toEqual({});
    expect(readSettings({}).activity).not.toBe(DEFAULT_SETTINGS.activity);
  });
});

describe("two boxes on one line", () => {
  it("are one task, however Obsidian reports them", () => {
    const text = "- [ ] - [ ] Order paint\n    - [ ] sub";
    const items = [{ line: 0, parent: -0, task: " " }, { line: 0, parent: 0, task: " " }, { line: 1, parent: 0, task: " " }];
    for (const list of [items, undefined]) expect(parseNote(text, list).tasks.map(({ line, nestedUnder }) => [line, nestedUnder])).toEqual([[0, null], [1, 0]]);
  });
});

describe("a date that is none", () => {
  const read = (raw: string) => {
    const { title = "", invalid = [] } = parseLine(raw) ?? {};
    return [title, ...invalid];
  };
  it("is flagged among the fields, and stays text elsewhere", () => {
    expect(read("- [ ] Give 40% off 📅 dfdf")).toEqual(["Give 40% off", "due"]);
    expect(read("- [ ] a 🛫 soon 🔚 later #x\r")).toEqual(["a #x", "start", "end"]);
    expect(read("- [ ] 📅 party planning")).toEqual(["📅 party planning"]);
    expect(read("- [ ] a ✅ yes")).toEqual(["a ✅ yes"]);
    expect(read("- [ ] a 📅")).toEqual(["a 📅"]);
    expect(setFields("- [ ] a 📅 dfdf ^b", { due: "2026-03-01" }, DEFAULT_SYNTAX)).toBe("- [ ] a 📅 2026-03-01 ^b");
  });
});

describe("Dataview fields as emoji", () => {
  const convert = (raw: string) => fieldsToEmoji(raw, DEFAULT_SYNTAX);
  it("read the same afterwards", () => {
    expect(convert("- [ ] Tent [due:: 2027-01-23] [priority:: high] #x ^b")).toBe("- [ ] Tent 📅 2027-01-23 ⏫ #x ^b");
    expect(convert("- [ ] A [id:: a] (dependsOn:: b, c) [hours:: 4] [starred:: true]\r")).toBe("- [ ] A 🆔 a ⛔ b,c ⏱️ 4h ⭐\r");
    expect(parseLine(convert("- [ ] A [people:: Ana, Ravi] and more"))).toMatchObject({ title: "A and more", fields: { people: ["Ana", "Ravi"] } });
  });
  it("leaves what can't be written that way, and other plugins' fields", () => {
    for (const raw of ["- [ ] A [people:: Ana (HR)]", "- [ ] A [due:: soon]", "- [ ] A [cost:: 5]", "- [ ] A 📅 2027-01-01", "text [due:: 2027-01-01]"]) expect(convert(raw)).toBe(raw);
  });
  it("can be undone", async () => {
    const after = await run({ [A]: "---\nproject: a\n---\n- [ ] a [due:: 2027-01-23]\ntext [due:: 2027-01-23]\n" }, () => ({ type: "fieldsToEmoji", path: A }));
    expect(after[A]).toBe("---\nproject: a\n---\n- [ ] a 📅 2027-01-23\ntext [due:: 2027-01-23]\n");
  });
});

describe("progress of 100", () => {
  const set = (progress: number, more = {}) => (): Intent => ({ type: "edit", task: ref("a"), fields: { progress }, ...more });
  it("completes the task, and its parent with the last one", async () => {
    expect((await run({ [A]: "- [/] a 📊 40" }, set(100)))[A]).toBe("- [x] a 📊 100 ✅ 2026-03-10");
    expect((await run({ [A]: "- [ ] p\n\t- [ ] a" }, set(100)))[A]).toBe("- [x] p ✅ 2026-03-10\n\t- [x] a ✅ 2026-03-10 📊 100");
  });
  it("doesn't for less, or against a status that is chosen as well", async () => {
    expect((await run({ [A]: "- [/] a 📊 40" }, set(99)))[A]).toBe("- [/] a 📊 99");
    expect((await run({ [A]: "- [ ] a 📊 40" }, set(100, { status: "in-progress" })))[A]).toBe("- [/] a 📊 100");
    expect((await run({ [A]: "- [-] a 📊 40" }, set(100)))[A]).toBe("- [-] a 📊 100");
  });
  it("counts when typed, but not for a task that was reopened", () => {
    const project = (text: string): Project => {
      const note = parseNote(text);
      return { path: A, meta: { id: "a" }, name: "a", note, tree: buildTree(note.tasks), subProjects: new Map() };
    };
    const filled = (before: string, after: string) => filledTasks(project(before), project(after)).map(({ parsed }) => parsed.title);
    expect(filled("- [ ] a 📊 40\n- [ ] b", "- [ ] a 📊 100\n- [ ] b 📊 100")).toEqual(["a", "b"]);
    expect(filled("- [x] a 📊 100", "- [ ] a 📊 100")).toEqual([]);
    expect(filled("- [ ] a 📊 100", "- [ ] a 📊 100 📅 2026-03-01")).toEqual([]);
    expect(filled("- [ ] b", "- [ ] a 📊 100\n- [ ] b")).toEqual([]);
  });
});

it("reads properties with a comment behind them", () => {
  const meta = (value: string) => parseProjectMeta(`---\nproject: a # mine\nproject_name: ${value}\n---\n`);
  expect(meta("Tea # green")).toMatchObject({ id: "a", name: "Tea" });
  expect(meta('"Tea # green" # x')).toMatchObject({ name: "Tea # green" });
  expect(meta("#4a9")).toMatchObject({ name: "#4a9" });
  expect(meta("C#4 plan")).toMatchObject({ name: "C#4 plan" });
});
