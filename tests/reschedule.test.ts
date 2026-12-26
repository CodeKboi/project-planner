import { describe, expect, it } from "vitest";
import { addDays, shiftDate } from "../src/lib/dates";
import { parseNote } from "../src/lib/parser";
import { shiftBy } from "../src/lib/reschedule";
import { DEFAULT_SYNTAX, type FieldEdits, type Intent, type TaskChange, type TaskRef } from "../src/lib/types";
import { EditError, runIntent, shiftAfterTyping, type LocalIntent, type WriteContext } from "../src/writer/apply";

const P = "p.md";
const CONTEXT: WriteContext = { syntax: DEFAULT_SYNTAX, today: "2026-03-01", writeRollups: false };
const WORKING = { ...CONTEXT, workingDays: true };
const ROLLUPS = { ...CONTEXT, writeRollups: true };

function refIn(text: string, title: string): TaskRef {
  const task = parseNote(text).tasks.find((t) => t.parsed.title === title);
  if (!task) throw new Error(`no task ${title}`);
  return { path: P, line: task.line, raw: task.parsed.raw, id: task.parsed.fields.id };
}
/** March dates as two digits: `s02 e05 d06 w01` for start, end, due and scheduled. */
const note = (...lines: string[]) =>
  lines.join("\n").replace(/\b([sedw])(\d\d)\b/g, (_, key: string, day: string) => `${{ s: "🛫", e: "🔚", d: "📅", w: "⏳" }[key] ?? ""} 2026-03-${day}`);
const edit = (text: string, title: string, fields: FieldEdits, context = CONTEXT, rest: TaskChange = {}) =>
  runIntent(text, { type: "edit", task: refIn(text, title), fields, ...rest }, context);
const shift = (text: string, title: string, days: number, context = CONTEXT) => runIntent(text, { type: "shiftTask", task: refIn(text, title), days }, context);
const mar = (day: number) => `2026-03-${String(day).padStart(2, "0")}`;

describe("changing an end date", () => {
  it("gives the spec's example", () => {
    const before = note(
      "- [ ] Draw up the frame 🆔 frame s02 e05",
      "- [ ] Weld the frame 🆔 weld ⛔ frame,site s09 e11 d11",
      "- [ ] Paint the frame ⛔ weld s12 e13",
      "- [x] Measure the site 🆔 site ⛔ frame 🔚 2026-02-20 ✅ 2026-02-20",
    );
    expect(edit(before, "Draw up the frame", { end: mar(7) })).toEqual({
      text: note(
        "- [ ] Draw up the frame 🆔 frame s02 e07",
        "- [ ] Weld the frame 🆔 weld ⛔ frame,site s11 e13 d11",
        "- [ ] Paint the frame ⛔ weld s14 e15",
        "- [x] Measure the site 🆔 site ⛔ frame 🔚 2026-02-20 ✅ 2026-02-20",
      ),
      shifted: { count: 2, days: 2 },
    });
  });
  it("shifts nothing when only the start moves (rule 1)", () => {
    const before = note("- [ ] a 🆔 a s02 e05", "- [ ] b ⛔ a s06 e07");
    expect(edit(before, "a", { start: mar(3) })).toEqual({ text: before.replace(mar(2), mar(3)) });
  });
  it("pulls dependents earlier, scheduled dates too (rules 3 and 4)", () => {
    expect(edit(note("- [ ] a 🆔 a e10", "- [ ] b ⛔ a w11 s12 e13 d13"), "a", { end: mar(7) }))
      .toEqual({ text: note("- [ ] a 🆔 a e07", "- [ ] b ⛔ a w08 s09 e10 d13"), shifted: { count: 1, days: -3 } });
  });
  it("uses the due date as the end of a task without one", () => {
    expect(edit(note("- [ ] a 🆔 a d05", "- [ ] b ⛔ a s06"), "a", { due: mar(6) }).text).toBe(note("- [ ] a 🆔 a d06", "- [ ] b ⛔ a s07"));
    const both = note("- [ ] a 🆔 a e05 d05", "- [ ] b ⛔ a s06");
    expect(edit(both, "a", { due: mar(9) }).shifted).toBeUndefined();
  });
  it("shifts nothing if there was no end, or is none after, or it can't be read", () => {
    const rest = "- [ ] b ⛔ a s06 e07";
    for (const [own, fields] of [["", { end: mar(9) }], ["e05", { end: null }], ["s02", { end: mar(9) }], ["🔚 2026-02-31 d05", { end: mar(9) }]] as const) {
      const result = edit(note(`- [ ] a 🆔 a ${own}`, rest), "a", fields);
      expect(result.shifted).toBeUndefined();
      expect(result.text).toContain(note(rest));
    }
  });
  it("leaves done, cancelled and undated tasks alone, but goes on behind them (rule 5)", () => {
    const before = note(
      "- [ ] a 🆔 a e05", "- [x] b 🆔 b ⛔ a s06 e07", "- [-] c 🆔 c ⛔ a s06 e07", "- [ ] u 🆔 u ⛔ a", "- [ ] due only 🆔 o ⛔ a d09",
      "- [ ] after b ⛔ b s08", "- [ ] after c ⛔ c s08", "- [ ] after u ⛔ u s08", "- [ ] after due ⛔ o s08", "- [ ] unrelated s08",
    );
    const { text, shifted } = edit(before, "a", { end: mar(6) });
    expect(text).toBe(before.replace("a 🆔 a 🔚 2026-03-05", "a 🆔 a 🔚 2026-03-06").replace(/(after .*)08/g, "$109"));
    expect(shifted).toEqual({ count: 4, days: 1 });
  });
  it("never shifts for changes of status or dependencies", () => {
    const before = note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e05", "\t- [ ] b e09", "- [ ] c ⛔ p s10");
    expect(edit(before, "b", {}, CONTEXT, { status: "cancelled" }).shifted).toBeUndefined();
    expect(runIntent(before, { type: "setStatus", task: refIn(before, "b"), status: "cancelled" }, CONTEXT).shifted).toBeUndefined();
    expect(edit(before, "a", { dependsOn: null, parent: null }).shifted).toBeUndefined();
    // Only the part of the parent's change that comes from the date counts.
    expect(edit(before, "b", { end: mar(10) }, CONTEXT, { status: "cancelled" }).shifted).toBeUndefined();
  });
  it("also works for a move to another section of the note, but not to another note", () => {
    const before = note("## A", "- [ ] a 🆔 a e05", "", "## B", "- [ ] b ⛔ a s06");
    const intent: LocalIntent = { type: "moveTask", task: refIn(before, "a"), to: { path: P, section: "B" }, change: { fields: { end: mar(6) } } };
    expect(runIntent(before, intent, CONTEXT)).toEqual({ text: note("## A", "", "## B", "- [ ] b ⛔ a s07", "- [ ] a 🆔 a e06"), shifted: { count: 1, days: 1 } });
  });
  it("changes only the date characters, whatever the style, and keeps CRLF", () => {
    const before = "- [ ] a [id:: a] [end:: 2026-03-05]\r\n1. [ ] b  (end:: 2026-03-09) 👤 Ravi [start::2026-03-08 ] ⛔ a 🔚 2026-03-30 🛫 2026-02-31 #x ^id  \r\n";
    expect(edit(before, "a", { end: mar(6) }).text).toBe(
      "- [ ] a [id:: a] [end:: 2026-03-06]\r\n1. [ ] b  (end:: 2026-03-10) 👤 Ravi [start::2026-03-09 ] ⛔ a 🔚 2026-03-30 🛫 2026-02-31 #x ^id  \r\n",
    );
  });
});

describe("hierarchy", () => {
  it("shifts the dependents of a parent by the change of its own rolled-up end", () => {
    const before = note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e05", "\t- [ ] b e07", "- [ ] after a ⛔ a s08", "- [ ] after p ⛔ p s08", "- [ ] both ⛔ p,a s08");
    expect(edit(before, "a", { end: mar(9) })).toEqual({
      text: note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e09", "\t- [ ] b e07", "- [ ] after a ⛔ a s12", "- [ ] after p ⛔ p s10", "- [ ] both ⛔ p,a s12"),
      shifted: { count: 3, days: 4 },
    });
    expect(edit(before, "a", { end: mar(6) }).text).toContain(note("- [ ] after p ⛔ p s08"));
  });
  it("does the same for parents of tasks further down", () => {
    expect(edit(note("- [ ] a 🆔 a e05", "- [ ] p 🆔 p", "\t- [ ] b ⛔ a e07", "\t- [ ] c e08", "- [ ] d ⛔ p s10"), "a", { end: mar(8) }).text)
      .toBe(note("- [ ] a 🆔 a e08", "- [ ] p 🆔 p", "\t- [ ] b ⛔ a e10", "\t- [ ] c e08", "- [ ] d ⛔ p s12"));
  });
  it("moves a dependent parent with its open subtasks and what waits on those", () => {
    expect(edit(note("- [ ] a 🆔 a e05", "- [ ] p ⛔ a s06 e09", "\t- [ ] b 🆔 b s06", "\t- [x] c e07", "- [ ] linked 🌳 q e07", "- [ ] q 🆔 q ⛔ b", "- [ ] d ⛔ b s09"), "a", { end: mar(6) }))
      .toEqual({
        text: note("- [ ] a 🆔 a e06", "- [ ] p ⛔ a s07 e10", "\t- [ ] b 🆔 b s07", "\t- [x] c e07", "- [ ] linked 🌳 q e08", "- [ ] q 🆔 q ⛔ b", "- [ ] d ⛔ b s10"),
        shifted: { count: 4, days: 1 },
      });
  });
  it("treats start and end changing alike as moving the parent, and only the end as resizing it", () => {
    const before = note("- [ ] p 🆔 p s02 e09", "\t- [ ] a 🆔 a s02 e04", "\t- [x] b e03", "- [ ] c ⛔ a s05", "- [ ] d ⛔ p s10");
    expect(edit(before, "p", { start: mar(4), end: mar(11) })).toEqual({
      text: note("- [ ] p 🆔 p s04 e11", "\t- [ ] a 🆔 a s04 e06", "\t- [x] b e03", "- [ ] c ⛔ a s07", "- [ ] d ⛔ p s12"),
      shifted: { count: 2, days: 2 },
    });
    expect(edit(before, "p", { end: mar(11) }).text).toBe(before.replace(mar(9), mar(11)).replace(mar(10), mar(12)));
  });
  it("sees through dates written by roll-ups", () => {
    const before = note("- [ ] p 🆔 p 📊 0 s02 e05", "\t- [ ] a s02 e05", "- [ ] b ⛔ p s06");
    expect(edit(before, "a", { end: mar(7) }, ROLLUPS)).toEqual({
      text: note("- [ ] p 🆔 p 📊 0 s02 e07", "\t- [ ] a s02 e07", "- [ ] b ⛔ p s08"), shifted: { count: 1, days: 2 },
    });
    // Without that setting they are the parent's own, and don't follow.
    expect(edit(before, "a", { end: mar(7) }).shifted).toBeUndefined();
    expect(shift(before, "p", 1, ROLLUPS).text).toBe(note("- [ ] p 🆔 p 📊 0 s03 e06", "\t- [ ] a s03 e06", "- [ ] b ⛔ p s07"));
    // The end goes back to that of the subtask, so nothing has moved.
    expect(edit(before, "p", { end: mar(9) }, ROLLUPS)).toEqual({ text: before });
  });
});

describe("several ways to one task (rule 7)", () => {
  it("shifts once", () => {
    expect(edit(note("- [ ] a 🆔 a e05", "- [ ] b 🆔 b ⛔ a s06", "- [ ] c 🆔 c ⛔ a s06", "- [ ] d ⛔ a,b,c s07"), "a", { end: mar(6) }))
      .toEqual({ text: note("- [ ] a 🆔 a e06", "- [ ] b 🆔 b ⛔ a s07", "- [ ] c 🆔 c ⛔ a s07", "- [ ] d ⛔ a,b,c s08"), shifted: { count: 3, days: 1 } });
  });
  it("uses the larger amount, also backwards and for everything after it", () => {
    const before = note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e10", "\t- [ ] b e07", "- [ ] via p 🆔 v ⛔ p s12", "- [ ] both 🆔 x ⛔ v,a s13", "- [ ] last ⛔ x s14");
    const { text, shifted } = edit(before, "a", { end: mar(5) });
    expect(text).toBe(note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e05", "\t- [ ] b e07", "- [ ] via p 🆔 v ⛔ p s09", "- [ ] both 🆔 x ⛔ v,a s08", "- [ ] last ⛔ x s09"));
    expect(shifted).toEqual({ count: 3, days: -5 });
  });
  it("ends in circles, without moving the edited task again", () => {
    expect(edit(note("- [ ] a 🆔 a ⛔ c e05", "- [ ] b 🆔 b ⛔ a s06", "- [ ] c 🆔 c ⛔ b s07"), "a", { end: mar(6) }).text)
      .toBe(note("- [ ] a 🆔 a ⛔ c e06", "- [ ] b 🆔 b ⛔ a s07", "- [ ] c 🆔 c ⛔ b s08"));
    // Through the hierarchy: a subtask that waits on its own parent.
    expect(edit(note("- [ ] p 🆔 p", "\t- [ ] a e05", "\t- [ ] b ⛔ p e06"), "a", { end: mar(8) }).text)
      .toBe(note("- [ ] p 🆔 p", "\t- [ ] a e08", "\t- [ ] b ⛔ p e08"));
    expect(edit(note("- [ ] a 🆔 a ⛔ a e05"), "a", { end: mar(6) }).shifted).toBeUndefined();
  });
});

describe("working days (rule 6)", () => {
  // 6 March 2026 is a Friday.
  it("moves dependents over the weekend", () => {
    expect(edit(note("- [ ] a 🆔 a e06", "- [ ] b ⛔ a s06 e06"), "a", { end: mar(10) }, WORKING))
      .toEqual({ text: note("- [ ] a 🆔 a e10", "- [ ] b ⛔ a s10 e10"), shifted: { count: 1, days: 2 } });
    expect(edit(note("- [ ] a 🆔 a e10", "- [ ] b ⛔ a s10 e11"), "a", { end: mar(6) }, WORKING).text).toBe(note("- [ ] a 🆔 a e06", "- [ ] b ⛔ a s06 e09"));
  });
  it("ignores a slip into the weekend, and moves dates off it", () => {
    expect(edit(note("- [ ] a 🆔 a e06", "- [ ] b ⛔ a s09"), "a", { end: mar(8) }, WORKING).shifted).toBeUndefined();
    expect(edit(note("- [ ] a 🆔 a e05", "- [ ] b ⛔ a s07 e08"), "a", { end: mar(6) }, WORKING).text).toBe(note("- [ ] a 🆔 a e06", "- [ ] b ⛔ a s09 e09"));
  });
  it("counts a moved bar in working days", () => {
    expect(shift(note("- [ ] a 🆔 a s05 e06", "- [ ] b ⛔ a s09"), "a", 2, WORKING).text).toBe(note("- [ ] a 🆔 a s09 e10", "- [ ] b ⛔ a s11"));
  });
  it("shifts far by the same count as day by day", () => {
    for (let from = 0; from < 7; from++) {
      for (const days of [-37, -11, -6, -5, -1, 0, 1, 4, 5, 6, 10, 23]) {
        for (const working of [true, false]) expect(shiftBy(addDays(mar(1), from), days, working)).toBe(shiftDate(addDays(mar(1), from), days, working));
      }
    }
  });
});

describe("shiftTask", () => {
  it("moves all dates but the due date, and everything downstream", () => {
    expect(shift(note("- [ ] a 🆔 a w01 s02 e05 d06", "- [ ] b ⛔ a s06"), "a", 3)).toEqual({ text: note("- [ ] a 🆔 a w04 s05 e08 d06", "- [ ] b ⛔ a s09"), shifted: { count: 1, days: 3 } });
  });
  it("moves a done task when asked to", () => {
    expect(shift(note("- [x] a e05"), "a", 1)).toEqual({ text: note("- [x] a e06") });
  });
  it("writes an end for a task that ends on its due date", () => {
    expect(shift(note("- [ ] a 🆔 a d05", "- [ ] b ⛔ a s06"), "a", 2).text).toBe(note("- [ ] a 🆔 a d05 e07", "- [ ] b ⛔ a s08"));
    expect(shift(note("- [ ] a s03 d05"), "a", -1).text).toBe(note("- [ ] a s02 d05 e04"));
  });
  it("leaves unreadable dates alone", () => {
    expect(shift(note("- [ ] a s03 🔚 2026-02-31 d05"), "a", 1).text).toBe(note("- [ ] a s04 🔚 2026-02-31 d05"));
  });
  it("moves the open subtasks once, not counting them", () => {
    const before = note("- [ ] p 🆔 p d20", "\t- [ ] a 🆔 a s02 e03", "\t- [ ] b ⛔ a s04 e05", "\t\t- [ ] c e05", "\t- [x] d e09", "- [ ] x ⛔ p s10", "- [ ] y ⛔ a s10");
    expect(shift(before, "p", 2)).toEqual({
      text: note("- [ ] p 🆔 p d20", "\t- [ ] a 🆔 a s04 e05", "\t- [ ] b ⛔ a s06 e07", "\t\t- [ ] c e07", "\t- [x] d e09", "- [ ] x ⛔ p s10", "- [ ] y ⛔ a s12"),
      shifted: { count: 1, days: 2 },
    });
  });
  it("shifts what waits on it by the change of its end, which may be another or none", () => {
    // Its subtasks end later than it does, or it has no end at all.
    expect(shift(note("- [ ] p 🆔 p", "\t- [ ] a e05", "\t- [x] b e20", "- [ ] c ⛔ p s21"), "p", 3).text)
      .toBe(note("- [ ] p 🆔 p", "\t- [ ] a e08", "\t- [x] b e20", "- [ ] c ⛔ p s21"));
    expect(shift(note("- [ ] a 🆔 a s02", "- [ ] b ⛔ a s09"), "a", 2).text).toBe(note("- [ ] a 🆔 a s04", "- [ ] b ⛔ a s09"));
  });
  it("shifts what waits on its parent by the parent's change", () => {
    expect(shift(note("- [ ] p 🆔 p", "\t- [ ] a e05", "\t- [ ] b e07", "- [ ] c ⛔ p s08"), "a", 3).text)
      .toBe(note("- [ ] p 🆔 p", "\t- [ ] a e08", "\t- [ ] b e07", "- [ ] c ⛔ p s09"));
  });
  it("does nothing for 0 days, and refuses a task with nothing to move", () => {
    const before = note("- [ ] a 🆔 a e05", "- [ ] b ⛔ a s06");
    expect(shift(before, "a", 0)).toEqual({ text: before });
    expect(() => shift(note("- [ ] a 🆔 a", "- [ ] b ⛔ a s06"), "a", 1)).toThrow(EditError);
  });
});

describe("rescheduleDependents", () => {
  const run = (text: string, title: string, oldEnd: string, context = CONTEXT) =>
    runIntent(text, { type: "rescheduleDependents", task: refIn(text, title), oldEnd }, context);
  it("applies the difference with the old end to everything downstream only", () => {
    expect(run(note("- [ ] a 🆔 a s02 e07", "- [ ] b 🆔 b ⛔ a s06 e07", "- [ ] c ⛔ b s08"), "a", mar(5)))
      .toEqual({ text: note("- [ ] a 🆔 a s02 e07", "- [ ] b 🆔 b ⛔ a s08 e09", "- [ ] c ⛔ b s10"), shifted: { count: 2, days: 2 } });
  });
  it("covers parents, from above and from below", () => {
    const text = note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e07", "\t- [ ] b e06", "- [ ] c ⛔ p s08", "- [ ] d ⛔ a s08");
    expect(run(text, "a", mar(5)).text).toBe(note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e07", "\t- [ ] b e06", "- [ ] c ⛔ p s09", "- [ ] d ⛔ a s10"));
    expect(run(text, "p", mar(6)).text).toBe(note("- [ ] p 🆔 p", "\t- [ ] a 🆔 a e07", "\t- [ ] b e06", "- [ ] c ⛔ p s09", "- [ ] d ⛔ a s08"));
  });
  it("does nothing for the same end and refuses a task without one", () => {
    const text = note("- [ ] a 🆔 a e07", "- [ ] b ⛔ a s08");
    expect(run(text, "a", mar(7))).toEqual({ text });
    expect(() => run(note("- [ ] a"), "a", mar(7))).toThrow(EditError);
    expect(() => run(note("- [ ] a 🔚 2026-02-31 d05"), "a", mar(7))).toThrow(EditError);
  });
});

describe("acceptDates", () => {
  const accept = (text: string, ...titles: string[]): LocalIntent => ({
    type: "acceptDates", path: P, dates: titles.map((title, i) => ({ task: refIn(text, title), start: mar(2 + i), end: mar(3 + i) })),
  });
  it("writes the dates and shifts nothing", () => {
    const text = note("- [ ] a 🆔 a ⏱️ 8h", "- [ ] b [id:: b]", "- [ ] c ⛔ a s09");
    expect(runIntent(text, accept(text, "a", "b"), CONTEXT))
      .toEqual({ text: note("- [ ] a 🆔 a ⏱️ 8h s02 e03", "- [ ] b [id:: b] [start:: 2026-03-03] [end:: 2026-03-04]", "- [ ] c ⛔ a s09") });
  });
  it("refuses a task that has got a date since", () => {
    const text = note("- [ ] a 🆔 a", "- [ ] b");
    const intent = accept(text, "a", "b");
    for (const date of ["s01", "e01", "d01", "🔚 2026-02-31"]) expect(() => runIntent(note(`- [ ] a 🆔 a ${date}`, "- [ ] b"), intent, CONTEXT)).toThrow(EditError);
  });
});

describe("a date picked while typing", () => {
  it("gives the lines to change along with the typed one", () => {
    const text = note("- [ ] a 🆔 a s02 d05 end sat", "- [ ] b ⛔ a s06 e07", "- [ ] c s06");
    expect(shiftAfterTyping(text, 0, note("- [ ] a 🆔 a s02 d05 e07"), mar(5), CONTEXT))
      .toEqual({ lines: [{ line: 1, before: note("- [ ] b ⛔ a s06 e07"), after: note("- [ ] b ⛔ a s08 e09") }], shifted: { count: 1, days: 2 } });
  });
  it("goes by the end from before the old date was deleted", () => {
    const text = note("- [ ] a 🆔 a 🔚 d09", "- [ ] b ⛔ a s06 e07");
    const typed = note("- [ ] a 🆔 a e07 d09");
    expect(shiftAfterTyping(text, 0, typed, mar(5), CONTEXT).lines).toMatchObject([{ line: 1, after: note("- [ ] b ⛔ a s08 e09") }]);
    expect(shiftAfterTyping(text, 0, typed, undefined, CONTEXT)).toEqual({ lines: [] });
  });
  it("gives none for a new date or another field", () => {
    const rest = "- [ ] b ⛔ a s06 e07";
    for (const [before, after, old] of [["s02 end sat", "s02 e07"], ["e05 due sat", "e05 d07", mar(5)], ["d05 prio", "d05 ⏫", mar(5)]] as const) {
      expect(shiftAfterTyping(note(`- [ ] a 🆔 a ${before}`, rest), 0, note(`- [ ] a 🆔 a ${after}`), old, CONTEXT)).toMatchObject({ lines: [] });
    }
  });
});

describe("speed", () => {
  it.each([["calendar", CONTEXT], ["working", WORKING]])("shifts a chain of 300 tasks quickly (%s days)", (_, context) => {
    const text = Array.from({ length: 300 }, (_, i) => `- [ ] t${i} 🆔 t${i}${i ? ` ⛔ t${i - 1}` : ""} 🛫 ${addDays(mar(1), i)} 🔚 ${addDays(mar(1), i)}`).join("\n");
    const intent: Intent = { type: "shiftTask", task: refIn(text, "t0"), days: 90 };
    const times = Array.from({ length: 6 }, () => {
      const start = performance.now();
      expect(runIntent(text, intent, context).shifted?.count).toBe(299);
      return performance.now() - start;
    });
    // About 14 ms. The limit leaves room for a busy computer, and still catches quadratic work.
    expect(Math.min(...times)).toBeLessThan(200);
  });
});
