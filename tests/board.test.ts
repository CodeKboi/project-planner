import { describe, expect, it } from "vitest";
import { buildBoard, dropOn, newTaskIn } from "../src/lib/board";
import type { BoardContext, BoardFilter, Card, Drop } from "../src/lib/boardTypes";
import { addDays } from "../src/lib/dates";
import { parseNote } from "../src/lib/parser";
import { setFields, setStatus } from "../src/lib/serializer";
import { buildTree } from "../src/lib/tree";
import { DEFAULT_SYNTAX, type Project } from "../src/lib/types";

/** A Wednesday; the week ends on Sunday the 8th, or Saturday the 7th. */
const TODAY = "2026-03-04";
const context: BoardContext = { today: TODAY, weekStart: 1 };

function project(id: string, ...lines: string[]): Project {
  const note = parseNote([`project:: ${id}`, ...lines].join("\n"));
  const meta = { id, color: `${id}-color` };
  return { path: `${id}.md`, meta, name: id.toUpperCase(), note, tree: buildTree(note.tasks), subProjects: new Map() };
}
function filter(change: Partial<BoardFilter> = {}): BoardFilter {
  return {
    groupBy: "status", laneBy: null, projects: [], search: "", tags: [], withoutTags: [], tagColumns: [],
    showDone: true, showCancelled: false, starredOnly: false, sort: "manual", allLevels: false, ...change,
  };
}

const title = ({ node }: Card) => node.task.parsed.title;
/** Column label → titles, over all lanes. */
function columns(projects: Project[], f: BoardFilter, c = context): Record<string, string[]> {
  const board = buildBoard(projects, f, c);
  return Object.fromEntries(
    board.columns.map((column, i) => [column.label, board.lanes.flatMap((lane) => lane.cells[i]?.cards.map(title) ?? [])]),
  );
}
const titles = (projects: Project[], f: BoardFilter) => Object.values(columns(projects, f)).flat();

interface Place {
  column: string;
  lane: string | null;
}
/** Every cell, by keys, that shows the card with this title. */
function places(projects: Project[], f: BoardFilter, name: string, c = context): (Place & { card: Card })[] {
  return buildBoard(projects, f, c).lanes.flatMap(({ group, cells }) =>
    cells.flatMap(({ column, cards }) =>
      cards.filter((card) => title(card).startsWith(name)).map((card) => ({ column: column.key, lane: group?.key ?? null, card })),
    ),
  );
}
/** Drags the first task's card to a cell. `from` picks the copy. */
function drag(projects: Project[], f: BoardFilter, name: string, column: string, lane?: string, from?: string, c = context) {
  const found = places(projects, f, name, c).find((place) => !from || place.column === from);
  if (!found) throw new Error(`no card ${name}`);
  const to = { column, lane: lane ?? found.lane };
  return dropOn(found.card, found, to, projects, f, c);
}
/** The line after the drop's change, without the move. */
function applied(raw: string, drop: Drop | null): string {
  const { status, fields, tag } = drop?.change ?? {};
  let line = raw;
  if (status) line = setStatus(line, status, DEFAULT_SYNTAX, TODAY);
  if (fields) line = setFields(line, fields, DEFAULT_SYNTAX);
  if (tag?.from) line = line.replace(tag.from, tag.to ?? "").trimEnd();
  else if (tag?.to) line += ` ${tag.to}`;
  return line;
}
/** Drops a lone task, applies the change and returns the columns it is in afterwards. */
function landsIn(raw: string, f: BoardFilter, column: string, from?: string, c = context): string[] {
  const after = applied(raw, drag([project("p", raw)], f, "T", column, undefined, from, c));
  return places([project("p", after)], f, "T", c).map((place) => place.column);
}

describe("columns", () => {
  it("status hides finished columns with their cards", () => {
    const p = [project("p", "- [ ] A", "- [/] B", "- [x] C", "- [-] D", "- [?] E")];
    expect(columns(p, filter())).toEqual({ "To do": ["A", "E"], "In progress": ["B"], Done: ["C"] });
    expect(columns(p, filter({ showDone: false, showCancelled: true }))).toEqual({
      "To do": ["A", "E"], "In progress": ["B"], Cancelled: ["D"],
    });
  });
  it("priority and due are always complete", () => {
    expect(Object.keys(columns([], filter({ groupBy: "priority" })))).toEqual(["Highest", "High", "Medium", "Low", "Lowest", "None"]);
    const due = buildBoard([], filter({ groupBy: "due" }), context).columns;
    expect(due.map((c) => c.label)).toEqual(["Overdue", "Today", "This week", "Next week", "Later", "No date"]);
    expect(due.filter((c) => !c.droppable).map((c) => c.label)).toEqual(["Overdue"]);
  });
  it("project has one per filtered project, with its colour", () => {
    const ps = [project("a", "- [ ] A"), project("b"), project("c", "- [ ] C")];
    expect(columns(ps, filter({ groupBy: "project" }))).toEqual({ A: ["A"], B: [], C: ["C"] });
    expect(buildBoard(ps, filter({ groupBy: "project", projects: ["b"] }), context).columns).toEqual([
      { key: "b.md", label: "B", color: "b-color", droppable: true },
    ]);
  });
  it("section follows the note, and merges titles of several projects", () => {
    const a = project("a", "# Plan", "- [ ] A", "# Empty", "# Build", "- [ ] B");
    const b = project("b", "# Build", "- [ ] C", "# Ship");
    const none = project("c", "- [ ] D");
    const f = filter({ groupBy: "section" });
    expect(Object.entries(columns([a], f))).toEqual([["No section", []], ["Plan", ["A"]], ["Empty", []], ["Build", ["B"]]]);
    expect(columns([a, b], f)).toEqual({ Plan: ["A"], Empty: [], Build: ["B", "C"], Ship: [] });
    expect(columns([a, none], f)["No section"]).toEqual(["D"]);
  });
  it("person duplicates shared tasks, counted once", () => {
    const p = [project("p", "- [ ] A 👤 Ravi, Ana", "- [ ] B", "- [ ] C 👤 Ravi")];
    const f = filter({ groupBy: "person" });
    expect(Object.entries(columns(p, f))).toEqual([["Unassigned", ["B"]], ["Ana", ["A"]], ["Ravi", ["A", "C"]]]);
    const board = buildBoard(p, f, context);
    expect(board.total).toBe(3);
    const keys = board.lanes.flatMap((lane) => lane.cells.flatMap((cell) => cell.cards.map((card) => card.key)));
    expect(new Set(keys).size).toBe(4);
  });
  it("tag merges case, and a chosen column takes nested tags", () => {
    const p = [project("p", "- [ ] A #Area/garden", "- [ ] B #area #urgent", "- [ ] C", "- [ ] D #AREA")];
    const all = columns(p, filter({ groupBy: "tag" }));
    expect(Object.keys(all)).toEqual(["No tag", "#area", "#Area/garden", "#urgent"]);
    expect(all["#area"]).toHaveLength(3);
    const chosen = columns(p, filter({ groupBy: "tag", tagColumns: ["#urgent", "#area/garden"] }));
    expect(Object.entries(chosen)).toEqual([
      ["No tag", ["C", "D #AREA"]], ["#urgent", ["B #area #urgent"]], ["#area/garden", ["A #Area/garden"]],
    ]);
  });
});

describe("due buckets", () => {
  const f = filter({ groupBy: "due" });
  const bucket = (due: string, c: BoardContext, box = " ") => places([project("p", `- [${box}] T 📅 ${due}`)], f, "T", c)[0]?.column;

  it.each([
    ["Monday weeks", TODAY, 1, "2026-03-08"],
    ["Sunday weeks", TODAY, 0, "2026-03-07"],
    ["last day, Monday weeks", "2026-03-08", 1, "2026-03-08"],
    ["last day, Sunday weeks", "2026-03-07", 0, "2026-03-07"],
    ["first day, Sunday weeks", "2026-03-08", 0, "2026-03-14"],
  ] as const)("%s", (_, today, weekStart, end) => {
    const c = { today, weekStart };
    expect(bucket(addDays(today, -1), c)).toBe("overdue");
    expect(bucket(today, c)).toBe("today");
    if (end > today) {
      expect(bucket(addDays(today, 1), c)).toBe("this-week");
      expect(bucket(end, c)).toBe("this-week");
    }
    expect(bucket(addDays(end, 1), c)).toBe("next-week");
    expect(bucket(addDays(end, 7), c)).toBe("next-week");
    expect(bucket(addDays(end, 8), c)).toBe("later");

    const dates = ["today", "this-week", "next-week", "later"].map(
      (key) => drag([project("p", "- [ ] T")], f, "T", key, undefined, undefined, c)?.change?.fields?.due,
    );
    expect(dates).toEqual([today, end, addDays(end, 7), addDays(end, 14)]);
  });
  it("never calls finished or undated tasks overdue", () => {
    expect(bucket("2026-01-01", context, "x")).toBe("today");
    expect(bucket("2026-02-31", context)).toBe("none");
    const [open] = places([project("p", "- [ ] T 📅 2026-01-01")], f, "T");
    const [done] = places([project("p", "- [x] T 📅 2026-01-01")], f, "T");
    expect([open?.card.overdue, done?.card.overdue]).toEqual([true, false]);
  });
});

describe("filters", () => {
  const p = [
    project("p", "- [ ] Crème brûlée #Area/garden ⭐", "    - [ ] Buy sugar #shop", "        - [x] Find shop", "- [ ] Other"),
  ];
  const first = "Crème brûlée #Area/garden";

  it("shows top-level tasks, or all with a breadcrumb", () => {
    expect(titles(p, filter())).toEqual([first, "Other"]);
    expect(titles(p, filter({ allLevels: true }))).toHaveLength(4);
    expect(places(p, filter({ allLevels: true }), "Find")[0]?.card.breadcrumb).toEqual([first, "Buy sugar #shop"]);
    expect(places(p, filter(), "Crème")[0]?.card.breadcrumb).toEqual([]);
  });
  it("searches all words, ignoring case and accents, in descendants too", () => {
    expect(titles(p, filter({ search: " BRULEE  creme" }))).toEqual([first]);
    expect(titles(p, filter({ search: "sugar" }))).toEqual([first]);
    expect(titles(p, filter({ search: "sugar", allLevels: true }))).toEqual(["Buy sugar #shop"]);
    expect(titles(p, filter({ search: "sugar other" }))).toEqual([]);
  });
  it("includes and excludes tags of the card itself", () => {
    expect(titles(p, filter({ tags: ["#area", "#x"] }))).toEqual([first]);
    expect(titles(p, filter({ tags: ["#are"] }))).toEqual([]);
    expect(titles(p, filter({ tags: ["#shop"] }))).toEqual([]);
    expect(titles(p, filter({ withoutTags: ["#AREA"] }))).toEqual(["Other"]);
    expect(titles(p, filter({ starredOnly: true }))).toEqual([first]);
  });
  it("marks open cards that wait on something", () => {
    const deps = [project("p", "- [ ] A 🆔 a", "- [ ] B ⛔ a", "- [x] C ⛔ a")];
    expect(["A", "B", "C"].map((name) => places(deps, filter(), name)[0]?.card.blocked)).toEqual([false, true, false]);
  });
});

describe("order", () => {
  it("sorts with missing values last and ties by line", () => {
    const p = [
      project("p", "- [ ] A", "- [ ] B 📅 2026-05-01 ⏬", "- [ ] C 📅 2026-04-01 🔺", "- [ ] D 📅 2026-05-01", "    - [ ] sub 🛫 2026-01-01", "- [ ] E 🛫 2026-02-01 🔺"),
    ];
    const order = (sort: BoardFilter["sort"]) => titles(p, filter({ sort })).join("");
    expect(order("manual")).toBe("ABCDE");
    expect(order("due")).toBe("CBDAE");
    expect(order("priority")).toBe("CEBAD");
    expect(order("start")).toBe("DEABC");
  });
  it("allows reordering among siblings only", () => {
    const can = (ps: Project[], change: Partial<BoardFilter> = {}) =>
      buildBoard(ps, filter(change), context).lanes[0]?.cells[0]?.reorderable;
    const flat = project("a", "# One", "- [ ] A", "- [ ] B");
    expect(can([flat])).toBe(true);
    expect(can([flat], { sort: "due" })).toBe(false);
    expect(can([flat], { groupBy: "person" })).toBe(false);
    expect(can([flat], { laneBy: "tag" })).toBe(false);
    expect(can([flat, project("b", "- [ ] C")])).toBe(false);
    expect(can([project("a", "- [ ] A", "# One", "- [ ] B")])).toBe(false);
    expect(can([project("a", "# One", "- [ ] A", "# One", "- [ ] B")])).toBe(false);
    expect(can([project("a", "- [ ] A", "    - [ ] B")], { allLevels: true })).toBe(false);
  });
});

describe("dropping", () => {
  it("lands in the target column and leaves nothing to do there", () => {
    const line = "- [ ] T #a 📅 2026-01-01 👤 Ravi";
    const cases: [Partial<BoardFilter>, string[]][] = [
      [{ groupBy: "status", showCancelled: true }, ["todo", "in-progress", "done", "cancelled"]],
      [{ groupBy: "due" }, ["today", "this-week", "next-week", "later", "none"]],
      [{ groupBy: "priority" }, ["highest", "high", "medium", "low", "lowest", "none"]],
      [{ groupBy: "person" }, ["person:Ravi", "none"]],
      [{ groupBy: "tag", tagColumns: ["#a", "#b"] }, ["tag:#a", "tag:#b", "none"]],
    ];
    for (const [change, keys] of cases) {
      const f = filter(change);
      for (const key of keys) {
        expect(landsIn(line, f, key)).toEqual([key]);
        const after = applied(line, drag([project("p", line)], f, "T", key));
        expect(drag([project("p", after)], f, "T", key)).toBeNull();
      }
    }
  });
  it("refuses overdue and unknown or hidden columns", () => {
    const p = [project("p", "- [ ] T")];
    expect(drag(p, filter({ groupBy: "due" }), "T", "overdue")).toBeNull();
    expect(drag(p, filter(), "T", "cancelled")).toBeNull();
    expect(drag(p, filter({ laneBy: "due" }), "T", "done", "overdue")).toBeNull();
  });
  it("replaces only the dragged person", () => {
    const p = [project("p", "- [ ] T 👤 Ravi, Bo", "- [ ] U 👤 Ana", "- [ ] V")];
    const f = filter({ groupBy: "person" });
    const people = (name: string, to: string, from?: string) => drag(p, f, name, to, undefined, from)?.change?.fields?.people;
    expect(people("T", "person:Ana", "person:Ravi")).toEqual(["Ana", "Bo"]);
    expect(people("T", "person:Bo", "person:Ravi")).toEqual(["Bo"]);
    expect(people("T", "none", "person:Ravi")).toBeNull();
    expect(people("V", "person:Ana")).toEqual(["Ana"]);
  });
  it("swaps the tag as it is written", () => {
    const f = filter({ groupBy: "tag", tagColumns: ["#area", "#urgent", "#area/garden"] });
    const tag = (line: string, to: string, from: string) => drag([project("p", line)], f, "T", to, undefined, from)?.change?.tag;
    expect(tag("- [ ] T #Area/shed #x", "tag:#urgent", "tag:#area")).toEqual({ from: "#Area/shed", to: "#urgent" });
    expect(tag("- [ ] T #x", "tag:#urgent", "none")).toEqual({ to: "#urgent" });
    expect(tag("- [ ] T #Area", "none", "tag:#area")).toEqual({ from: "#Area" });
    expect(tag("- [ ] T #area #urgent", "tag:#urgent", "tag:#area")).toEqual({ from: "#area" });
    expect(tag("- [ ] T #area/garden", "tag:#area", "tag:#area/garden")).toEqual({ from: "#area/garden", to: "#area" });
    expect(tag("- [ ] T #area/garden", "tag:#area/garden", "tag:#area")).toBeUndefined();
  });
  it("moves between projects and sections", () => {
    const a = project("a", "- [ ] R", "# Plan", "- [ ] T", "# Own", "- [ ] U");
    const b = project("b", "# Plan", "# Other");
    const byProject = filter({ groupBy: "project" });
    expect(drag([a, b], byProject, "T", "b.md")).toEqual({ move: { path: "b.md", section: "Plan" } });
    expect(drag([a, b], byProject, "U", "b.md")).toEqual({ move: { path: "b.md" } });
    expect(drag([a, b], byProject, "R", "b.md")).toEqual({ move: { path: "b.md" } });
    const bySection = filter({ groupBy: "section" });
    expect(drag([a, b], bySection, "T", "section:Own")).toEqual({ move: { path: "a.md", section: "Own" } });
    expect(drag([a, b], bySection, "T", "none")).toEqual({ move: { path: "a.md", section: null } });
    expect(drag([a, b], bySection, "T", "section:Other")).toBeNull();
    const both = filter({ groupBy: "project", laneBy: "section" });
    expect(drag([a, b], both, "T", "b.md", "section:Other")).toEqual({ move: { path: "b.md", section: "Other" } });
    expect(drag([a, b], both, "U", "b.md")).toBeNull();
  });
});

describe("lanes", () => {
  const ps = [project("a", "- [ ] T 📅 2026-01-01"), project("b", "- [x] D 📅 2026-01-01")];
  it("makes a row per group, and ignores the column's own grouping", () => {
    const board = buildBoard(ps, filter({ laneBy: "project" }), context);
    expect(board.lanes.map((lane) => [lane.group?.label, lane.cells.map((cell) => cell.cards.length)])).toEqual([
      ["A", [1, 0, 0]], ["B", [0, 0, 1]],
    ]);
    expect(buildBoard(ps, filter({ laneBy: "status" }), context).lanes.map((lane) => lane.group)).toEqual([null]);
  });
  it("combines both changes into one drop", () => {
    expect(drag(ps, filter({ laneBy: "project" }), "T", "done", "b.md")).toEqual({
      change: { status: "done" }, move: { path: "b.md" },
    });
    const f = filter({ laneBy: "priority", groupBy: "due" });
    expect(drag(ps, f, "T", "today", "high")).toEqual({ change: { fields: { due: TODAY, priority: "high" } } });
  });
  it("judges the date by the new status", () => {
    const f = filter({ groupBy: "due", laneBy: "status" });
    expect(drag(ps, f, "T", "overdue", "done")).toEqual({ change: { status: "done" } });
    expect(drag(ps, f, "D", "today", "todo")).toEqual({ change: { status: "todo", fields: { due: TODAY } } });
  });
});

describe("newTaskIn", () => {
  const a = project("a", "# Plan", "- [ ] A #urgent 👤 Ana");
  const b = project("b", "- [ ] B");
  const make = (f: Partial<BoardFilter>, column: string, lane: string | null = null, ps = [a, b], text = "New") =>
    newTaskIn(text, { column, lane }, ps, filter(f), context);

  it("fills in the column's and the lane's values", () => {
    expect(make({ laneBy: "priority" }, "in-progress", "high")).toEqual({
      task: { text: "New", status: "in-progress", fields: { priority: "high" } }, destination: {},
    });
    expect(make({ groupBy: "due", laneBy: "person" }, "this-week", "person:Ana").task.fields).toEqual({ due: "2026-03-08", people: ["Ana"] });
    expect(make({ groupBy: "due" }, "overdue").task).toEqual({ text: "New" });
    expect(make({ groupBy: "tag" }, "tag:#urgent").task.text).toBe("New #urgent");
    expect(make({ groupBy: "tag" }, "tag:#urgent", null, [a, b], "#Urgent new").task.text).toBe("#Urgent new");
  });
  it("knows the destination as far as the board implies it", () => {
    expect(make({ groupBy: "project" }, "b.md").destination).toEqual({ path: "b.md" });
    expect(make({ projects: ["a"] }, "todo").destination).toEqual({ path: "a.md" });
    expect(make({ groupBy: "section" }, "section:Plan").destination).toEqual({ section: "Plan" });
    expect(make({ groupBy: "section" }, "none", null, [a]).destination).toEqual({ path: "a.md", section: null });
    expect(make({ groupBy: "section", laneBy: "project" }, "section:Plan", "b.md").destination).toEqual({ path: "b.md" });
  });
});

it("builds 2,000 cards quickly", () => {
  const lines = Array.from({ length: 100 }, (_, i) =>
    `${i % 10 ? "    " : ""}- [ ] Task ${i} #tag${i % 7} 🆔 t${i} 👤 P${i % 5}, Q 📅 2026-03-${String((i % 28) + 1).padStart(2, "0")}${i % 10 === 1 && i > 10 ? ` ⛔ t${i - 10}` : ""}`,
  );
  const ps = Array.from({ length: 20 }, (_, i) => project(`p${i}`, ...lines));
  const f = filter({ groupBy: "tag", laneBy: "person", allLevels: true, search: "task", sort: "due" });
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    expect(buildBoard(ps, f, context).total).toBe(2000);
    return performance.now() - start;
  });
  expect(Math.min(...times)).toBeLessThan(50);
});
