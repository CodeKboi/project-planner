import { daysBetween, isIsoDate } from "../lib/dates";
import { t } from "../lib/i18n";
import { makeId } from "../lib/ids";
import { columns, convertHeader, headerEnd, nestedFrom, parseLine, parseMilestones, parseNote } from "../lib/parser";
import { cascade, type Move, moveOf, readableEnd, replaceDates, type RescheduleOptions, shiftedDates } from "../lib/reschedule";
import { fieldsToEmoji, setFields, setStatus, setTag, setTitle, stamp } from "../lib/serializer";
import { buildTree, subtree } from "../lib/tree";
import type { FieldEdits, Intent, IsoDate, Milestone, NewTask, ParsedLine, Shift, Status, SyntaxOptions, Task, TaskChange, TaskNode, TaskRef, TaskTree } from "../lib/types";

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
export type LocalIntent = Exclude<Intent, { type: "promote" | "mergeBack" | "addCompanion" }>;

/** A note's new text, and what moved along with the edit. */
export interface Applied {
  text: string;
  shifted?: Shift;
}

export const applyIntent = (text: string, intent: LocalIntent, context: WriteContext): string => runIntent(text, intent, context).text;

/** Applies one intent to a note's text. Pure; throws EditError and changes nothing if it can't. */
export function runIntent(text: string, intent: LocalIntent, context: WriteContext): Applied {
  const note = new NoteEdit(text, context);
  switch (intent.type) {
    case "edit":
      note.editAndFollow(note.find(intent.task), intent);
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
      if (task === on) throw new EditError(t("A task can't wait on itself."));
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
      return note.result(note.moveToSection(note.find(intent.task), intent.to.section, intent.change));
    case "shiftTask":
      note.shift(note.find(intent.task), intent.days);
      break;
    case "rescheduleDependents":
      note.rescheduleDependents(note.find(intent.task), intent.oldEnd);
      break;
    case "acceptDates":
      for (const { task, start, end } of intent.dates) note.acceptDates(note.find(task), start, end);
      break;
    case "moveMilestone":
      return { text: moveMilestone(text, intent.milestone, intent.date) };
    case "fieldsToEmoji":
      for (const { line } of note.note.tasks) note.update(line, (raw) => fieldsToEmoji(raw, context.syntax));
      break;
    case "convertProject":
      return { text: convertHeader(text) ?? text };
    case "setParentProject":
      return { text: setParentProject(text, intent.id) };
  }
  return note.result(note.text());
}

const isOpen = (status: Status) => status === "todo" || status === "in-progress";
/** Setting the progress of an open task to 100 also ticks it. */
export const completes = ({ status, fields }: ParsedLine, edits: FieldEdits | undefined): boolean =>
  isOpen(status) && (edits?.progress ?? 0) >= 100 && (fields.progress ?? 0) < 100;
const isBlank = (line: string | undefined) => !line?.trim();

/** Points the header's `parent_project` at another ID. */
function setParentProject(text: string, id: string): string {
  const pattern = /^(\s*parent_project::?[ \t]*)([^\r\n]*?)([ \t]*\r?)$/m;
  if (!pattern.test(text)) throw new EditError(t("The note has no parent project."));
  return text.replace(pattern, (_, key: string, _old: string, end: string) => key + id + end);
}

/** Replaces the date of a milestone in the frontmatter, and nothing else. */
function moveMilestone(text: string, { line, raw, name }: Milestone, date: IsoDate): string {
  if (!isIsoDate(date)) throw new EditError(t("\"{date}\" is not a date.", { date }));
  // Dates are often alike, so the line alone could be that of another milestone by now.
  const same = parseMilestones(text).filter((other) => other.raw === raw && other.name === name);
  const target = same.find((other) => other.line === line) ?? (same.length === 1 ? same[0] : undefined);
  if (!target) throw new EditError(t("The milestone changed in the note, so nothing was written. Try again."));
  const lines = text.split("\n");
  lines[target.line] = raw.slice(0, target.column) + date + raw.slice(target.column + target.date.length);
  return lines.join("\n");
}

export interface TypedShift {
  lines: { line: number; before: string; after: string }[];
  shifted?: Shift;
}
/**
 * What moves along when a line of the text in an editor is replaced by `typed`, apart from that line.
 * `oldEnd` is the end from before the typing began: by now the old date is usually deleted.
 */
export function shiftAfterTyping(text: string, line: number, typed: string, oldEnd: IsoDate | undefined, context: WriteContext): TypedShift {
  const old = text.split("\n", line + 1)[line] ?? "";
  const [before, after] = [parseLine(old)?.fields, parseLine(typed)?.fields];
  // Most picks aren't dates, and need no look at the rest of the note.
  if (!before || !after || !oldEnd || (["start", "end", "due"] as const).every((key) => before[key] === after[key])) return { lines: [] };
  const note = new NoteEdit(text, context);
  const task = note.node({ line }).task;
  note.update(line, () => typed);
  note.followFrom(task, oldEnd);
  const lines = text.split("\n").flatMap((raw, i) => {
    const now = note.lines[i] ?? "";
    return i === line || now === raw ? [] : [{ line: i, before: raw, after: now }];
  });
  return { lines, shifted: note.shifted };
}

/** Brings parents' own progress and dates in line with their subtasks, if the user wants that. */
export function withRollups(text: string, context: WriteContext): string {
  if (!context.writeRollups) return text;
  const lines = text.split("\n");
  const { tasks } = parseNote(text, undefined, context.syntax.statusChars);
  const parents = [...buildTree(tasks).byLine.values()].filter((node) => node.rollup.childTotal > 0);
  // Without their own dates, so that the span of the subtasks shows. Those that have none keep theirs.
  const hasDates = (node: TaskNode): boolean =>
    node.children.some((child) => child.task.parsed.status !== "cancelled" && (child.rollup.start !== undefined || child.rollup.end !== undefined || hasDates(child)));
  const isParent = new Set(parents.filter(hasDates).map((node) => node.task.line));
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

/** Indentation for a child of a list item: one level, or more if its marker is wide, as in "10.". */
export function indentBelow(line: string, indent: string, unit: string): string {
  const from = nestedFrom(indent + line.trimStart()) ?? 0;
  return columns(indent + unit) >= from ? indent + unit : " ".repeat(from);
}

/** A line with its indentation changed from `old` to `indent`, as wide as before beyond that. */
export function reindent(line: string, old: string, indent: string): string {
  if (isBlank(line)) return line;
  const lead = /^[ \t]*/.exec(line)?.[0] ?? "";
  const beyond = Math.max(0, columns(line) - columns(old));
  let rest = line.startsWith(old) ? lead.slice(old.length) : " ".repeat(beyond);
  // A tab is as wide as where it starts lets it be.
  if (columns(indent + rest) !== columns(indent) + beyond) rest = " ".repeat(beyond);
  return indent + rest + line.slice(lead.length);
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
  /** Tasks that moved along with the edit. */
  shifted?: Shift;

  constructor(text: string, private readonly context: WriteContext) {
    this.note = this.parse(text);
    this.tree = buildTree(this.note.tasks);
    this.lines = text.split("\n");
  }

  text(): string {
    return this.lines.join("\n");
  }

  /** Roll-ups come last, so that they include the shifted dates. */
  result(text: string): Applied {
    const after = withRollups(text, this.context);
    return this.shifted ? { text: after, shifted: this.shifted } : { text: after };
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
    throw new EditError(t("The task changed in the note, so nothing was written. Try again."));
  }

  node(task: { line: number }): TaskNode {
    const node = this.tree.byLine.get(task.line);
    if (!node) throw new EditError(t("The task could not be found."));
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
      if (this.tree.byId.get(existing)?.task !== task) throw new EditError(t("The ID \"{id}\" is used by more than one task.", { id: existing }));
      return existing;
    }
    const id = makeId(task.parsed.title, this.tree.byId.keys());
    this.setFields(task, { id });
    return id;
  }

  edit(task: Task, change: TaskChange): void {
    if (change.text !== undefined) this.update(task.line, (raw) => setTitle(raw, change.text ?? ""));
    // Status first: it completes progress, which an explicit value must override.
    const status = change.status ?? (completes(task.parsed, change.fields) ? "done" : undefined);
    if (status) this.setStatus(task, status, change.completeChildren);
    const { tag } = change;
    if (tag) this.update(task.line, (raw) => setTag(raw, tag));
    if (!change.fields) return;
    this.setFields(task, change.fields);
    if (change.fields.dependsOn || change.fields.parent) this.refuseNewCycles();
  }

  /** An edit whose change of dates shifts the tasks downstream. */
  editAndFollow(task: Task, change: TaskChange): void {
    this.edit(task, change);
    const { start, end, due } = change.fields ?? {};
    if (start !== undefined || end !== undefined || due !== undefined) this.follow(task);
  }

  /* ---------- dates ---------- */

  private get rescheduling(): RescheduleOptions {
    return { workingDays: this.context.workingDays ?? false, writeRollups: this.context.writeRollups };
  }

  /** The tasks as their lines are now, as long as no lines were added, moved or indented. */
  private currentTree(): TaskTree {
    return buildTree(this.note.tasks.map((task) => {
      const raw = this.lines[task.line] ?? "";
      const parsed = raw === task.parsed.raw ? task.parsed : parseLine(raw, this.context.syntax.statusChars);
      return parsed ? { ...task, parsed } : task;
    }));
  }

  private apply(tree: TaskTree, move: Move): void {
    const { edits, shifted } = cascade(tree, move, this.rescheduling);
    for (const [{ task }, dates] of edits) this.update(task.line, () => replaceDates(task.parsed, dates));
    this.shifted = shifted;
  }

  /** Shifts what is downstream of a task whose line was changed, by the change of its end. */
  follow(task: Task): void {
    const tree = this.currentTree();
    const root = tree.byLine.get(task.line);
    // Both ends are worked out from the tree of now, so that only the dates count and not, say, a new status.
    const move = root && moveOf(root, task.parsed, this.rescheduling);
    if (move) this.apply(tree, move);
  }

  /** Same, with a known old end instead of the one in the note. */
  followFrom(task: Task, oldEnd: IsoDate): void {
    const tree = this.currentTree();
    const root = tree.byLine.get(task.line);
    const end = root && readableEnd(root, root.task.parsed, this.rescheduling);
    const days = end ? daysBetween(oldEnd, end, this.rescheduling.workingDays) : 0;
    if (root && days) this.apply(tree, { root, days, oldEnd, withSubtree: false });
  }

  shift(task: Task, days: number): void {
    if (!days) return;
    const node = this.node(task);
    const { fields, invalid } = task.parsed;
    const { workingDays } = this.rescheduling;
    const edits = shiftedDates(fields, days, workingDays);
    // It ends on its due date, which stays, so from now on it needs an end of its own.
    if (!fields.end && !invalid.includes("end") && !node.rollup.datesRolledUp) {
      const { end } = shiftedDates({ end: fields.due }, days, workingDays);
      if (end) edits.end = end;
    }
    const canMove = ({ task: { parsed } }: TaskNode) => isOpen(parsed.status) && Object.keys(shiftedDates(parsed.fields, days, workingDays)).length > 0;
    if (!Object.keys(edits).length && !subtree(node).some((other) => other !== node && canMove(other))) {
      throw new EditError(t("The task has no dates to move."));
    }
    this.setFields(task, edits);
    const tree = this.currentTree();
    const root = tree.byLine.get(task.line);
    if (root) this.apply(tree, { root, days, oldEnd: readableEnd(root, task.parsed, this.rescheduling), withSubtree: true });
  }

  rescheduleDependents(task: Task, oldEnd: IsoDate): void {
    const root = this.node(task);
    const end = readableEnd(root, task.parsed, this.rescheduling);
    if (!end || !isIsoDate(oldEnd)) throw new EditError(t("The task has no end date to go by."));
    const days = daysBetween(oldEnd, end, this.rescheduling.workingDays);
    if (days) this.apply(this.tree, { root, days, oldEnd, withSubtree: false });
  }

  acceptDates(task: Task, start: IsoDate, end: IsoDate): void {
    const { fields, invalid, title } = task.parsed;
    if ((["start", "end", "due"] as const).some((key) => fields[key] !== undefined || invalid.includes(key))) {
      throw new EditError(t("\"{task}\" has a date in the note by now, so nothing was written. Try again.", { task: title }));
    }
    this.setFields(task, { start, end });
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
      if (nested !== null) throw new EditError(t("This task is nested under another one. Outdent it first."));
      if (task === parent) throw new EditError(t("A task can't be its own parent."));
    }
    const id = parent && this.ensureId(parent);
    this.setFields(task, { parent: id });
    this.refuseNewCycles();
  }

  /** Compares with the cycles that were there already, so those can still be edited away. */
  refuseNewCycles(): void {
    const cycles = (tree: TaskTree) => tree.warnings.filter((w) => w.kind === "dependency-cycle" || w.kind === "parent-cycle");
    const before = new Set(cycles(this.tree).map((w) => `${w.kind}:${w.line}`));
    const after = cycles(buildTree(this.parse(this.text()).tasks));
    if (after.some((w) => !before.has(`${w.kind}:${w.line}`))) {
      throw new EditError(t("That link would make tasks wait on each other in a circle."));
    }
  }

  /* ---------- structure ---------- */

  private newLine(indent: string, { text, fields, status = "todo" }: NewTask): string {
    const title = text.replace(/\s+/g, " ").trim();
    if (!title) throw new EditError(t("The task needs some text."));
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
    if (section != null && !heading) throw new EditError(t("The section \"{section}\" is no longer in the note.", { section }));
    const next = sections.find((s) => s.line > (heading?.line ?? -1));
    let at = (next?.line ?? this.lines.length) - 1;
    while (at > (heading?.line ?? -1) && isBlank(this.lines[at])) at--;
    // Above its header, a task would end the project.
    at = Math.max(at, headerEnd(this.lines));

    const inList = this.note.tasks.some((t) => t.line <= at && at <= t.endLine);
    const added = at < 0 || inList || at === heading?.line ? [...block] : ["", ...block];
    if (at + 1 < this.lines.length && !isBlank(this.lines[at + 1])) added.push("");
    this.insertAfter(at, added);
  }

  /** Indentation for a new child: that of its siblings, else one level deeper. */
  childIndent(parent: Task): string {
    const child = this.note.tasks.find((t) => t.nestedUnder === parent.line);
    return child?.parsed.indent ?? indentBelow(parent.parsed.raw, parent.parsed.indent, this.note.indentUnit);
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
    return this.lines.slice(task.line, task.endLine + 1).map((line) => reindent(line, task.parsed.indent, indent));
  }

  private onlyBlankBetween(first: Task, second: Task): boolean {
    return this.lines.slice(first.endLine + 1, second.line).every(isBlank);
  }

  indent(task: Task): void {
    const siblings = this.siblings(task);
    const above = siblings[siblings.indexOf(task) - 1];
    if (!above || !this.onlyBlankBetween(above, task)) throw new EditError(t("There is no task directly above to indent under."));
    // Nesting decides the parent from here on, so a link would only contradict it.
    if (task.parsed.fields.parent !== undefined) this.setFields(task, { parent: null });
    this.lines.splice(task.line, task.endLine - task.line + 1, ...this.block(task, this.childIndent(above)));
    this.refuseNewCycles();
  }

  outdent(task: Task): void {
    const parent = this.note.tasks.find((t) => t.line === task.nestedUnder);
    if (task.parsed.fields.parent !== undefined) this.setFields(task, { parent: null });
    else if (!parent) throw new EditError(t("This task is already at the top level."));
    if (!parent) return;
    // Below the parent's other children: in place, the ones after it would become its own.
    const block = this.block(task, parent.parsed.indent);
    const after = this.lines.slice(task.endLine + 1, parent.endLine + 1);
    this.replaceRange(task.line, parent.endLine, [...after, ...block]);
  }

  reorder(task: Task, direction: "up" | "down"): void {
    const siblings = this.siblings(task);
    const other = siblings[siblings.indexOf(task) + (direction === "up" ? -1 : 1)];
    if (!other || other.parsed.indent !== task.parsed.indent) {
      throw new EditError(direction === "up" ? t("There is no task to move up past.") : t("There is no task to move down past."));
    }
    const [first, second] = direction === "up" ? [other, task] : [task, other];
    const between = this.lines.slice(first.endLine + 1, second.line);
    this.replaceRange(first.line, second.endLine, [
      ...this.lines.slice(second.line, second.endLine + 1), ...between, ...this.lines.slice(first.line, first.endLine + 1),
    ]);
  }

  place(task: Task, beside: Task, position: "before" | "after"): void {
    const siblings = this.siblings(task);
    if (task === beside || !siblings.includes(beside) || beside.parsed.indent !== task.parsed.indent) throw new EditError(t("Tasks can only be reordered next to each other in one section."));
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
    if (change) this.editAndFollow(task, change);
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
