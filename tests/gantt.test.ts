import { describe, expect, it } from "vitest";
import { addDays } from "../src/lib/dates";
import { buildGantt } from "../src/lib/gantt";
import type { GanttChart, GanttOptions, TaskRow } from "../src/lib/ganttTypes";
import { parseNote } from "../src/lib/parser";
import { buildTree, projectRollup } from "../src/lib/tree";
import type { Milestone, Project, Rollup } from "../src/lib/types";

/** A Wednesday. */
const TODAY = "2026-03-04";

function named(id: string, lines: string[], linked?: Map<number, Rollup>): Project {
  const note = parseNote([`project:: ${id}`, ...lines].join("\n"));
  const tree = buildTree(note.tasks, linked);
  const subProjects = new Map([...(linked?.keys() ?? [])].map((line) => [line, "sub.md"]));
  return { path: `${id}.md`, meta: { id }, name: id.toUpperCase(), note, tree, subProjects };
}
const project = (...lines: string[]) => named("p", lines);
const milestone = (date: string): Milestone => ({ name: "M", date, line: 0, raw: date });

function chart(projects: Project | Project[], change: Partial<GanttOptions> = {}): GanttChart {
  return buildGantt([projects].flat(), {
    groupBy: "project", showDone: true, showCancelled: true, toggled: new Set(), visibleDepth: 4, today: TODAY,
    workingDays: false, stalledAfter: 7, changedOn: () => undefined, projectAt: () => undefined,
    uidOf: (_, node) => node.task.parsed.title, ...change,
  });
}
const taskRows = (c: GanttChart) => c.rows.filter((row): row is TaskRow => row.kind === "task");
const title = (row: TaskRow) => row.node.task.parsed.title;
function row(c: GanttChart, name: string): TaskRow {
  const found = taskRows(c).find((r) => title(r) === name);
  if (!found) throw new Error(`no row ${name}`);
  return found;
}
/** Rows as an indented outline: `+` for collapsed ones, and groups with their count. */
const outline = (c: GanttChart) =>
  c.rows.map((r) => " ".repeat(r.level) + (r.collapsed ? "+" : "") + (r.kind === "group" ? `[${r.label} ${r.count}]` : title(r)));
/** `kind start..end`, with the days of March as numbers and `?` on the guessed side. */
function bar(c: GanttChart, name: string): string | null {
  const { bar: b } = row(c, name);
  if (!b) return null;
  const day = (date: string) => (date.startsWith("2026-03-") ? String(Number(date.slice(8))) : date);
  const [start, end] = [day(b.start), day(b.end)];
  return `${b.kind} ${start}${b.guessed === "start" ? "?" : ""}..${end}${b.guessed === "end" ? "?" : ""}${b.late ? " late" : ""}`;
}
const suggested = (c: GanttChart) => c.suggestions.map((s) => `${s.node.task.parsed.title} ${s.start.slice(8)}..${s.end.slice(8)}`);
const kinds = (c: GanttChart, name: string) => row(c, name).warnings.map((w) => w.kind);
function arrows(c: GanttChart): string[] {
  const label = (key: string) => taskRows(c).filter((r) => r.key === key).map(title).join();
  return c.links.map((l) => `${label(l.from)}${l.conflict ? " ! " : " → "}${label(l.to)}`).sort();
}

describe("project grouping", () => {
  const p = project("- [ ] Top", "## Design", "- [ ] A", "\t- [ ] A1", "\t\t- [ ] A1x", "## Empty", "## Build", "- [x] B");

  it("has projects, sections and nested tasks", () => {
    expect(outline(chart(p))).toEqual(["[P 5]", "Top", " [Design 3]", "A", " A1", "  A1x", " [Build 1]", "B"]);
    expect(outline(chart(p, { showDone: false }))).not.toContain(" [Build 1]");
  });

  it("carries milestones, and keeps projects without tasks", () => {
    const empty = { ...named("e", []), meta: { id: "e", milestones: [milestone("2026-05-01")] } };
    const c = chart([p, empty]);
    expect(c.rows.at(-1)).toMatchObject({ kind: "group", label: "E", count: 0, project: empty, milestones: [{ name: "M" }] });
    expect(c.rows.find((r) => r.kind === "group" && r.level === 1)).toMatchObject({ section: "Design", project: p, milestones: [] });
  });

  it("collapses groups and tasks through their keys", () => {
    const key = (label: string) => chart(p).rows.find((r) => (r.kind === "group" ? r.label : title(r)) === label)?.key ?? "";
    expect(outline(chart(p, { toggled: new Set([key("P")]) }))).toEqual(["+[P 5]"]);
    expect(outline(chart(p, { toggled: new Set([key("Design"), key("B")]) }))).toEqual(["[P 5]", "Top", " +[Design 3]", " [Build 1]", "B"]);
    expect(outline(chart(p, { toggled: new Set([key("A")]) }))).toContain("+A");
  });

  it("starts collapsed at the visible depth", () => {
    expect(outline(chart(p, { visibleDepth: 1 })).slice(2, 4)).toEqual([" [Design 3]", "+A"]);
    const c = chart(p, { visibleDepth: 2 });
    expect(outline(c).slice(3, 5)).toEqual(["A", " +A1"]);
    expect(outline(chart(p, { visibleDepth: 2, toggled: new Set([row(c, "A1").key]) }))).toContain("  A1x");
  });

  it("keeps keys unique for identical lines and the same IDs in two projects", () => {
    const twice = ["- [ ] Same", "- [ ] Same"];
    const c = chart([named("a", twice), named("b", twice)]);
    expect(new Set(c.rows.map((r) => r.key)).size).toBe(6);
  });
});

describe("filters", () => {
  it("hides finished tasks unless something below them shows", () => {
    const p = project("- [x] A", "\t- [ ] A1", "\t- [x] A2", "- [x] B", "- [-] C", "\t- [-] C1", "- [ ] D", "\t- [x] D1");
    const c = chart(p, { showDone: false, showCancelled: false });
    expect(outline(c)).toEqual(["[P 3]", "A", " A1", "D"]);
    expect(row(c, "D")).toMatchObject({ expandable: false, collapsed: false });
    expect(outline(chart(p, { showDone: false }))).toEqual(["[P 5]", "A", " A1", "C", " C1", "D"]);
  });
});

describe("other groupings", () => {
  it("orders statuses as on the Board, and lets the root decide", () => {
    const p = project("- [x] D", "\t- [ ] D1", "- [/] I", "- [ ] T", "\t- [x] T1");
    expect(outline(chart(p, { groupBy: "status" }))).toEqual(["[To do 2]", "T", " T1", "[In progress 1]", "I", "[Done 2]", "D", " D1"]);
  });

  it("repeats a task per tag, with its own keys", () => {
    const p = project("- [ ] Z #b #A", "\t- [ ] Z1 #sub", "- [ ] Y #a/x", "- [ ] X");
    const c = chart(p, { groupBy: "tag" });
    expect(outline(c)).toEqual([
      "[#A 3]", "Z #b #A", " Z1 #sub", "Y #a/x", "[#a/x 1]", "Y #a/x", "[#b 2]", "Z #b #A", " Z1 #sub", "[No tag 1]", "X",
    ]);
    expect(new Set(c.rows.map((r) => r.key)).size).toBe(c.rows.length);
    expect(c.suggestions).toHaveLength(3);
    const first = row(c, "Z #b #A");
    expect(outline(chart(p, { groupBy: "tag", toggled: new Set([first.key]) })).filter((l) => l.includes("Z1"))).toHaveLength(1);
  });

  it("groups people over projects, without milestones", () => {
    const a = { ...named("a", ["- [ ] A 👤 Ravi, Ana"]), meta: { id: "a", milestones: [milestone("2027-01-01")] } };
    const c = chart([a, named("b", ["- [ ] B", "- [ ] C 👤 Ana"])], { groupBy: "person" });
    expect(outline(c)).toEqual(["[Ana 2]", "A", "C", "[Ravi 1]", "A", "[No person 1]", "B"]);
    expect(c.rows[0]).toMatchObject({ project: null, milestones: [] });
    expect(c.range?.end).toBe(TODAY);
  });
});

describe("bars", () => {
  it("uses the task's own dates and guesses a missing side", () => {
    const c = chart(project(
      "- [ ] Both 🛫 2026-03-02 🔚 2026-03-05", "- [ ] ToDue 🛫 2026-03-02 📅 2026-03-06", "- [ ] Start 🛫 2026-03-02 ⏱️ 20h",
      "- [ ] End 🔚 2026-03-10", "- [ ] Due 📅 2026-03-10 ⏱️ 9h 🔋 3h", "- [x] Done", "- [-] Gone", "- [x] Old 📅 2026-03-01",
    ));
    expect(["Both", "ToDue", "Start", "End", "Due", "Done", "Gone", "Old"].map((n) => bar(c, n))).toEqual([
      "own 2..5", "own 2..6", "own 2..4?", "own 10?..10", "own 8?..10", null, null, "own 1?..1",
    ]);
    expect(row(c, "ToDue").due).toBe("2026-03-06");
  });

  it("counts guessed lengths in working days", () => {
    const c = chart(project("- [ ] A 🛫 2026-03-06 ⏱️ 16h", "- [ ] B 📅 2026-03-09 ⏱️ 16h"), { workingDays: true });
    expect([bar(c, "A"), bar(c, "B")]).toEqual(["own 6..9?", "own 6?..9"]);
  });

  it("spans subtasks, including the sides that were guessed", () => {
    const c = chart(project(
      "- [ ] P", "\t- [x] P1 🛫 2026-03-10 🔚 2026-03-12", "\t- [ ] P2 📅 2026-03-05", "\t- [-] P3 📅 2026-03-30", "\t- [ ] P4",
      "- [ ] Q", "\t- [ ] Q1 📅 2026-03-09 ⏱️ 16h",
    ));
    expect([bar(c, "P"), bar(c, "Q")]).toEqual(["rollup 5..12", "rollup 8?..9"]);
    expect(kinds(c, "P")).toEqual([]);
  });

  it("is late past the due date, unless done", () => {
    const c = chart(project(
      "- [ ] A 🛫 2026-03-05 🔚 2026-03-07 📅 2026-03-06", "- [x] B 🛫 2026-03-05 🔚 2026-03-07 📅 2026-03-06", "- [ ] C 📅 2026-03-06",
      "- [ ] D 📅 2026-03-06", "\t- [ ] D1 🔚 2026-03-08",
    ));
    expect(["A", "B", "C", "D"].map((n) => row(c, n).bar?.late)).toEqual([true, false, false, true]);
  });

  it("draws reversed dates on their span, with a warning", () => {
    const c = chart(project("- [ ] A 🛫 2026-03-09 🔚 2026-03-06", "- [ ] B 🛫 2026-03-09 📅 2026-03-06"));
    expect([bar(c, "A"), bar(c, "B")]).toEqual(["own 6..9", "own 6..9 late"]);
    expect(row(c, "A").warnings).toEqual([{ kind: "dates-reversed", message: "Starts on 2026-03-09, after its end 2026-03-06" }]);
    expect(row(c, "B").warnings[0]?.message).toContain("due date 2026-03-06");
  });

  it("takes progress from the roll-up, up to 100", () => {
    const c = chart(project("- [ ] P", "\t- [x] A", "\t- [ ] B 📅 2026-03-09", "- [ ] C 📊 40", "- [ ] D 📅 2026-03-09"));
    expect(["P", "B", "C", "D"].map((n) => row(c, n).bar?.progress)).toEqual([50, 0, 40, 0]);
  });
});

describe("suggestions", () => {
  it("start today or after the latest blocker, one after the other", () => {
    const c = chart(project(
      "- [ ] C ⛔ b,d", "- [ ] B 🆔 b ⛔ a ⏱️ 17h", "- [ ] A 🆔 a", "- [ ] D 🆔 d 🔚 2026-03-06", "- [ ] E ⛔ old", "- [ ] Old 🆔 old 📅 2026-02-01",
    ));
    expect(suggested(c)).toEqual(["C 08..08", "B 05..07", "A 04..04", "E 04..04"]);
    expect(bar(c, "C")).toBe("suggested 8..8");
  });

  it("don't wait for finished tasks", () => {
    expect(suggested(chart(project("- [x] A 🆔 a 🔚 2026-03-20", "- [ ] B ⛔ a")))).toEqual(["B 04..04"]);
  });

  it("follow guessed ends, and the latest subtask of a blocker", () => {
    const c = chart(project(
      "- [ ] A 🆔 a 🛫 2026-03-05 ⏱️ 16h", "- [ ] B ⛔ a", "- [ ] P 🆔 p", "\t- [ ] P1 🔚 2026-03-08", "\t- [ ] P2 ⛔ b2", "- [ ] B2 🆔 b2 🔚 2026-03-10",
      "- [ ] Q ⛔ p",
    ));
    expect(suggested(c)).toEqual(["B 07..07", "P2 11..11", "Q 12..12"]);
    expect(bar(c, "P")).toBe("rollup 8?..8");
  });

  it("inherit blockers and start no sooner than a dated parent", () => {
    const c = chart(project(
      "- [ ] A 🆔 a 🔚 2026-03-06", "- [ ] P ⛔ a", "\t- [ ] P1", "- [ ] Q 🛫 2026-03-10 🔚 2026-03-20", "\t- [ ] Q1", "\t\t- [ ] Q1x",
    ));
    expect(suggested(c)).toEqual(["P1 07..07", "Q1x 10..10"]);
    expect([bar(c, "P"), bar(c, "Q1"), bar(c, "Q")]).toEqual(["suggested 7..7", "suggested 10..10", "own 10..20"]);
  });

  it("span undated parents, also through finished subtasks", () => {
    const c = chart(project(
      "- [ ] P", "\t- [ ] P1 🆔 1", "\t- [x] P2", "\t\t- [ ] P2x ⛔ 1", "- [ ] R", "\t- [x] R1", "- [ ] S", "\t- [-] S1", "\t\t- [ ] S1x",
    ));
    expect([bar(c, "P"), bar(c, "P2"), bar(c, "R")]).toEqual(["suggested 4..5", null, "suggested 4..4"]);
    expect(suggested(c)).toEqual(["P1 04..04", "P2x 05..05", "R 04..04", "S 04..04", "S1x 04..04"]);
  });

  it("skip weekends when only working days count", () => {
    const p = project("- [ ] A 🆔 a 🔚 2026-03-06", "- [ ] B 🆔 b ⛔ a ⏱️ 40h", "- [ ] C ⛔ b ⏱️ 16h");
    expect(suggested(chart(p, { workingDays: true }))).toEqual(["B 09..13", "C 16..17"]);
    expect(suggested(chart(project("- [ ] A"), { workingDays: true, today: "2026-03-07" }))).toEqual(["A 09..09"]);
  });

  it("divide by the hours per day", () => {
    const c = chart(project("- [ ] A ⏱️ 4.8h 🔋 1.6h", "- [ ] B ⏱️ 8h", "- [ ] C ⏱️ 8.5h", "- [ ] D ⏱️ 8h 🔋 0h"));
    expect(suggested(c)).toEqual(["A 04..06", "B 04..04", "C 04..05", "D 04..04"]);
  });

  it("survive circles, also through the hierarchy", () => {
    const c = chart(project(
      "- [ ] A 🆔 a ⛔ b", "- [ ] B 🆔 b ⛔ a", "- [ ] P 🆔 p ⛔ c", "\t- [ ] C 🆔 c ⛔ p", "- [ ] S ⛔ s 🆔 s",
      "- [ ] X 🆔 x", "\t- [ ] X1 ⛔ y", "- [ ] Y 🆔 y ⛔ x",
    ));
    expect(c.suggestions).toHaveLength(6);
    expect(taskRows(c).every((r) => r.bar?.kind === "suggested")).toBe(true);
  });

  it("survive a chain of 5,000 tasks, and absurd hours and years", () => {
    const chain = Array.from({ length: 5000 }, (_, i) => `- [ ] T${i} 🆔 t${i} ⛔ t${i + 1}`);
    const c = chart(project(...chain));
    expect(c.suggestions[0]?.start).toBe(addDays(TODAY, 4999));
    const odd = chart(project("- [ ] A ⏱️ 99999999h ⛔ b", "- [ ] B 🆔 b 🔚 9999-12-31", "- [ ] C 📅 0001-01-01 ⏱️ 80h"), { workingDays: true });
    expect(odd.rows).toHaveLength(4);
  });

  it("leave the dates of a sub-project's line to its own note", () => {
    const linked = projectRollup(named("s", ["- [ ] S1", "- [x] S2"]).tree);
    const dated = projectRollup(named("s", ["- [ ] S1 🛫 2026-03-10", "- [x] S2 📅 2026-03-05"]).tree);
    if (!linked || !dated) throw new Error("no roll-up");
    const p = named("p", ["- [/] Undated", "- [ ] Dated 🆔 d", "- [ ] After ⛔ d"], new Map([[1, linked], [2, dated]]));
    const c = chart(p, { changedOn: () => "2026-01-01" });
    expect([bar(c, "Undated"), bar(c, "Dated")]).toEqual(["suggested 4..4", "rollup 5..10"]);
    expect(suggested(c)).toEqual(["After 11..11"]);
    expect(row(c, "Undated")).toMatchObject({ bar: { progress: 50 }, warnings: [] });
  });

  it("include tasks in collapsed parents and groups", () => {
    const p = project("- [ ] A", "\t- [ ] A1");
    expect(suggested(chart(p, { toggled: new Set(["p.md"]) }))).toEqual(["A1 04..04"]);
  });
});

describe("warnings", () => {
  it("finds overdue tasks", () => {
    const c = chart(project("- [ ] A 📅 2026-03-03", "- [ ] B 📅 2026-03-04", "- [x] C 📅 2026-03-03"));
    expect(row(c, "A").warnings).toEqual([{ kind: "overdue", message: "Was due on 2026-03-03" }]);
    expect([kinds(c, "B"), kinds(c, "C")]).toEqual([[], []]);
  });

  it("finds stalled tasks", () => {
    const p = project("- [/] A", "- [ ] B", "- [/] P", "\t- [ ] P1");
    expect(row(chart(p, { changedOn: () => "2026-02-25" }), "A").warnings).toEqual([
      { kind: "stalled", message: "In progress, but not changed since 2026-02-25" },
    ]);
    const c = chart(p, { changedOn: () => "2026-02-25" });
    expect([kinds(c, "B"), kinds(c, "P")]).toEqual([[], []]);
    expect(kinds(chart(p, { changedOn: () => "2026-02-26" }), "A")).toEqual([]);
    expect(kinds(chart(p), "A")).toEqual([]);
  });

  it("finds tasks that start before a blocker ends", () => {
    const c = chart(project(
      "- [ ] A 🆔 a 🔚 2026-03-06", "- [ ] Same ⛔ a 🛫 2026-03-06", "- [ ] Next ⛔ a 🛫 2026-03-07", "- [x] Done ⛔ a 🛫 2026-03-05",
      "- [ ] P ⛔ a", "\t- [ ] P1 🛫 2026-03-05", "- [x] F 🆔 f 🔚 2026-03-09", "- [ ] G ⛔ f 🛫 2026-03-05", "- [ ] U 🆔 u", "- [ ] V ⛔ u 🛫 2026-03-01",
    ));
    expect(row(c, "Same").warnings).toEqual([
      { kind: "before-blocker", message: 'Starts on 2026-03-06, but waits on "A", which ends on 2026-03-06' },
    ]);
    expect(["Next", "Done", "P", "P1", "G", "V"].map((n) => kinds(c, n).length)).toEqual([0, 0, 1, 1, 0, 0]);
    expect(arrows(c)).toEqual(["A ! P", "A ! Same", "A → Done", "A → Next", "F → G", "U → V"]);
  });

  it("waits for the latest open subtask of a blocker", () => {
    const c = chart(project("- [ ] A 🆔 a 🔚 2026-03-06", "\t- [ ] A1 🔚 2026-03-09", "- [ ] B ⛔ a 🛫 2026-03-08"));
    expect(row(c, "B").warnings[0]?.message).toContain("2026-03-09");
  });
});

describe("links", () => {
  const p = project(
    "- [ ] A", "\t- [ ] A1 🆔 a1 🔚 2026-03-06", "\t- [ ] A2 🆔 a2 ⛔ a1", "- [ ] B", "\t- [ ] B1 ⛔ a1 🛫 2026-03-05", "\t- [ ] B2 ⛔ a2",
    "## Later", "- [ ] C ⛔ a1", "- [x] D 🆔 d", "- [ ] E ⛔ d",
  );

  it("join the rows themselves when they show", () => {
    expect(arrows(chart(p))).toEqual(["A1 ! B1", "A1 → A2", "A1 → C", "A2 → B2", "D → E"]);
  });

  it("move up to collapsed parents, once, without loops", () => {
    expect(arrows(chart(p, { visibleDepth: 1 }))).toEqual(["A ! B", "A → C", "D → E"]);
  });

  it("don't reach into collapsed groups or to hidden tasks", () => {
    expect(arrows(chart(p, { toggled: new Set(["p.md:section:Later"]) }))).toEqual(["A1 ! B1", "A1 → A2", "A2 → B2"]);
    expect(arrows(chart(p, { showDone: false }))).not.toContain("D → E");
  });

  it("leave out a parent and its own subtask", () => {
    expect(arrows(chart(project("- [ ] A 🆔 a", "\t- [ ] A1 ⛔ a")))).toEqual([]);
  });

  it("use the first row of a task with several", () => {
    const c = chart(project("- [ ] A 🆔 a #x #y", "- [ ] B ⛔ a #y"), { groupBy: "tag" });
    expect(c.links).toEqual([{ from: taskRows(c)[0]?.key, to: row(c, "B #y").key, conflict: false }]);
    const collapsed = chart(project("- [ ] A 🆔 a #x #y", "- [ ] B ⛔ a #y"), { groupBy: "tag", toggled: new Set(["tag:#x"]) });
    expect(collapsed.links[0]?.from).toBe(taskRows(c)[1]?.key);
  });
});

describe("sub-projects", () => {
  /** Links lines, by title, to notes. */
  function linking(p: Project, links: Record<string, string>): Project {
    const lines = p.note.tasks.flatMap(({ line, parsed }) => {
      const path = links[parsed.title];
      return path ? [[line, path] as const] : [];
    });
    return { ...p, subProjects: new Map(lines) };
  }
  const main = linking(project("- [ ] Roof", "\t- [ ] Own", "- [ ] Rest"), { Roof: "s.md" });
  const sub = linking(
    named("s", ["- [ ] S1 🆔 1 🔚 2026-03-06", "\t- [ ] S1x", "## Part", "- [/] S2 ⛔ 1 🛫 2026-03-05", "- [x] S3 📅 2026-05-01", "- [ ] Deep"]),
    { Deep: "d.md" },
  );
  const deep = linking(named("d", ["- [ ] Back", "- [ ] Self", "- [ ] D1 📅 2026-07-01"]), { Back: "p.md", Self: "d.md" });
  const all = [main, sub, deep];
  const projectAt = (path: string) => all.find((p) => p.path === path);
  const roof = "p.md:Roof";
  const open = (...keys: string[]) => ({ projectAt, toggled: new Set(keys) });

  it("start collapsed, and aren't read until opened", () => {
    let planned = 0;
    const uidOf: GanttOptions["uidOf"] = (p, node) => {
      if (p === sub) planned++;
      return node.task.parsed.title;
    };
    const c = chart(main, { projectAt, uidOf });
    expect(outline(c)).toEqual(["[P 3]", "+Roof", "Rest"]);
    expect([planned, c.range?.end, suggested(c).length]).toEqual([0, TODAY, 2]);
    chart(main, { ...open(roof), uidOf });
    expect(planned).toBe(sub.note.tasks.length);
  });

  it("open after the task's own subtasks, without sections", () => {
    const c = chart(main, open(roof));
    expect(outline(c)).toEqual(["[P 3]", "Roof", " Own", " S1", "  S1x", " S2", " S3", " +Deep", "Rest"]);
    expect(row(c, "S1x")).toMatchObject({ project: sub, uid: "S1x", key: `${roof}>s.md:S1x` });
    expect(row(c, "Own").project).toBe(main);
    expect(outline(chart(main, { ...open(roof, `${roof}>s.md:S1`), showDone: false }))).toEqual([
      "[P 3]", "Roof", " Own", " +S1", " S2", " +Deep", "Rest",
    ]);
  });

  it("nest, and stop at a note that is already open", () => {
    const c = chart(main, open(roof, `${roof}>s.md:Deep`));
    expect(outline(c).slice(7, 11)).toEqual([" Deep", "  Back", "  Self", "  D1"]);
    expect([row(c, "Back").expandable, row(c, "Self").expandable]).toEqual([false, false]);
    expect(c.range?.end).toBe("2026-07-01");
  });

  it("aren't expandable when missing or without tasks to show", () => {
    const p = linking(project("- [ ] A", "- [ ] B"), { A: "gone.md", B: "e.md" });
    const done = named("e", ["- [x] Done"]);
    const find = (path: string) => (path === "e.md" ? done : undefined);
    expect(taskRows(chart(p, { projectAt: find })).map((r) => r.expandable)).toEqual([false, true]);
    expect(taskRows(chart(p, { projectAt: find, showDone: false })).map((r) => r.expandable)).toEqual([false, false]);
  });

  it("have the bars, warnings, links, range and suggestions of their own project", () => {
    const c = chart(main, open(roof));
    const own = chart(sub);
    for (const name of ["S1", "S1x", "S2", "S3"]) {
      expect([row(c, name).bar, row(c, name).warnings]).toEqual([row(own, name).bar, row(own, name).warnings]);
    }
    expect(kinds(c, "S2")).toEqual(["before-blocker"]);
    expect(arrows(c)).toEqual(["S1 ! S2"]);
    expect(c.range?.end).toBe("2026-05-01");
    expect(c.suggestions.map((s) => s.node.task.parsed.title)).toEqual(["Own", "Rest", "S1x", "Deep"]);
  });

  it("keep their own group too, with links to the first rows and each suggestion once", () => {
    const c = chart([main, sub], open(roof));
    expect(outline(c).slice(9)).toEqual(["[S 5]", "S1", " S1x", " [Part 3]", "S2", "S3", "+Deep"]);
    expect(new Set(c.rows.map((r) => r.key)).size).toBe(c.rows.length);
    expect(c.links).toEqual([{ from: `${roof}>s.md:S1`, to: `${roof}>s.md:S2`, conflict: true }]);
    expect(c.suggestions).toHaveLength(4);
  });

  it("open separately in each group", () => {
    const p = linking(project("- [ ] A 👤 Ana, Ravi"), { A: "s.md" });
    const c = chart(p, { ...open("person:Ana:p.md:A"), groupBy: "person" });
    expect(outline(c)).toEqual(["[Ana 1]", "A", " S1", "  S1x", " S2", " S3", " +Deep", "[Ravi 1]", "+A"]);
    const both = chart(p, { ...open("person:Ana:p.md:A", "person:Ravi:p.md:A"), groupBy: "person" });
    expect(new Set(both.rows.map((r) => r.key)).size).toBe(14);
    expect(both.suggestions).toHaveLength(3);
  });
});

describe("range", () => {
  it("covers bars, due dates and milestones, collapsed or not", () => {
    const base = project("- [ ] A", "\t- [ ] A1 🛫 2026-03-02 🔚 2026-03-05 📅 2026-04-01", "- [x] B 📅 2026-01-01");
    const p = { ...base, meta: { id: "p", milestones: [milestone("2026-06-01")] } };
    const all = { start: "2026-01-01", end: "2026-06-01" };
    expect(chart(p).range).toEqual(all);
    expect(chart(p, { toggled: new Set(["p.md"]) }).range).toEqual(all);
    expect(chart(p, { groupBy: "status", showDone: false }).range).toEqual({ start: "2026-03-02", end: "2026-04-01" });
  });

  it("is null without dates", () => {
    expect(chart([]).range).toBeNull();
    expect(chart(project("- [x] A")).range).toBeNull();
  });
});

it("builds 20 projects with 2,000 tasks quickly", () => {
  const projects = Array.from({ length: 20 }, (_, n) =>
    named(`p${n}`, Array.from({ length: 100 }, (_, i) =>
      `${"\t".repeat(i % 4)}- [${i % 9 ? " " : "/"}] T${i} 🆔 t${i} #tag${i % 7}${i > 8 ? ` ⛔ t${i - 5},t${i - 8}` : ""}${i % 3 ? "" : " 🛫 2026-03-02 ⏱️ 30h"}`)),
  );
  for (const groupBy of ["project", "tag"] as const) {
    const times = Array.from({ length: 5 }, () => {
      const from = performance.now();
      expect(chart(projects, { groupBy, workingDays: true }).rows.length).toBeGreaterThan(2000);
      return performance.now() - from;
    });
    expect(Math.min(...times)).toBeLessThan(100);
  }
});
