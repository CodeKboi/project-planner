import { describe, expect, it } from "vitest";
import { buildGantt } from "../src/lib/gantt";
import type { Bar, GanttOptions, GanttRow, TaskRow } from "../src/lib/ganttTypes";
import { parseNote, parseProjectMeta } from "../src/lib/parser";
import { buildTree } from "../src/lib/tree";
import type { Project } from "../src/lib/types";
import { canReorder, gapAt, moveDays, resize, resizedFields, shiftDates } from "../src/views/gantt/drag";
import { drawChart, type DrawOptions, milestoneLabels, type Palette, type Rgb } from "../src/views/gantt/drawing";
import { barShapes, box, linkShape } from "../src/views/gantt/geometry";
import { barName, shortRange, signedDays, spokenRange } from "../src/views/gantt/labels";
import { dayOf, drawnSpan, extentFor, firstDay, fitPx, headerCells, isoOf, tierOf, weekends, ZOOM_PX } from "../src/views/gantt/scale";
import { defaultState, isSaved, readState, saveRow } from "../src/views/gantt/state";

const TODAY = "2026-03-04";
const project = (text: string): Project => {
  const note = parseNote(text);
  const meta = parseProjectMeta(text) ?? { id: "p" };
  return { path: "a.md", meta, name: "a", note, tree: buildTree(note.tasks), subProjects: new Map() };
};
const options: GanttOptions = {
  groupBy: "project",
  showDone: true,
  showCancelled: true,
  toggled: new Set(),
  visibleDepth: 4,
  today: TODAY,
  workingDays: false,
  stalledAfter: 7,
  changedOn: () => undefined,
  uidOf: (_, node) => `t${node.task.line}`,
  projectAt: () => undefined,
};
const chartOf = (text: string) => buildGantt([project(text)], options);
const find = (rows: readonly GanttRow[], title: string): TaskRow => {
  const row = rows.find((other): other is TaskRow => other.kind === "task" && other.node.task.parsed.title === title);
  if (!row) throw new Error(`no row ${title}`);
  return row;
};
const bar = (more: Partial<Bar> = {}): Bar => ({ kind: "own", start: "2026-03-02", end: "2026-03-05", guessed: null, progress: 0, late: false, ...more });

describe("time scale", () => {
  it("converts dates both ways", () => {
    expect(isoOf(dayOf("2026-03-04"))).toBe("2026-03-04");
    expect(isoOf(dayOf("0206-01-01"))).toBe("0206-01-01");
  });
  it("has a header for every zoom level", () => {
    expect(Object.entries(ZOOM_PX).every(([zoom, px]) => tierOf(px) === zoom)).toBe(true);
    const span = { start: dayOf("2026-02-25"), end: dayOf("2026-03-10") };
    const week = headerCells(span, "week", 1, "en-GB");
    expect(week.top.map(({ label }) => label)).toEqual(["February 2026", "March 2026"]);
    expect(week.bottom.map(({ start, label }) => [isoOf(start), label])).toEqual([
      ["2026-02-23", "23 Feb"],
      ["2026-03-02", "2 Mar"],
      ["2026-03-09", "9 Mar"],
    ]);
    expect(isoOf(headerCells(span, "week", 0, "en").bottom[0]?.start ?? 0)).toBe("2026-02-22");
    expect(headerCells(span, "day", 1, "en").bottom[0]?.label).toBe("25");
    expect(headerCells(span, "quarter", 1, "en").bottom.map(({ label }) => label)).toEqual(["Q1"]);
  });
  it("finds the weekends", () => {
    const list = weekends({ start: dayOf("2026-03-01"), end: dayOf("2026-03-09") });
    expect(list.map(({ start, end }) => [isoOf(start), isoOf(end)])).toEqual([
      ["2026-02-28", "2026-03-02"],
      ["2026-03-07", "2026-03-09"],
    ]);
  });
  it("doesn't draw centuries for a mistyped year", () => {
    const span = drawnSpan({ start: "0206-01-01", end: "9999-12-31" }, TODAY);
    if (!span) throw new Error("no span");
    expect(span.end - span.start).toBeLessThan(41 * 366);
    expect(extentFor(span, TODAY, 36, 1000).start).toBeLessThan(span.start);
  });
  it("fits a span and starts at a sensible date", () => {
    const span = { start: dayOf("2026-01-01"), end: dayOf("2026-07-01") };
    expect((span.end - span.start) * fitPx(span, 800)).toBeLessThanOrEqual(800);
    const now = dayOf(TODAY);
    expect(firstDay(span, TODAY, 60)).toBe(now - 15);
    expect(firstDay({ start: now - 400, end: now - 300 }, TODAY, 60)).toBeLessThan(now - 399);
    expect(firstDay({ start: now + 10, end: now + 20 }, TODAY, 60)).toBeLessThan(now);
    expect(firstDay({ start: now + 200, end: now + 220 }, TODAY, 60)).toBeGreaterThan(now + 190);
  });
});

describe("dragging bars", () => {
  it("moves by calendar or working days", () => {
    // Monday to Thursday, dragged over a weekend.
    expect(moveDays(bar(), 7, false)).toBe(7);
    expect(moveDays(bar(), 7, true)).toBe(5);
    expect(shiftDates(bar(), 5, true)).toEqual({ start: "2026-03-09", end: "2026-03-12" });
    // To a Saturday is no further than Friday.
    expect(moveDays(bar({ start: "2026-03-06" }), 1, true)).toBe(0);
  });
  it("stops an edge at the other one", () => {
    expect(resize(bar(), "start", 20, false)).toEqual({ start: "2026-03-05", end: "2026-03-05" });
    expect(resize(bar(), "end", -20, false)).toEqual({ start: "2026-03-02", end: "2026-03-02" });
  });
  it("keeps edges off the weekend with working days", () => {
    expect(resize(bar(), "end", 3, true).end).toBe("2026-03-06");
    expect(resize(bar({ end: "2026-03-20" }), "start", 5, true).start).toBe("2026-03-09");
  });
  it("writes the guessed side along", () => {
    const dates = { start: "2026-03-02", end: "2026-03-06" };
    expect(resizedFields(bar(), "end", dates)).toEqual({ end: "2026-03-06" });
    expect(resizedFields(bar({ guessed: "start" }), "end", dates)).toEqual(dates);
    expect(resizedFields(bar({ guessed: "end" }), "end", dates)).toEqual({ end: "2026-03-06" });
  });
});

describe("dragging rows", () => {
  const { rows } = chartOf("project:: p\n## A\n- [ ] One\n    - [ ] Sub\n    - [ ] Sub two\n- [ ] Two\n- [ ] Three\n## B\n- [ ] Other");
  it("only offers places between siblings", () => {
    const three = find(rows, "Three");
    expect(gapAt(rows, three, 0)).toMatchObject({ position: "before", beside: find(rows, "One") });
    // Within the subtasks of the first, the nearest place is after all of them.
    const gap = gapAt(rows, three, rows.indexOf(find(rows, "Sub two")) + 0.8);
    expect(gap).toMatchObject({ position: "after", beside: find(rows, "One"), index: rows.indexOf(find(rows, "Two")) });
  });
  it("does nothing where the row already is", () => {
    const two = find(rows, "Two");
    expect(gapAt(rows, two, rows.indexOf(two) + 0.4)).toBeNull();
    expect(gapAt(rows, two, rows.indexOf(two) + 1)).toBeNull();
    expect(gapAt(rows, find(rows, "Three"), 99)).toBeNull();
  });
  it("can't move a task that is alone", () => {
    expect(canReorder(rows, find(rows, "Other"))).toBe(false);
    expect(canReorder(rows, find(rows, "Sub"))).toBe(true);
  });
});

describe("names", () => {
  it("says what a bar shows", () => {
    const { rows } = chartOf("project:: p\n- [ ] Weld the [[Frame|frame]] 🛫 2026-03-09 🔚 2026-03-11 📅 2026-03-10 📊 20\n- [ ] Later 🛫 2027-03-09");
    const weld = find(rows, "Weld the [[Frame|frame]]");
    expect(barName(weld, weld.bar ?? bar(), TODAY, "en-GB")).toBe("Weld the frame, 9 to 11 March, 20%, late, due 10 March");
    const next = find(rows, "Later");
    expect(barName(next, next.bar ?? bar(), TODAY, "en-GB")).toBe("Later, 9 March 2027, end not set");
  });
  it("writes ranges and lengths", () => {
    expect(shortRange(bar(), TODAY, "en-GB").replace(/\s/g, "")).toBe("2–5Mar");
    expect(spokenRange(bar({ end: "2026-04-01" }), TODAY, "en-GB")).toBe("2 March to 1 April");
    expect([signedDays(1, false), signedDays(-3, true), signedDays(0, false)]).toEqual(["+1 day", "−3 working days", "0 days"]);
  });
});

describe("shapes", () => {
  it("fills to the progress", () => {
    expect(barShapes(bar({ progress: 50 }), false, 0, 100, 30).map(({ tone }) => tone)).toEqual(["soft", "solid"]);
    expect(barShapes(bar({ kind: "suggested" }), false, 0, 100, 30).map(({ tone }) => tone)).toEqual(["outline"]);
    expect(barShapes(bar(), true, 0, 100, 30)[1]?.d).not.toBe(barShapes(bar(), false, 0, 100, 30)[0]?.d);
  });
  it("never gives numbers that can't be drawn", () => {
    for (const width of [0, 0.4, 3, 1e6]) expect(box(-5, 6, width, 17, 4)).not.toMatch(/NaN|Infinity|--/);
    expect(linkShape(100, 15, 100, 45, 30).line).not.toMatch(/NaN|--/);
  });
  it("leaves out names of milestones without room", () => {
    const milestones = [
      { name: "Second", date: "2026-03-02", line: 0, raw: "" },
      { name: "First", date: "2026-03-01", line: 1, raw: "" },
    ];
    const placed = milestoneLabels(milestones, (date) => dayOf(date) * 5, (text) => text.length * 7);
    expect(placed.map(({ index, label }) => [index, label])).toEqual([[1, ""], [0, "Second"]]);
  });
});

describe("export", () => {
  const grey: Rgb = [128, 128, 128];
  const palette: Palette = { background: grey, text: grey, muted: grey, faint: grey, line: grey, band: grey, red: [255, 0, 0], accent: grey, project: () => grey };
  const { rows, links } = chartOf("project:: p\n- [ ] One 🆔 one 🛫 2026-03-02 🔚 2026-03-06\n- [ ] Two ⛔ one 🛫 2026-03-05 🔚 2026-03-06\n- [ ] Three 🛫 0206-01-01 🔚 9999-01-01");
  const draw = (more: Partial<DrawOptions> = {}) =>
    drawChart({
      rows, from: 0, to: rows.length, links, span: { start: dayOf("2026-03-01"), end: dayOf("2026-03-11") }, px: 14, listWidth: 200, row: 28,
      fontSize: 13, weekStart: 1, locale: "en", today: TODAY, palette, measure: (text) => text.length * 7, ...more,
    });
  it("draws the rows and marks conflicts", () => {
    const { width, height, items } = draw();
    expect([width, height]).toEqual([340, 48 + 4 * 28]);
    expect(items.flatMap((item) => (item.kind === "text" ? [item.text] : []))).toEqual(expect.arrayContaining(["a", "One", "Two", "Three"]));
    expect(items.some((item) => item.kind === "path" && item.stroke === "rgb(255,0,0)")).toBe(true);
    // A mistyped year must not lead to coordinates a canvas can't handle.
    const numbers = items.flatMap((item) => (item.kind === "path" ? (item.d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number) : []));
    expect(Math.max(...numbers.map(Math.abs))).toBeLessThan(2000);
  });
  it("draws a page of the rows", () => {
    const { height, items } = draw({ from: 2, to: 3 });
    expect(height).toBe(48 + 28);
    const texts = items.flatMap((item) => (item.kind === "text" ? [item.text] : []));
    expect(texts).toContain("Two");
    expect(texts).not.toContain("One");
  });
});

describe("saved state", () => {
  const fallback = defaultState("week");
  it("keeps what is usable", () => {
    expect(readState(null, fallback)).toEqual(fallback);
    expect(readState({ projects: ["a", 1, "a"], zoom: "year", groupBy: "tag", showDone: 0, toggled: [{ group: "x" }, 5], listWidth: 9999 }, fallback)).toEqual({
      ...fallback, projects: ["a"], groupBy: "tag", toggled: [{ group: "x" }], listWidth: 600,
    });
  });
  it("finds collapsed rows again after lines were added", () => {
    const saved = saveRow(find(chartOf("project:: p\n- [ ] One\n    - [ ] Sub").rows, "One"));
    const { rows } = chartOf("project:: p\n- [ ] New\n- [ ] One\n    - [ ] Sub");
    expect(rows.filter((row) => isSaved(saved, row))).toEqual([find(rows, "One")]);
    const twice = chartOf("project:: p\n- [ ] New\n- [ ] One\n- [ ] One").rows;
    expect(twice.filter((row) => isSaved(saved, row))).toEqual([]);
  });
});
