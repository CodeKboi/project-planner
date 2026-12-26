import { describe, expect, it } from "vitest";
import { DEFAULT_SYNTAX } from "../src/lib/types";
import { ProjectIndex, tickedTasks } from "../src/store/ProjectIndex";

const create = () => new ProjectIndex(() => DEFAULT_SYNTAX.statusChars);

describe("ProjectIndex", () => {
  it("tracks project notes only, and names them after the file", () => {
    const index = create();
    index.update("a/Shed.md", "project:: shed\n- [ ] x");
    index.update("b.md", "- [ ] x");
    expect(index.projects().map((p) => p.name)).toEqual(["Shed"]);
    index.rename("a/Shed.md", "Barn.md");
    expect(index.getProject("Barn.md")?.name).toBe("Barn");
    index.update("Barn.md", "no longer a project");
    expect(index.projects()).toEqual([]);
  });

  it("hides both notes that share an ID until one changes, and tells listeners about both", () => {
    const index = create();
    index.update("a.md", "project:: p");
    const seen: string[] = [];
    index.subscribe((path) => seen.push(path));
    index.update("b.md", "project:: p");
    expect(seen.sort()).toEqual(["a.md", "b.md"]);
    expect(index.projects()).toEqual([]);
    expect(index.conflicts()).toEqual(new Map([["p", ["a.md", "b.md"]]]));
    index.update("b.md", "project:: q");
    expect(index.projects()).toHaveLength(2);
  });

  it("re-indexes a 500-task note in under 50 ms", () => {
    const index = create();
    const text = `project:: p\n${Array.from({ length: 500 }, (_, i) => `${i % 5 ? "\t" : ""}- [ ] Task ${i} 🆔 t${i} ⛔ t${i - 1} 📅 2026-03-06`).join("\n")}`;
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
    index.update("p.md", `project:: p\n${text}`);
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
