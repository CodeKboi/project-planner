/**
 * Shared contracts for the whole plugin. Nothing in src/lib may import Obsidian.
 */

export type Status = "todo" | "in-progress" | "done" | "cancelled";
export type Priority = "highest" | "high" | "medium" | "low" | "lowest";
export type FieldStyle = "emoji" | "dataview";
/** ISO `YYYY-MM-DD`. */
export type IsoDate = string;

export type DateField = "start" | "end" | "due" | "scheduled" | "created" | "done" | "cancelled";
export type FieldKey =
  | DateField
  | "id"
  | "dependsOn"
  | "parent"
  | "progress"
  | "priority"
  | "starred"
  | "people"
  | "hours"
  | "hoursPerDay";

/** Typed value of each field. `null` in an edit removes the field. */
export interface FieldValues extends Record<DateField, IsoDate> {
  id: string;
  dependsOn: string[];
  parent: string;
  progress: number;
  priority: Priority;
  starred: boolean;
  people: string[];
  hours: number;
  hoursPerDay: number;
}
export type FieldEdits = { [K in FieldKey]?: FieldValues[K] | null };

/* ---------- one line ---------- */

/**
 * A task line's body cut into consecutive pieces. Joining every `raw` gives the
 * body back byte for byte, which is what makes unedited lines round-trip.
 */
export type Segment = TextSegment | BlockIdSegment | FieldSegment;
export interface TextSegment {
  kind: "text";
  raw: string;
}
export interface BlockIdSegment {
  kind: "blockId";
  raw: string;
}
export interface FieldSegment {
  kind: "field";
  key: FieldKey;
  /** `bare` is the `40%` progress shorthand. */
  style: FieldStyle | "bare";
  raw: string;
  /** Range of the value inside `raw`. */
  valueStart: number;
  valueEnd: number;
  /** False when the value cannot be read (e.g. 2026-02-31). It is kept as written. */
  valid: boolean;
}

export interface ParsedLine {
  raw: string;
  /** Everything up to and including the `[` of the checkbox. */
  prefix: string;
  /** Leading whitespace only. */
  indent: string;
  statusChar: string;
  status: Status;
  /** `]` plus the whitespace after it. */
  afterStatus: string;
  segments: Segment[];
  /** Text without fields or block ID, whitespace collapsed. Includes tags and links. */
  title: string;
  /** Tags with the leading `#`. */
  tags: string[];
  /** Wikilink targets. */
  links: string[];
  fields: Partial<FieldValues>;
  /** Fields that are present but unreadable. */
  invalid: FieldKey[];
}

export interface SyntaxOptions {
  /** Style for a line that has no metadata yet. */
  defaultStyle: FieldStyle;
  /** How emoji dependencies are written when the line has none. */
  dependencyFormat: "comma" | "repeat" | "dataview";
  stampDates: boolean;
  statusChars: Record<Status, string>;
}

export const DEFAULT_SYNTAX: SyntaxOptions = {
  defaultStyle: "emoji",
  dependencyFormat: "comma",
  stampDates: true,
  statusChars: { todo: " ", "in-progress": "/", done: "x", cancelled: "-" },
};

/* ---------- one note ---------- */

export interface ProjectMeta {
  id: string;
  name?: string;
  color?: string;
  status?: string;
  parentProject?: string;
}

/** Where a checkbox is, as reported by Obsidian's metadata cache. */
export interface ListItemRef {
  line: number;
  /** Line of the parent list item; negative for a root item. */
  parent: number;
  /** Character in the box; undefined for a plain bullet. */
  task?: string;
}

export interface Task {
  /** Zero-based line in the note. Unique within a note, so it is also the tree key. */
  line: number;
  /** Last line of the subtree, including description lines. */
  endLine: number;
  /** Line of the nearest enclosing checkbox, from nesting only. */
  nestedUnder: number | null;
  /** Nearest heading above, without the `#`s. */
  section: string | null;
  parsed: ParsedLine;
  /** Plain bullets or text directly under the task. */
  description: string;
}

export interface ParsedNote {
  tasks: Task[];
  sections: { title: string; line: number; level: number }[];
  /** One indentation level in this note: a tab or some spaces. */
  indentUnit: string;
}

/* ---------- tree and roll-ups (src/lib/tree.ts) ---------- */

export type WarningKind =
  | "duplicate-id"
  | "broken-dependency"
  | "broken-parent"
  | "parent-conflict"
  | "parent-cycle"
  | "dependency-cycle"
  | "invalid-field"
  | "child-outside-parent-dates"
  | "child-due-after-parent";
export interface TaskWarning {
  kind: WarningKind;
  line: number;
  message: string;
}

export interface Rollup {
  /** Own value, or the average of the children for a parent. Undefined if unknown. */
  progress?: number;
  progressRolledUp: boolean;
  start?: IsoDate;
  end?: IsoDate;
  datesRolledUp: boolean;
  /** Direct children, cancelled ones left out. */
  childDone: number;
  childTotal: number;
}

export interface TaskNode {
  task: Task;
  parent: TaskNode | null;
  /** Nested children in note order, then parent-linked ones in note order. */
  children: TaskNode[];
  depth: number;
  /** Resolved tasks this one waits on (its own `⛔` only). */
  blockers: TaskNode[];
  dependents: TaskNode[];
  rollup: Rollup;
}

export interface TaskTree {
  roots: TaskNode[];
  byLine: Map<number, TaskNode>;
  byId: Map<string, TaskNode>;
  warnings: TaskWarning[];
}

/* ---------- edits (src/writer) ---------- */

/** Points at a task as a view last saw it. The writer re-checks it before writing. */
export interface TaskRef {
  path: string;
  line: number;
  /** Exact text of the line when it was indexed. */
  raw: string;
  id?: string;
}

export interface NewTask {
  text: string;
  fields?: FieldEdits;
}

export type Intent =
  /** Replaces the text and any fields in one edit. */
  | { type: "edit"; task: TaskRef; text?: string; fields?: FieldEdits; status?: Status; completeChildren?: boolean }
  /** Cascades to parents. `completeChildren` also ticks every open descendant. */
  | { type: "setStatus"; task: TaskRef; status: Status; completeChildren?: boolean }
  /** `task` waits on `on`. Gives `on` an ID if it has none. */
  | { type: "addDependency"; task: TaskRef; on: TaskRef }
  | { type: "removeDependency"; task: TaskRef; id: string }
  /** `null` removes the link. */
  | { type: "setParent"; task: TaskRef; parent: TaskRef | null }
  | { type: "addTask"; path: string; section: string | null; task: NewTask }
  | { type: "addSubtask"; parent: TaskRef; task: NewTask }
  | { type: "indent"; task: TaskRef }
  | { type: "outdent"; task: TaskRef }
  /** Swaps the task's subtree with the previous or next sibling's. */
  | { type: "reorder"; task: TaskRef; direction: "up" | "down" }
  | { type: "deleteTask"; task: TaskRef }
  /** Boxes were changed by hand in one note: stamp their dates and bring their parents in line. */
  | { type: "reconcile"; path: string; tasks: TaskRef[]; completeChildren?: boolean };

export type EditResult = { ok: true; changed: boolean } | { ok: false; reason: string };

/* ---------- live index (src/store) ---------- */

export interface Project {
  path: string;
  meta: ProjectMeta;
  /** `project_name::`, else the file name. */
  name: string;
  note: ParsedNote;
  tree: TaskTree;
}

export interface TaskStore {
  /** Undefined if the note is not a project, or its ID is duplicated. */
  getProject(path: string): Project | undefined;
  projects(): Project[];
  /** Duplicate project IDs and the notes that share them. */
  conflicts(): Map<string, string[]>;
  /** Called with the changed path. Returns the unsubscribe function. */
  subscribe(listener: (path: string) => void): () => void;
}

/** What UI code gets. It never touches files itself. */
export interface PlannerApi {
  store: TaskStore;
  /** Runs an edit. Failures have already been shown to the user as a notice. */
  dispatch(intent: Intent): Promise<EditResult>;
  undo(): Promise<EditResult>;
}
