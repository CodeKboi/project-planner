import { describe, expect, it } from "vitest";
import { DEFAULT_SYNTAX } from "../src/lib/types";
import { ProjectIndex, tickedTasks } from "../src/store/ProjectIndex";

const create = () => new ProjectIndex(() => DEFAULT_SYNTAX.statusChars);

describe("ProjectIndex", () => {
  it("tracks project notes only, and names them after the file", () => {
    const index = create();
    index.update("a/Shed.md", "---\nproject: shed\n---\n- [ ] x");
    index.update("b.md", "- [ ] x");
    expect(index.projects().map((p) => p.name)).toEqual(["Shed"]);
    index.rename("a/Shed.md", "Barn.md");
    expect(index.getProject("Barn.md")?.name).toBe("Barn");
    index.update("Barn.md", "no longer a project");
    expect(index.projects()).toEqual([]);
  });

  it("hides both notes that share an ID until one changes, and tells listeners about both", () => {
    const index = create();
    index.update("a.md", "---\nproject: p\n---");
    const seen: string[] = [];
    index.subscribe((path) => seen.push(path));
    index.update("b.md", "---\nproject: p\n---");
    expect(seen.sort()).toEqual(["a.md", "b.md"]);
    expect(index.projects()).toEqual([]);
    expect(index.conflicts()).toEqual(new Map([["p", ["a.md", "b.md"]]]));
    index.update("b.md", "---\nproject: q\n---");
    index.update("0.md", "---\nproject: z\n---");
    expect(index.projects().map((p) => p.name)).toEqual(["0", "a", "b"]);
  });

  it("re-indexes a 500-task note in under 50 ms", () => {
    const index = create();
    const text = `---\nproject: p\n---\n${Array.from({ length: 500 }, (_, i) => `${i % 5 ? "\t" : ""}- [ ] Task ${i} 🆔 t${i} ⛔ t${i - 1} 📅 2026-03-06`).join("\n")}`;
    index.update("p.md", text);
    // The best of a few runs, so a busy computer does not fail the test.
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      index.update("p.md", text);
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});

describe("tickedTasks", () => {
  const project = (text: string) => {
    const index = create();
    index.update("p.md", `---\nproject: p\n---\n${text}`);
    return index.getProject("p.md");
  };
  const ticked = (before: string, after: string) => tickedTasks(project(before), project(after)).map(({ task, was }) => [task.parsed.title, was]);
  it("finds every box changed by hand", () => {
    expect(ticked("- [ ] a\n- [ ] b", "- [ ] a\n- [x] b ✅ 2026-01-01")).toEqual([["b", "todo"]]);
    expect(ticked("- [/] a\n- [ ] b", "- [x] a\n- [x] b")).toEqual([["a", "in-progress"], ["b", "todo"]]);
    expect(ticked("- [ ] a", "- [ ] a 📅 2026-01-01")).toEqual([]);
  });
  it("leaves restructured notes alone", () => {
    expect(ticked("- [ ] a\n- [ ] b", "- [x] a")).toEqual([]);
    expect(ticked("- [ ] a\n- [ ] b", "- [ ] a\n- [x] other")).toEqual([]);
  });
});

describe("sub-projects", () => {
  const create = () => new ProjectIndex(() => DEFAULT_SYNTAX.statusChars, (link) => `${link}.md`);
  const rollup = (index: ProjectIndex, path: string, line: number) => index.getProject(path)?.tree.byLine.get(line)?.rollup;

  it("shows a sub-project in its parent, whichever is read first, through several levels", () => {
    const index = create();
    index.update("Top.md", "---\nproject: top\n---\n- [ ] Mid part [[Mid]]");
    index.update("Low.md", "---\nproject: low\nparent_project: mid\n---\n- [x] a\n- [ ] b 🛫 2026-03-01 📅 2026-03-04\n- [-] c");
    index.update("Mid.md", "---\nproject: mid\nparent_project: top\n---\n- [ ] Low part [[Low]]\n- [x] d");
    expect(rollup(index, "Mid.md", 4)).toMatchObject({ progress: 50, childDone: 1, childTotal: 2, start: "2026-03-01", end: "2026-03-04" });
    expect(rollup(index, "Top.md", 3)).toMatchObject({ progress: 75, childDone: 1, childTotal: 2, start: "2026-03-01" });
    const seen: string[] = [];
    index.subscribe((path) => seen.push(path));
    index.update("Low.md", "---\nproject: low\nparent_project: mid\n---\n- [x] a");
    expect(seen).toEqual(["Low.md", "Mid.md", "Top.md"]);
    expect(rollup(index, "Top.md", 3)?.progress).toBe(100);
    expect(index.parentTask("Low.md")).toMatchObject({ path: "Mid.md", node: { task: { line: 4 } } });
  });

  it("ignores links to notes that don't name the project as their parent, and survives loops", () => {
    const index = create();
    index.update("A.md", "---\nproject: a\nparent_project: b\n---\n- [ ] x [[B]]");
    index.update("B.md", "---\nproject: b\nparent_project: a\n---\n- [ ] y [[A]]\n- [ ] z [[C]]");
    index.update("C.md", "---\nproject: c\n---\n- [x] w");
    expect(index.getProject("B.md")?.subProjects).toEqual(new Map([[4, "A.md"]]));
    index.remove("A.md");
    expect(index.getProject("B.md")?.subProjects.size).toBe(0);
  });
});
