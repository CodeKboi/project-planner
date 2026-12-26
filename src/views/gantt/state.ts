import { GANTT_ZOOMS, type GanttGroupBy, type GanttRow, type GanttZoom } from "../../lib/ganttTypes";
import { t } from "../../lib/i18n";

export const GROUPINGS: [GanttGroupBy, string][] = [
  ["project", t("Project")],
  ["status", t("Status")],
  ["tag", t("Tag")],
  ["person", t("Person")],
];
export const ZOOMS: [GanttZoom, string][] = [
  ["day", t("Day")],
  ["week", t("Week")],
  ["month", t("Month")],
  ["quarter", t("Quarter")],
];
export const LIST = { min: 120, max: 600, initial: 280 };

/** A row that was opened or closed, as it is saved. Task rows have no lasting key, and lines may move. */
export type SavedRow = { group: string } | { project: string; line: number; title: string };

/** What the workspace remembers about a Gantt. */
export interface GanttState {
  /** IDs of the shown projects. None means all. */
  projects: string[];
  groupBy: GanttGroupBy;
  zoom: GanttZoom;
  showDone: boolean;
  showCancelled: boolean;
  /** Rows whose collapsed state isn't the default. */
  toggled: SavedRow[];
  listWidth: number;
}

export const defaultState = (zoom: GanttZoom): GanttState => ({
  projects: [],
  groupBy: "project",
  zoom,
  showDone: true,
  showCancelled: false,
  toggled: [],
  listWidth: LIST.initial,
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Takes what is usable from a saved state, and the rest from `fallback`. */
export function readState(value: unknown, fallback: GanttState): GanttState {
  const saved = isRecord(value) ? value : {};
  const flag = (key: "showDone" | "showCancelled") => {
    const on = saved[key];
    return typeof on === "boolean" ? on : fallback[key];
  };
  const { projects, toggled, listWidth } = saved;
  return {
    projects: Array.isArray(projects)
      ? [...new Set(projects.filter((id): id is string => typeof id === "string" && id !== ""))]
      : fallback.projects,
    groupBy: GROUPINGS.find(([group]) => group === saved.groupBy)?.[0] ?? fallback.groupBy,
    zoom: GANTT_ZOOMS.find((zoom) => zoom === saved.zoom) ?? fallback.zoom,
    showDone: flag("showDone"),
    showCancelled: flag("showCancelled"),
    toggled: Array.isArray(toggled) ? toggled.flatMap(readRow) : fallback.toggled,
    listWidth:
      typeof listWidth === "number" && Number.isFinite(listWidth)
        ? Math.min(LIST.max, Math.max(LIST.min, listWidth))
        : fallback.listWidth,
  };
}
function readRow(value: unknown): SavedRow[] {
  if (!isRecord(value)) return [];
  const { group, project, line, title } = value;
  if (typeof group === "string") return [{ group }];
  return typeof project === "string" && typeof line === "number" && typeof title === "string" ? [{ project, line, title }] : [];
}

export const saveRow = (row: GanttRow): SavedRow =>
  row.kind === "group"
    ? { group: row.key }
    : { project: row.project.meta.id, line: row.node.task.line, title: row.node.task.parsed.title };

/** Whether a row is the saved one. Of tasks with the same title, the line decides. */
export function isSaved(saved: SavedRow, row: GanttRow): boolean {
  if ("group" in saved) return row.kind === "group" && row.key === saved.group;
  if (row.kind === "group" || row.project.meta.id !== saved.project) return false;
  const { line, parsed } = row.node.task;
  if (parsed.title !== saved.title) return false;
  return line === saved.line || row.project.note.tasks.filter((task) => task.parsed.title === saved.title).length === 1;
}
