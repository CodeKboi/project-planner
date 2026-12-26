import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLine, parseNote, parseProjectMeta } from "../src/lib/parser";
import type { ParsedLine } from "../src/lib/types";

const parse = (raw: string): ParsedLine => {
  const line = parseLine(raw);
  if (!line) throw new Error(`not a task: ${raw}`);
  return line;
};

describe("parseLine", () => {
  it("reads every emoji field", () => {
    const line = parse(
      "- [/] Weld the frame 🆔 weld ⛔ frame,cut 🌳 shed 🛫 2026-03-02 🔚 2026-03-05 📅 2026-03-06 ⏳ 2026-03-03 📊 40 ⏫ ⭐ 👤 Ravi, Ana ⏱️ 12h 🔋 6h ➕ 2026-01-01 ✅ 2026-01-02 ❌ 2026-01-03 #urgent ^abc",
    );
    expect(line.status).toBe("in-progress");
    expect(line.title).toBe("Weld the frame #urgent");
    expect(line.tags).toEqual(["#urgent"]);
    expect(line.fields).toEqual({
      id: "weld", dependsOn: ["frame", "cut"], parent: "shed", start: "2026-03-02", end: "2026-03-05",
      due: "2026-03-06", scheduled: "2026-03-03", progress: 40, priority: "high", starred: true,
      people: ["Ravi", "Ana"], hours: 12, hoursPerDay: 6, created: "2026-01-01", done: "2026-01-02", cancelled: "2026-01-03",
    });
    expect(line.invalid).toEqual([]);
  });

  it("reads every Dataview field", () => {
    const line = parse(
      "- [ ] Weld [id:: weld] [dependsOn:: frame, cut] [parent:: shed] [start:: 2026-03-02] [end:: 2026-03-05] (due:: 2026-03-06) [scheduled:: 2026-03-03] [progress:: 40] [priority:: high] [starred:: true] [people:: Ravi, Ana] [hours:: 12] [hoursPerDay:: 6] [created:: 2026-01-01] [completion:: 2026-01-02] [cancelled:: 2026-01-03]",
    );
    expect(line.title).toBe("Weld");
    expect(line.fields).toMatchObject({ id: "weld", dependsOn: ["frame", "cut"], due: "2026-03-06", done: "2026-01-02", hoursPerDay: 6 });
    expect(Object.keys(line.fields)).toHaveLength(16);
  });

  it.each([[" ", "todo"], ["/", "in-progress"], ["x", "done"], ["X", "done"], ["-", "cancelled"], ["?", "todo"]])(
    "reads [%s] as %s", (char, status) => expect(parse(`- [${char}] a`).status).toBe(status));

  it("rejects lines that are not checkboxes", () => {
    for (const raw of ["- a", "[ ] a", "- [ ](link)", "> - [ ] a", "- [] a", "", "# [ ] a"]) expect(parseLine(raw)).toBeNull();
  });

  it("keeps invalid values and flags them", () => {
    const line = parse("- [ ] a 📅 2026-02-31 [progress:: lots]");
    expect(line.invalid).toEqual(["due", "progress"]);
    expect(line.fields).toEqual({});
  });

  it("clamps progress and reads a trailing bare percentage", () => {
    expect(parse("- [ ] a 📊 140").fields.progress).toBe(100);
    expect(parse("- [ ] a 40% 📅 2026-03-06 #x").fields.progress).toBe(40);
    expect(parse("- [ ] Give 40% off").fields.progress).toBeUndefined();
  });

  it("ignores fields inside code and leaves unknown ones in the text", () => {
    const line = parse("- [ ] See `📅 2026-01-01` [mood:: good] 🔁 every week");
    expect(line.fields).toEqual({});
    expect(line.title).toBe("See `📅 2026-01-01` [mood:: good] 🔁 every week");
  });

  it("does not treat an emoji in prose as a field", () => {
    expect(parse("- [ ] ✅ 3 apples and 📅 planning").fields).toEqual({});
  });

  it("merges repeated dependencies", () => {
    expect(parse("- [ ] a ⛔ b ⛔ c,b").fields.dependsOn).toEqual(["b", "c"]);
  });
});

describe("parseNote", () => {
  const note = [
    "project:: p", "", "- [ ] root", "", "## One", "- [ ] a", "    - [ ] b", "        text about b", "    - plain", "        - [ ] c", "",
    "- [ ] d", "```", "- [ ] code", "```", "> - [ ] callout", "", "### Two", "1. [ ] e",
  ].join("\n");

  it("finds tasks, sections, nesting and extents", () => {
    const { tasks, sections, indentUnit } = parseNote(note);
    expect(tasks.map((t) => [t.parsed.title, t.nestedUnder, t.section, t.endLine])).toEqual([
      ["root", null, null, 2], ["a", null, "One", 9], ["b", 5, "One", 7], ["c", 5, "One", 9], ["d", null, "One", 11], ["e", null, "Two", 18],
    ]);
    expect(tasks[2]?.description).toBe("text about b");
    expect(sections.map((s) => s.title)).toEqual(["One", "Two"]);
    expect(indentUnit).toBe("    ");
  });

  it("gives the same result from Obsidian's list items", () => {
    const items = [
      { line: 2, parent: -2, task: " " }, { line: 5, parent: -5, task: " " }, { line: 6, parent: 5, task: " " }, { line: 8, parent: 5 },
      { line: 9, parent: 8, task: " " }, { line: 11, parent: -5, task: " " }, { line: 15, parent: -15, task: " " }, { line: 18, parent: -18, task: " " },
    ];
    expect(parseNote(note, items)).toEqual(parseNote(note));
  });

  it("handles tabs, two-space indents and CRLF", () => {
    expect(parseNote("- [ ] a\n\t- [ ] b").indentUnit).toBe("\t");
    const two = parseNote("- [ ] a\r\n  - [ ] b\r\n- [ ] c\r\n");
    expect(two.indentUnit).toBe("  ");
    expect(two.tasks.map((t) => t.nestedUnder)).toEqual([null, 0, null]);
  });

  it("parses 500 tasks in under 50 ms", () => {
    const text = Array.from({ length: 500 }, (_, i) => `- [ ] Task ${i} 🆔 t${i} 📅 2026-03-06 👤 Ravi`).join("\n");
    parseNote(text);
    // The best of a few runs, so a busy computer does not fail the test.
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      expect(parseNote(text).tasks).toHaveLength(500);
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});

describe("parseProjectMeta", () => {
  it("reads the inline form with optional fields", () => {
    expect(parseProjectMeta("project:: garden-shed\nproject_color:: #4a9\nproject_name:: Shed\nparent_project:: home\nproject_status:: on hold\n")).toEqual({
      id: "garden-shed", color: "#4a9", name: "Shed", parentProject: "home", status: "on hold",
    });
  });
  it("reads the frontmatter form", () => {
    expect(parseProjectMeta(readFileSync("samples/Website relaunch.md", "utf8"))?.id).toBe("website-relaunch");
    expect(parseProjectMeta('---\na: 1\nproject: "x-1"\n---\n')?.id).toBe("x-1");
  });
  it("rejects notes without a valid header", () => {
    expect(parseProjectMeta("project:: Not Valid")).toBeNull();
    expect(parseProjectMeta("- [ ] a\nproject:: late")).toBeNull();
    expect(parseProjectMeta(`${"\n".repeat(10)}project:: too-late`)).toBeNull();
    expect(parseProjectMeta("text project:: inline")).toBeNull();
    expect(parseProjectMeta("```\nproject:: code\n```")).toBeNull();
  });
});
