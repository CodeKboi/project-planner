import type { Project } from "../../lib/types";
import type { TaskIds } from "../board/identity";

/** An expanded parent as it is saved: line numbers may have changed when it is read back. */
export interface SavedTask {
  line: number;
  title: string;
}

/** What the workspace remembers about a graph. */
export interface GraphState {
  /** ID of the shown project. Null until one is found. */
  project: string | null;
  showDone: boolean;
  showCancelled: boolean;
  expanded: SavedTask[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Takes what is usable from a saved state, and the rest from `fallback`. */
export function readState(value: unknown, fallback: GraphState): GraphState {
  const saved = isRecord(value) ? value : {};
  const flag = (key: "showDone" | "showCancelled") => {
    const on = saved[key];
    return typeof on === "boolean" ? on : fallback[key];
  };
  const { expanded } = saved;
  const project = typeof saved.project === "string" && saved.project ? saved.project : fallback.project;
  return {
    project,
    showDone: flag("showDone"),
    showCancelled: flag("showCancelled"),
    expanded: Array.isArray(expanded)
      ? expanded.flatMap((task: unknown) =>
          isRecord(task) && typeof task.line === "number" && typeof task.title === "string"
            ? [{ line: task.line, title: task.title }]
            : [],
        )
      : project === fallback.project
        ? fallback.expanded
        : [],
  };
}

/** uids of the saved tasks that can still be told apart. */
export function findSaved(project: Project, saved: readonly SavedTask[], ids: TaskIds): string[] {
  return saved.flatMap(({ line, title }) => {
    const same = project.note.tasks.filter((task) => task.parsed.title === title);
    const found = same.find((task) => task.line === line) ?? (same.length === 1 ? same[0] : undefined);
    const node = found && project.tree.byLine.get(found.line);
    return node ? [ids.of(project, node)] : [];
  });
}
