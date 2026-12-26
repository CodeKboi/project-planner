import { describe, expect, it } from "vitest";
import { addDays, daysBetween, isWorkingDay, shiftDate } from "../src/lib/dates";
import { parseNote } from "../src/lib/parser";
import { buildTree } from "../src/lib/tree";
import type { Project } from "../src/lib/types";
import { type ActivityLog, changedOn, trackActivity } from "../src/store/activity";

const FRIDAY = "2026-03-06";

describe("shifting dates", () => {
  it("counts calendar days across months and leap days", () => {
    expect(shiftDate("2028-02-28", 2, false)).toBe("2028-03-01");
    expect(daysBetween("2028-03-01", "2028-02-28", false)).toBe(-2);
  });
  it("skips weekends with working days on", () => {
    expect(shiftDate(FRIDAY, 2, true)).toBe("2026-03-10");
    expect(shiftDate("2026-03-10", -2, true)).toBe(FRIDAY);
    expect(shiftDate("2026-03-07", 1, true)).toBe("2026-03-09");
    expect(shiftDate("2026-03-07", 0, true)).toBe("2026-03-07");
  });
  it("counts back to the same working day, from any day", () => {
    for (let from = 0; from < 7; from++) {
      for (let to = -15; to < 15; to++) {
        const [a, b] = [addDays(FRIDAY, from), addDays(FRIDAY, to)];
        if (a !== b && isWorkingDay(b)) expect(shiftDate(a, daysBetween(a, b, true), true), `${a} to ${b}`).toBe(b);
      }
    }
  });
});

describe("activity", () => {
  function project(...lines: string[]): Project {
    const note = parseNote(["project:: p", ...lines].join("\n"));
    return { path: "p.md", meta: { id: "p" }, name: "P", note, tree: buildTree(note.tasks), subProjects: new Map() };
  }
  it("keeps the day a line in progress was first seen, until it changes", () => {
    const log: ActivityLog = {};
    const first = project("- [/] a", "- [ ] b");
    expect(trackActivity(log, "p.md", first, "2026-03-01")).toBe(true);
    expect(trackActivity(log, "p.md", project("- [ ] new", "    - [/] a"), "2026-03-05")).toBe(false);
    const [a, b] = first.tree.roots;
    if (!a || !b) throw new Error("no tasks");
    expect([changedOn(log, "p.md", a), changedOn(log, "p.md", b)]).toEqual(["2026-03-01", undefined]);

    const changed = project("- [/] a 📊 20");
    expect(trackActivity(log, "p.md", changed, "2026-03-06")).toBe(true);
    expect(Object.values(log["p.md"] ?? {})).toEqual(["2026-03-06"]);
    expect(trackActivity(log, "p.md", undefined, "2026-03-07")).toBe(true);
    expect(log).toEqual({});
  });
});
