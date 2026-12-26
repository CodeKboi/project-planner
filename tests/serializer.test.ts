import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeId } from "../src/lib/ids";
import { parseLine } from "../src/lib/parser";
import { formatField, serializeLine, setFields, setStatus, setTitle } from "../src/lib/serializer";
import { DEFAULT_SYNTAX, type FieldEdits } from "../src/lib/types";
import { mixedLines } from "./lines";

const edit = (raw: string, edits: FieldEdits, opts = DEFAULT_SYNTAX) => setFields(raw, edits, opts);

describe("round trip", () => {
  it("returns 1,000 mixed lines byte for byte", () => {
    const lines = mixedLines(1000);
    for (const raw of lines) {
      const line = parseLine(raw);
      expect(line, raw).not.toBeNull();
      if (line) expect(serializeLine(line)).toBe(raw);
    }
  });
  it("returns every line of the sample notes", () => {
    for (const file of readdirSync("samples"))
      for (const raw of readFileSync(`samples/${file}`, "utf8").split("\n")) {
        const line = parseLine(raw);
        if (line) expect(serializeLine(line)).toBe(raw);
      }
  });
  it("changes nothing when a field is set to the value it already has", () => {
    for (const raw of mixedLines(1000)) {
      const line = parseLine(raw);
      if (line) expect(edit(raw, line.fields)).toBe(raw);
    }
  });
  it("adding then reading a field never disturbs the text or other fields", () => {
    const edits: FieldEdits = { people: ["Zoe Q"], start: "2027-01-01", progress: 55, priority: "low", hours: 2.5, dependsOn: ["zz"] };
    for (const raw of mixedLines(1000)) {
      const before = parseLine(raw);
      const after = parseLine(edit(raw, edits));
      expect(after?.fields, raw).toEqual({ ...before?.fields, ...edits });
      if (!/\d%/.test(raw)) expect(after?.title, raw).toBe(before?.title);
    }
  });
  it("removing every field leaves the text", () => {
    for (const raw of mixedLines(1000)) {
      const before = parseLine(raw);
      // Without its 📊, a line's leftover `40%` rightly becomes the progress again.
      if (!before || / 40%/.test(raw)) continue;
      const none = Object.fromEntries([...Object.keys(before.fields), ...before.invalid].map((k) => [k, null])) as FieldEdits;
      const after = parseLine(edit(raw, none));
      expect(after?.title, raw).toBe(before.title);
      expect(after?.fields, raw).toEqual({});
    }
  });
});

describe("setFields", () => {
  it("replaces only the value", () => {
    expect(edit("- [ ] a  📅 2026-03-06 more ^b", { due: "2026-04-01" })).toBe("- [ ] a  📅 2026-04-01 more ^b");
    expect(edit("- [ ] a [due::2026-03-06 ]", { due: "2026-04-01" })).toBe("- [ ] a [due::2026-04-01 ]");
    expect(edit("- [ ] a 40%", { progress: 60 })).toBe("- [ ] a 60%");
    expect(edit("- [ ] a 📅 2026-02-31", { due: "2026-03-01" })).toBe("- [ ] a 📅 2026-03-01");
    expect(edit("- [ ] a ⏱️ 12h b", { hours: 3 })).toBe("- [ ] a ⏱️ 3h b");
    expect(edit("- [ ] a ⏫ b", { priority: "low" })).toBe("- [ ] a 🔽 b");
  });
  it("adds emoji, or the line's style if that isn't the default, after the last field", () => {
    expect(edit("- [ ] a", { due: "2026-03-06" })).toBe("- [ ] a 📅 2026-03-06");
    expect(edit("- [ ] a ^b", { due: "2026-03-06" })).toBe("- [ ] a 📅 2026-03-06 ^b");
    expect(edit("- [ ] a [id:: x] #t", { due: "2026-03-06" })).toBe("- [ ] a [id:: x] 📅 2026-03-06 #t");
    expect(edit("- [ ] a [id:: x] #t", { due: "2026-03-06" }, { ...DEFAULT_SYNTAX, defaultStyle: "dataview" })).toBe("- [ ] a [id:: x] [due:: 2026-03-06] #t");
    expect(edit("- [ ] a", { due: "2026-03-06" }, { ...DEFAULT_SYNTAX, defaultStyle: "dataview" })).toBe("- [ ] a [due:: 2026-03-06]");
    expect(edit("- [ ] a\r", { due: "2026-03-06" })).toBe("- [ ] a 📅 2026-03-06\r");
  });
  it("never lets a people field swallow the text after it", () => {
    const raw = edit("- [ ] a 📅 2026-03-06 more text", { people: ["Ravi"] });
    expect(parseLine(raw)).toMatchObject({ title: "a more text", fields: { people: ["Ravi"] } });
    expect(parseLine(edit("- [ ] a 👤 Ravi 📅 2026-03-06 more", { due: null }))).toMatchObject({ title: "a more", fields: { people: ["Ravi"] } });
  });
  it("removes a field with one space", () => {
    expect(edit("- [ ] a 📅 2026-03-06 ⏫ b", { due: null })).toBe("- [ ] a ⏫ b");
    expect(edit("- [ ] 📅 2026-03-06 a", { due: null })).toBe("- [ ] a");
    expect(edit("- [ ] a ⭐", { starred: false })).toBe("- [ ] a");
    expect(edit("- [ ] a 👤 Ravi", { people: [] })).toBe("- [ ] a");
  });
  it("edits dependency lists in the form they have", () => {
    expect(edit("- [ ] a ⛔ x", { dependsOn: ["x", "y"] })).toBe("- [ ] a ⛔ x,y");
    expect(edit("- [ ] a ⛔ x ⛔ y", { dependsOn: ["x", "y", "z"] })).toBe("- [ ] a ⛔ x ⛔ y ⛔ z");
    expect(edit("- [ ] a ⛔ x ⛔ y", { dependsOn: ["y"] })).toBe("- [ ] a ⛔ y");
    expect(edit("- [ ] a [dependsOn:: x, y]", { dependsOn: ["y", "z"] })).toBe("- [ ] a [dependsOn:: y, z]");
    expect(edit("- [ ] a", { dependsOn: ["x", "y"] }, { ...DEFAULT_SYNTAX, dependencyFormat: "repeat" })).toBe("- [ ] a ⛔ x ⛔ y");
    expect(edit("- [ ] a", { dependsOn: ["x", "y"] }, { ...DEFAULT_SYNTAX, dependencyFormat: "dataview" })).toBe("- [ ] a [dependsOn:: x, y]");
  });
  it("formats every kind of value", () => {
    expect(formatField("hours", 12, "emoji")).toBe("⏱️ 12h");
    expect(formatField("done", "2026-01-02", "dataview")).toBe("[completion:: 2026-01-02]");
    expect(formatField("starred", true, "emoji")).toBe("⭐");
    expect(formatField("priority", "highest", "dataview")).toBe("[priority:: highest]");
  });
});

describe("setStatus", () => {
  const set = (raw: string, status: Parameters<typeof setStatus>[1], opts = DEFAULT_SYNTAX) => setStatus(raw, status, opts, "2026-03-10");
  it("stamps and clears dates", () => {
    expect(set("- [ ] a", "done")).toBe("- [x] a ✅ 2026-03-10");
    expect(set("- [x] a ✅ 2026-03-10", "todo")).toBe("- [ ] a");
    expect(set("- [x] a [completion:: 2026-03-10]", "cancelled")).toBe("- [-] a ❌ 2026-03-10");
    expect(set("- [ ] a", "done", { ...DEFAULT_SYNTAX, stampDates: false })).toBe("- [x] a");
  });
  it("sets progress to 100 only if there is a progress field", () => {
    expect(set("- [/] a 📊 40", "done")).toBe("- [x] a 📊 100 ✅ 2026-03-10");
  });
  it("leaves an unknown character alone until the status changes", () => {
    expect(set("- [?] a", "todo")).toBe("- [?] a");
    expect(set("- [?] a", "in-progress")).toBe("- [/] a");
  });
});

describe("setTitle", () => {
  it("replaces the text and keeps the fields", () => {
    expect(setTitle("- [ ] a b 📅 2026-03-06 ^x", "c")).toBe("- [ ] c 📅 2026-03-06 ^x");
    expect(setTitle("- [ ] a 📅 2026-03-06 #t", "a new #t")).toBe("- [ ] a new #t 📅 2026-03-06");
    expect(setTitle("- [ ] 📅 2026-03-06", "a")).toBe("- [ ] a 📅 2026-03-06");
    expect(setTitle("- [ ] a", "  ")).toBe("- [ ] a");
    expect(setTitle("- [ ] a", "b\nc")).toBe("- [ ] b c");
    expect(setTitle("- [ ] a  b 📅 2026-03-06", "a b")).toBe("- [ ] a  b 📅 2026-03-06");
  });
});

describe("makeId", () => {
  it("makes short unique slugs", () => {
    expect(makeId("Weld the frame", [])).toBe("weld-frame");
    expect(makeId("Weld the frame", ["weld-frame", "weld-frame-2"])).toBe("weld-frame-3");
    expect(makeId("Café [[Note|alias]] #tag & more", [])).toBe("cafe-alias-more");
    expect(makeId("日本語", ["task"])).toBe("task-2");
  });
});
