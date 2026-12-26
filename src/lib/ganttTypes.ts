/** Contract between the Gantt engine (src/lib/gantt.ts) and the Gantt view. */
import type { IsoDate, Milestone, Project, TaskNode } from "./types";

/** `project` groups by project and then section. */
export type GanttGroupBy = "project" | "status" | "tag" | "person";
export const GANTT_ZOOMS = ["day", "week", "month", "quarter"] as const;
export type GanttZoom = (typeof GANTT_ZOOMS)[number];

export interface GanttOptions {
  groupBy: GanttGroupBy;
  showDone: boolean;
  showCancelled: boolean;
  /** Keys of rows whose collapsed state is the opposite of the default. Groups start open, tasks as `visibleDepth` says. */
  toggled: ReadonlySet<string>;
  /** Levels of tasks shown by default, 1 or more. */
  visibleDepth: number;
  today: IsoDate;
  workingDays: boolean;
  /** Days without a change after which a task in progress is stalled. */
  stalledAfter: number;
  /** When a task in progress last changed. */
  changedOn(project: Project, node: TaskNode): IsoDate | undefined;
  /** The project of a note, for the rows of a sub-project below the task that links to it. */
  projectAt(path: string): Project | undefined;
  /** An ID that stays the same when lines are added above the task. */
  uidOf(project: Project, node: TaskNode): string;
}

/** What a bar's dates are based on: the task's own, those of its subtasks, or a suggestion that isn't in the note. */
export type BarKind = "own" | "rollup" | "suggested";
export interface Bar {
  kind: BarKind;
  /** Both included. `end` is never before `start`. */
  start: IsoDate;
  end: IsoDate;
  /** The side the note doesn't have, worked out from the hours (or a length of one day). */
  guessed: "start" | "end" | null;
  /** 0 to 100. */
  progress: number;
  /** Runs past the task's due date. */
  late: boolean;
}

export interface GanttWarning {
  kind: "unreadable" | "overdue" | "late" | "stalled" | "before-blocker" | "dates-reversed";
  message: string;
}

export interface GroupRow {
  kind: "group";
  key: string;
  label: string;
  /** 0, or 1 for a section inside a project. */
  level: number;
  collapsed: boolean;
  /** Tasks in it, at every level, that the filters let through. */
  count: number;
  /** Set for projects and their sections. */
  project: Project | null;
  /** The section, for a section's row. Null stands for the tasks above the first heading. */
  section?: string | null;
  /** Of a project's row. */
  milestones: Milestone[];
}
export interface TaskRow {
  kind: "task";
  /** Unique in the chart. A task with two tags or people has a row in each group. */
  key: string;
  uid: string;
  /** The note the task is in. Below a task that links to a sub-project, that sub-project. */
  project: Project;
  node: TaskNode;
  /** Indentation, counted from the group. */
  level: number;
  /** Has subtasks, or a sub-project with tasks, that the filters let through. */
  expandable: boolean;
  collapsed: boolean;
  /** Null for a done or cancelled task without dates. */
  bar: Bar | null;
  due: IsoDate | null;
  warnings: GanttWarning[];
}
export type GanttRow = GroupRow | TaskRow;

/** An arrow between two rows that show. Of a task with several rows, the first counts. */
export interface GanttLink {
  /** Row key of the blocker, and of the task that waits. */
  from: string;
  to: string;
  /** The waiting task starts before the blocker ends. */
  conflict: boolean;
}

export interface GanttChart {
  rows: GanttRow[];
  links: GanttLink[];
  /** From the first to the last date of any bar, due date or milestone in it, collapsed or not. Null without any. */
  range: { start: IsoDate; end: IsoDate } | null;
  /** Every open task without dates, hidden by collapsing or not, that has a suggestion. For "Accept all". */
  suggestions: Suggested[];
}
/** Suggested dates of one task that has no subtasks to take them from. */
export interface Suggested {
  project: Project;
  node: TaskNode;
  start: IsoDate;
  end: IsoDate;
}

/** Signatures of src/lib/gantt.ts. */
export interface GanttEngine {
  /** `projects` are the ones to show, in order. */
  buildGantt(projects: Project[], options: GanttOptions): GanttChart;
}
