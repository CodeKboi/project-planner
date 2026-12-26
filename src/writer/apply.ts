import { makeId } from "../lib/ids";
import { parseNote } from "../lib/parser";
import { setFields, setStatus, setTag, setTitle, stamp } from "../lib/serializer";
import { buildTree, subtree } from "../lib/tree";
import type { FieldEdits, Intent, IsoDate, NewTask, Status, SyntaxOptions, Task, TaskChange, TaskNode, TaskRef, TaskTree } from "../lib/types";

export interface WriteContext {
  syntax: SyntaxOptions;
  today: IsoDate;
  /** Also writes rolled-up progress and dates to parents. */
  writeRollups: boolean;
  /** Counts shifts in working days. */
  workingDays?: boolean;
}

/** An edit that is refused. The message is shown to the user. */
export class EditError extends Error {}

/** Intents that touch one note only. The others are in transfer.ts. */
export type LocalIntent = Exclude<Intent, { type: "promote" | "mergeBack" }>;

/** Applies one intent to a note's text. Pure; throws EditError and changes nothing if it can't. */
export function applyIntent(text: string, intent: LocalIntent, context: WriteContext): string {
  const note = new NoteEdit(text, context);
  switch (intent.type) {
    case "edit":
      note.edit(note.find(intent.task), intent);
      break;
    case "setStatus":
      note.setStatus(note.find(intent.task), intent.status, intent.completeChildren);
      break;
    case "reconcile":
      note.reconcile(intent.tasks.map((task) => note.find(task)), intent.completeChildren);
      break;
    case "addDependency": {
      const task = note.find(intent.task);
      const on = note.find(intent.on);
      if (task === on) throw new EditError("A task can't wait on itself.");
      const id = note.ensureId(on);
      note.setFields(task, { dependsOn: [...(task.parsed.fields.dependsOn ?? []), id] });
      note.refuseNewCycles();
      break;
    }
    case "removeDependency": {
      const task = note.find(intent.task);
      note.setFields(task, { dependsOn: (task.parsed.fields.dependsOn ?? []).filter((id) => id !== intent.id) });
      break;
    }
    case "setParent":
      note.setParent(note.find(intent.task), intent.parent && note.find(intent.parent));
      break;
    case "addTask":
      note.addTask(intent.section, intent.task);
      break;
    case "addSubtask":
      note.addSubtask(note.find(intent.parent), intent.task);
      break;
    case "indent":
      note.indent(note.find(intent.task));
      break;
    case "outdent":
      note.outdent(note.find(intent.task));
      break;
    case "reorder":
      note.reorder(note.find(intent.task), intent.direction);
      break;
    case "deleteTask":
      note.delete(note.find(intent.task));
      break;
    case "placeTask":
      note.place(note.find(intent.task), note.find(intent.beside), intent.position);
      break;
    case "moveTask":
      return withRollups(note.moveToSection(note.find(intent.task), intent.to.section, intent.change), context);
    case "shiftTask":
    case "rescheduleDependents":
    case "acceptDates":
    case "moveMilestone":
      throw new Error("not implemented");
    case "setParentProject":
      return setParentProject(text, intent.id);
  }
  return withRollups(note.text(), context);
}

const isOpen = (status: Status) => status === "todo" || status === "in-progress";
const isBlank = (line: string | undefined) => !line?.trim();

/** Points the header's `parent_project` at another ID. */
function setParentProject(text: string, id: string): string {
  const pattern = /^(\s*parent_project::?[ \t]*)([^\r\n]*?)([ \t]*\r?)$/m;
  if (!pattern.test(text)) throw new EditError("The note has no parent project.");
  return text.replace(pattern, (_, key: string, _old: string, end: string) => key + id + end);
}

/** Brings parents' own progress and dates in line with their subtasks, if the user wants that. */
export function withRollups(text: string, context: WriteContext): string {
  if (!context.writeRollups) return text;
  const lines = text.split("\n");
  const { tasks } = parseNote(text, undefined, context.syntax.statusChars);
  const parents = [...buildTree(tasks).byLine.values()].filter((node) => node.rollup.childTotal > 0);
  // Without their own dates, so that the span of the subtasks shows.
  const isParent = new Set(parents.map((node) => node.task.line));
  const bare = tasks.map((task) => {
    if (!isParent.has(task.line)) return task;
    return { ...task, parsed: { ...task.parsed, fields: { ...task.parsed.fields, start: undefined, end: undefined } } };
  });
  const spans = buildTree(bare).byLine;
  for (const { task, rollup } of parents) {
    const span = spans.get(task.line)?.rollup;
    const edits: FieldEdits = { progress: Math.round(rollup.progress ?? 0) };
    if (span?.datesRolledUp && span.start) edits.start = span.start;
    if (span?.datesRolledUp && span.end) edits.end = span.end;
    lines[task.line] = setFields(lines[task.line] ?? "", edits, context.syntax);
  }
  return lines.join("\n");
}

/**
 * One edit in progress. Edits that keep the line count update `lines` in place, so
 * the tasks parsed at the start keep pointing at the right lines. Structural edits
 * come last in each operation.
 */
export class NoteEdit {
  readonly lines: string[];
  readonly note;
  readonly tree: TaskTree;

  constructor(text: string, private readonly context: WriteContext) {
    this.note = this.parse(text);
    this.tree = buildTree(this.note.tasks);
    this.lines = text.split("\n");
  }

  text(): string {
    return this.lines.join("\n");
  }

  private parse(text: string) {
    return parseNote(text, undefined, this.context.syntax.statusChars);
  }

  /** The indexed line if its text still matches, else the ID, else the exact text. Never a guess. */
  find(ref: TaskRef): Task {
    const { tasks } = this.note;
    const sameLine = tasks.find((t) => t.line === ref.line && t.parsed.raw === ref.raw);
    if (sameLine) return sameLine;
    const byId = ref.id === undefined ? [] : tasks.filter((t) => t.parsed.fields.id === ref.id);
    const matches = byId.length ? byId : tasks.filter((t) => t.parsed.raw === ref.raw);
    if (matches.length === 1 && matches[0]) return matches[0];
    throw new EditError("The task changed in the note, so nothing was written. Try again.");
  }

  node(task: Task): TaskNode {
    const node = this.tree.byLine.get(task.line);
    if (!node) throw new EditError("The task could not be found.");
    return node;
  }

  update(line: number, change: (raw: string) => string): void {
    this.lines[line] = change(this.lines[line] ?? "");
  }

  setFields(task: Task, fields: FieldEdits): void {
    this.update(task.line, (raw) => setFields(raw, fields, this.context.syntax));
  }

  ensureId(task: Task): string {
    const existing = task.parsed.fields.id;
    if (existing !== undefined) {
      if (this.tree.byId.get(existing)?.task !== task) throw new EditError(`The ID "${existing}" is used by more than one task.`);
      return existing;
    }
    const id = makeId(task.parsed.title, this.tree.byId.keys());
    this.setFields(task, { id });
    return id;
  }

  edit(task: Task, change: TaskChange): void {
    if (change.text !== undefined) this.update(task.line, (raw) => setTitle(raw, change.text ?? ""));
    // Status first: it completes progress, which an explicit value must override.
    if (change.status) this.setStatus(task, change.status, change.completeChildren);
    const { tag } = change;
    if (tag) this.update(task.line, (raw) => setTag(raw, tag));
    if (!change.fields) return;
    this.setFields(task, change.fields);
    if (change.fields.dependsOn || change.fields.parent) this.refuseNewCycles();
  }

  /* ---------- status ---------- */

  setStatus(task: Task, status: Status, completeChildren = false): void {
    const statuses = new Map<TaskNode, Status>();
    const set = (node: TaskNode, next: Status) => {
      statuses.set(node, next);
      this.update(node.task.line, (raw) => setStatus(raw, next, this.context.syntax, this.context.today));
    };
    const node = this.node(task);
    set(node, status);
    if (status === "done" && completeChildren) this.completeBelow(node, set);
    this.alignParents(node, statuses, set);
  }

  reconcile(tasks: Task[], completeChildren = false): void {
    const nodes = tasks.map((task) => this.node(task));
    const statuses = new Map<TaskNode, Status>();
    const set = (node: TaskNode, next: Status) => {
      statuses.set(node, next);
      this.update(node.task.line, (raw) => setStatus(raw, next, this.context.syntax, this.context.today));
    };
    for (const node of nodes) {
      this.update(node.task.line, (raw) => stamp(raw, this.context.syntax, this.context.today));
      if (completeChildren && node.task.parsed.status === "done") this.completeBelow(node, set);
    }
    // Reopened ones last: an open child outweighs a closed one.
    const isReopened = (node: TaskNode) => isOpen(node.task.parsed.status);
    for (const node of [...nodes.filter((n) => !isReopened(n)), ...nodes.filter(isReopened)]) this.alignParents(node, statuses, set);
  }

  private completeBelow(node: TaskNode, set: (node: TaskNode, next: Status) => void): void {
    for (const child of subtree(node)) if (child !== node && isOpen(child.task.parsed.status)) set(child, "done");
  }

  /** Ticks each ancestor whose last open child closed, or reopens each done one above an open child. */
  private alignParents(from: TaskNode, changed: Map<TaskNode, Status>, set: (node: TaskNode, next: Status) => void): void {
    const statusOf = (node: TaskNode) => changed.get(node) ?? node.task.parsed.status;
    const closing = !isOpen(statusOf(from));
    for (let parent = from.parent; parent; parent = parent.parent) {
      const status = statusOf(parent);
      if (closing) {
        const children = parent.children.map(statusOf).filter((s) => s !== "cancelled");
        if (!isOpen(status) || !children.length || children.some(isOpen)) return;
      } else if (status !== "done") return;
      const next = closing ? "done" : "todo";
      set(parent, next);
      changed.set(parent, next);
    }
  }

  /* ---------- links ---------- */

  setParent(task: Task, parent: Task | null): void {
    if (parent) {
      const nested = this.node(task).task.nestedUnder;
      if (nested === parent.line) return;
      if (nested !== null) throw new EditError("This task is nested under another one. Outdent it first.");
      if (task === parent) throw new EditError("A task can't be its own parent.");
    }
    const id = parent && this.ensureId(parent);
    this.setFields(task, { parent: id });
    this.refuseNewCycles();
  }

  /** Compares with the cycles that were there already, so those can still be edited away. */
  refuseNewCycles(): void {
    const cycles = (tree: TaskTree) => tree.warnings.filter((w) => w.kind === "dependency-cycle" || w.kind === "parent-cycle");
    const before = new Set(cycles(this.tree).map((w) => `${w.kind}:${w.line}`));
    const after = cycles(buildTree(this.parse(this.lines.join("\n")).tasks));
    if (after.some((w) => !before.has(`${w.kind}:${w.line}`))) {
      throw new EditError("That link would make tasks wait on each other in a circle.");
    }
  }

  /* ---------- structure ---------- */

  private newLine(indent: string, { text, fields, status = "todo" }: NewTask): string {
    const title = text.replace(/\s+/g, " ").trim();
    if (!title) throw new EditError("The task needs some text.");
    const line = `${indent}- [${this.context.syntax.statusChars.todo}] ${title}`;
    return setStatus(fields ? setFields(line, fields, this.context.syntax) : line, status, this.context.syntax, this.context.today);
  }

  /** Inserts after line `at`, matching the note's line endings. */
  insertAfter(at: number, added: string[]): void {
    const eol = this.lines[0]?.endsWith("\r") ? "\r" : "";
    const lines = added.map((line) => line + eol);
    if (at === this.lines.length - 1 && eol) {
      // The last line has no line ending of its own to hand over.
      lines[lines.length - 1] = added[added.length - 1] ?? "";
      this.update(at, (raw) => (raw.endsWith(eol) ? raw : raw + eol));
    }
    this.lines.splice(at + 1, 0, ...lines);
  }

  addTask(section: string | null | undefined, task: NewTask): void {
    this.insertInSection(section, [this.newLine("", task)]);
  }

  /** Adds top-level lines at the end of a section, above the first heading (null), or at the end of the note. */
  insertInSection(section: string | null | undefined, block: string[]): void {
    const { sections } = this.note;
    const heading = section === null ? undefined : section === undefined ? sections[sections.length - 1] : sections.find((s) => s.title === section);
    if (section != null && !heading) throw new EditError(`The section "${section}" is no longer in the note.`);
    const next = sections.find((s) => s.line > (heading?.line ?? -1));
    let at = (next?.line ?? this.lines.length) - 1;
    while (at > (heading?.line ?? -1) && isBlank(this.lines[at])) at--;

    const inList = this.note.tasks.some((t) => t.line <= at && at <= t.endLine);
    const added = at < 0 || inList || at === heading?.line ? [...block] : ["", ...block];
    if (next && !isBlank(this.lines[at + 1])) added.push("");
    this.insertAfter(at, added);
  }

  /** Indentation for a new child: that of its siblings, else one level deeper. */
  childIndent(parent: Task): string {
    const child = this.note.tasks.find((t) => t.nestedUnder === parent.line);
    return child?.parsed.indent ?? parent.parsed.indent + this.note.indentUnit;
  }

  addSubtask(parent: Task, task: NewTask): void {
    const line = this.newLine(this.childIndent(parent), task);
    // A done parent can't have open work under it.
    if (parent.parsed.status === "done") this.setStatus(parent, "todo");
    this.insertAfter(parent.endLine, [line]);
  }

  private siblings(task: Task): Task[] {
    return this.note.tasks.filter((t) => t.nestedUnder === task.nestedUnder && t.section === task.section);
  }

  /** The task's lines, re-indented from its own level to `indent`. */
  private block(task: Task, indent: string): string[] {
    const old = task.parsed.indent;
    return this.lines
      .slice(task.line, task.endLine + 1)
      .map((line) => (line.startsWith(old) && !isBlank(line) ? indent + line.slice(old.length) : line));
  }

  private onlyBlankBetween(first: Task, second: Task): boolean {
    return this.lines.slice(first.endLine + 1, second.line).every(isBlank);
  }

  indent(task: Task): void {
    const siblings = this.siblings(task);
    const above = siblings[siblings.indexOf(task) - 1];
    if (!above || !this.onlyBlankBetween(above, task)) throw new EditError("There is no task directly above to indent under.");
    // Nesting decides the parent from here on, so a link would only contradict it.
    if (task.parsed.fields.parent !== undefined) this.setFields(task, { parent: null });
    this.lines.splice(task.line, task.endLine - task.line + 1, ...this.block(task, this.childIndent(above)));
    this.refuseNewCycles();
  }

  outdent(task: Task): void {
    const parent = this.note.tasks.find((t) => t.line === task.nestedUnder);
    if (task.parsed.fields.parent !== undefined) this.setFields(task, { parent: null });
    else if (!parent) throw new EditError("This task is already at the top level.");
    if (!parent) return;
    // Below the parent's other children: in place, the ones after it would become its own.
    const block = this.block(task, parent.parsed.indent);
    const after = this.lines.slice(task.endLine + 1, parent.endLine + 1);
    this.replaceRange(task.line, parent.endLine, [...after, ...block]);
  }

  reorder(task: Task, direction: "up" | "down"): void {
    const siblings = this.siblings(task);
    const other = siblings[siblings.indexOf(task) + (direction === "up" ? -1 : 1)];
    if (!other || other.parsed.indent !== task.parsed.indent) throw new EditError(`There is no task to move ${direction} past.`);
    const [first, second] = direction === "up" ? [other, task] : [task, other];
    const between = this.lines.slice(first.endLine + 1, second.line);
    this.replaceRange(first.line, second.endLine, [
      ...this.lines.slice(second.line, second.endLine + 1), ...between, ...this.lines.slice(first.line, first.endLine + 1),
    ]);
  }

  place(task: Task, beside: Task, position: "before" | "after"): void {
    const siblings = this.siblings(task);
    if (task === beside || !siblings.includes(beside) || beside.parsed.indent !== task.parsed.indent) throw new EditError("Tasks can only be reordered next to each other in one section.");
    const block = this.lines.slice(task.line, task.endLine + 1);
    if (task.line < beside.line) {
      const last = position === "after" ? beside.endLine : beside.line - 1;
      this.replaceRange(task.line, last, [...this.lines.slice(task.endLine + 1, last + 1), ...block]);
    } else {
      const first = position === "before" ? beside.line : beside.endLine + 1;
      this.replaceRange(first, task.endLine, [...block, ...this.lines.slice(first, task.line)]);
    }
  }

  /** Moves the subtree under a heading of this note, and returns the new text. */
  moveToSection(task: Task, section: string | null | undefined, change?: TaskChange): string {
    if (change) this.edit(task, change);
    if (section !== undefined && section === task.section) return this.text();
    const parent = this.note.tasks.find((t) => t.line === task.nestedUnder);
    // Under another heading only a link can keep it with its parent.
    if (parent) this.setFields(task, { parent: this.ensureId(parent) });
    const block = this.block(task, "").map((line) => line.replace(/\r$/, ""));
    this.removeLines(task.line, task.endLine);
    const rest = new NoteEdit(this.text(), this.context);
    rest.insertInSection(section, block);
    return rest.text();
  }

  /** Removes lines, without leaving a stray ending on what becomes the last line. */
  removeLines(from: number, to: number): void {
    const atEnd = to === this.lines.length - 1;
    this.lines.splice(from, to - from + 1);
    if (atEnd && this.lines.length) this.update(this.lines.length - 1, (raw) => raw.replace(/\r$/, ""));
  }

  /** Puts the same lines back in another order, keeping a final line without an ending last. */
  private replaceRange(from: number, to: number, lines: string[]): void {
    if (this.lines[0]?.endsWith("\r") && to === this.lines.length - 1 && !this.lines[to]?.endsWith("\r")) {
      lines = lines.map((line, i) => line.replace(/\r$/, "") + (i < lines.length - 1 ? "\r" : ""));
    }
    this.lines.splice(from, to - from + 1, ...lines);
  }

  /** Removes the task with everything nested in it, and links its blockers to its dependents. */
  delete(task: Task): void {
    const inside = (t: Task) => t.line >= task.line && t.line <= task.endLine;
    const removed = new Map<string, TaskNode>();
    for (const [id, node] of this.tree.byId) if (inside(node.task)) removed.set(id, node);

    /** The IDs that take the place of a removed one, looking through other removed tasks. */
    const replacement = (id: string, seen: Set<string>): string[] => {
      const node = removed.get(id);
      if (!node) return [id];
      if (seen.has(id)) return [];
      seen.add(id);
      return (node.task.parsed.fields.dependsOn ?? []).flatMap((next) => replacement(next, seen));
    };
    for (const other of this.note.tasks) {
      if (inside(other)) continue;
      const { dependsOn, parent, id } = other.parsed.fields;
      if (dependsOn?.some((dep) => removed.has(dep))) {
        const next = new Set(dependsOn.flatMap((dep) => replacement(dep, new Set())));
        if (id !== undefined) next.delete(id);
        this.setFields(other, { dependsOn: [...next] });
      }
      if (parent !== undefined && removed.has(parent)) this.setFields(other, { parent: null });
    }
    this.removeLines(task.line, task.endLine);
  }
}
