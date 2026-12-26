import { makeId } from "../lib/ids";
import { columns, inertLines, nestedFrom, parseNote } from "../lib/parser";
import { setTitle } from "../lib/serializer";
import { subtree } from "../lib/tree";
import type { FieldEdits, Intent, Shift, TaskNode } from "../lib/types";
import { indentBelow, NoteEdit, reindent, runIntent, withRollups, type WriteContext } from "./apply";

/** A note before and after an edit. Null means it doesn't exist. */
export interface FileChange {
  path: string;
  before: string | null;
  after: string | null;
  /** Tasks that moved along with the edit. */
  shifted?: Shift;
}

/** The notes an intent reads and writes, the one that receives tasks first. */
export function pathsOf(intent: Intent): string[] {
  switch (intent.type) {
    case "moveTask":
      return [...new Set([intent.to.path, intent.task.path])];
    case "mergeBack":
      return [intent.task.path, intent.subPath];
    case "addSubtask":
      return [intent.parent.path];
    case "addTask":
    case "reconcile":
    case "setParentProject":
    case "convertProject":
    case "fieldsToEmoji":
    case "acceptDates":
    case "moveMilestone":
      return [intent.path];
    default:
      return [intent.task.path];
  }
}

/** Applies an intent that involves more than one note. */
export function applyAcross(intent: Intent, read: (path: string) => string, context: WriteContext): FileChange[] {
  const change = (path: string, after: string | null): FileChange => ({ path, before: read(path), after: after === null ? null : withRollups(after, context) });
  switch (intent.type) {
    case "promote": {
      const { source, created } = promote(intent, read(intent.task.path), context);
      return [{ path: intent.newPath, before: null, after: created }, change(intent.task.path, source)];
    }
    case "addCompanion": {
      const note = new NoteEdit(read(intent.task.path), context);
      const task = note.find(intent.task);
      note.update(task.line, (raw) => setTitle(raw, `${task.parsed.title} [[${baseName(intent.newPath)}]]`.trim()));
      return [{ path: intent.newPath, before: null, after: intent.content }, change(intent.task.path, note.text())];
    }
    case "mergeBack":
      return [change(intent.task.path, mergeBack(intent, read, context)), change(intent.subPath, null)];
    case "moveTask": {
      if (intent.to.path === intent.task.path) break;
      const { source, target } = moveAcross(intent, read, context);
      return [change(intent.to.path, target), change(intent.task.path, source)];
    }
  }
  const [path = ""] = pathsOf(intent);
  const { text, shifted } = runIntent(read(path), intent, context);
  return [{ path, before: read(path), after: text, ...(shifted && { shifted }) }];
}

/* ---------- moving to another note ---------- */

function moveAcross(intent: Extract<Intent, { type: "moveTask" }>, read: (path: string) => string, context: WriteContext) {
  const { task: ref, to, change } = intent;
  const source = new NoteEdit(read(ref.path), context);
  const target = new NoteEdit(read(to.path), context);
  const task = source.find(ref);
  if (change) source.edit(task, change);
  const node = source.node(task);
  const lines = new Transfer(source, new Set(subtree(node)), [...target.tree.byId.keys()], target.note.indentUnit).take([node], "");
  target.insertInSection(to.section, lines);
  return { source: source.text(), target: target.text() };
}

/** The dependencies between a subtree and the tasks it would leave behind. */
export function linksCutByMove(node: TaskNode, withNode = true): { task: TaskNode; on: TaskNode }[] {
  const moved = new Set(subtree(node));
  if (!withNode) moved.delete(node);
  return [...moved].flatMap((task) => [
    ...task.blockers.filter((on) => !moved.has(on)).map((on) => ({ task, on })),
    ...task.dependents.filter((dependent) => !moved.has(dependent)).map((dependent) => ({ task: dependent, on: task })),
  ]);
}

/** Takes tasks out of one note, ready to be put into another. */
class Transfer {
  private readonly inert: boolean[];

  constructor(
    private readonly note: NoteEdit,
    private readonly moved: Set<TaskNode>,
    /** IDs that already mean something else in the other note. */
    taken: string[],
    private readonly unit: string,
  ) {
    this.inert = inertLines(note.lines);
    const used = new Set([...taken, ...[...note.tree.byId].filter(([, node]) => moved.has(node)).map(([id]) => id)]);
    const clash = new Set(taken);
    const renamed = new Map<string, string>();
    for (const [id, node] of note.tree.byId) {
      if (!moved.has(node) || !clash.has(id)) continue;
      const next = makeId(id, used);
      used.add(next);
      renamed.set(id, next);
    }
    for (const node of note.tree.byLine.values()) this.fixLinks(node, renamed);
  }

  /** Dependencies can't cross notes. Linked subtasks are nested on the way, so their link goes too. */
  private fixLinks(node: TaskNode, renamed: Map<string, string>): void {
    const { id, dependsOn, parent } = node.task.parsed.fields;
    const inside = this.moved.has(node);
    const edits: FieldEdits = {};
    if (dependsOn) {
      const kept = dependsOn.filter((dep) => {
        const on = this.note.tree.byId.get(dep);
        return on ? this.moved.has(on) === inside : !inside;
      });
      const next = inside ? kept.map((dep) => renamed.get(dep) ?? dep) : kept;
      if (next.join() !== dependsOn.join()) edits.dependsOn = next;
    }
    if (inside && id !== undefined && renamed.has(id)) edits.id = renamed.get(id);
    if (inside && parent !== undefined) edits.parent = null;
    if (Object.keys(edits).length) this.note.setFields(node.task, edits);
  }

  private heads(): TaskNode[] {
    const lines = new Set([...this.moved].map(({ task }) => task.line));
    return [...this.moved].filter(({ task }) => task.nestedUnder === null || !lines.has(task.nestedUnder));
  }
  /** How many lines go away above a line that stays. */
  linesAbove(line: number): number {
    return this.heads().reduce((sum, { task }) => sum + (task.line < line ? task.endLine - task.line + 1 : 0), 0);
  }

  /** The tasks' lines at `indent`. Everything moved is gone from the note afterwards. */
  take(tops: TaskNode[], indent: string): string[] {
    const lines = tops.flatMap((node) => this.render(node, indent));
    const heads = this.heads();
    for (const { task } of heads.sort((a, b) => b.task.line - a.task.line)) this.note.removeLines(task.line, task.endLine);
    return lines;
  }

  /** A subtree as nested lines, linked subtasks included, in the other note's indentation. */
  private render(top: TaskNode, indent: string): string[] {
    const { line, endLine } = top.task;
    const within = subtree(top).filter((node) => node.task.line >= line && node.task.line <= endLine);
    const lines: string[] = [];
    const heads = new Map<number, string>();
    /** The list items around the current line, with their old and new indentation. */
    let around: { from: number; old: string; now: string; raw: string }[] = [];
    for (let i = line; i <= endLine; i++) {
      const raw = (this.note.lines[i] ?? "").replace(/\r$/, "");
      const old = /^[ \t]*/.exec(raw)?.[0] ?? "";
      const from = this.inert[i] && i !== line ? null : nestedFrom(raw);
      if (from !== null) {
        around = around.filter((item) => columns(old) >= item.from);
        const parent = around[around.length - 1];
        const now = parent ? indentBelow(parent.raw, parent.now, this.unit) : indent;
        around.push({ from, old, now, raw });
        lines.push(now + raw.slice(old.length));
        heads.set(i, now);
      } else if (!raw.trim()) lines.push("");
      else {
        const item = [...around].reverse().find((other) => columns(raw) > columns(other.old)) ?? around[0];
        const deeper = item ? reindent(raw, item.old, "") : raw.trimStart();
        lines.push((item?.now ?? indent) + this.convert(deeper));
      }
      // Below everything that is nested in the same place, the deepest first.
      for (const node of within.filter((n) => n.task.endLine === i).sort((a, b) => b.task.line - a.task.line)) {
        const below = indentBelow(node.task.parsed.raw, heads.get(node.task.line) ?? indent, this.unit);
        for (const child of node.children) if (child.task.nestedUnder === null) lines.push(...this.render(child, below));
      }
    }
    return lines;
  }

  private convert(line: string): string {
    const from = this.note.note.indentUnit;
    let levels = 0;
    while (line.startsWith(from)) {
      line = line.slice(from.length);
      levels++;
    }
    return this.unit.repeat(levels) + line;
  }
}

/* ---------- sub-projects ---------- */

/** Text without the indentation that all of it has, and without blank lines around it. Lines up to `edge` deep don't count. */
function dedent(lines: string[], edge = -1): string[] {
  const text = lines.map((line) => line.replace(/\r$/, ""));
  while (text.length && !text[0]?.trim()) text.shift();
  while (text.length && !text[text.length - 1]?.trim()) text.pop();
  const common = " ".repeat(Math.min(...text.filter((line) => line.trim() && columns(line) > edge).map(columns), 1000));
  return text.map((line) => (line.trim() ? reindent(line, common, "") : ""));
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

function promote(intent: Extract<Intent, { type: "promote" }>, text: string, context: WriteContext) {
  const note = new NoteEdit(text, context);
  const task = note.find(intent.task);
  const node = note.node(task);
  const moved = new Set(subtree(node));
  moved.delete(node);
  const transfer = new Transfer(note, moved, [], note.note.indentUnit);
  const at = task.line - transfer.linesAbove(task.line);
  const lines = transfer.take(node.children, "");
  // What is left below the line is its description.
  const left = task.endLine - task.line - node.children.filter((c) => c.task.nestedUnder === task.line).reduce((sum, c) => sum + c.task.endLine - c.task.line + 1, 0);
  const about = dedent(note.lines.slice(at + 1, at + 1 + left), columns(task.parsed.indent));
  if (left > 0) note.removeLines(at + 1, at + left);
  note.update(at, (raw) => setTitle(raw, `${task.parsed.title} [[${baseName(intent.newPath)}]]`.trim()));

  const parts = [`---\nproject: ${intent.projectId}\nparent_project: ${intent.parentId}\n---`, about.join("\n"), lines.join("\n")];
  return { source: note.text(), created: `${parts.filter(Boolean).join("\n\n")}\n` };
}

function mergeBack(intent: Extract<Intent, { type: "mergeBack" }>, read: (path: string) => string, context: WriteContext): string {
  const note = new NoteEdit(read(intent.task.path), context);
  const task = note.find(intent.task);
  const subText = read(intent.subPath);
  const sub = new NoteEdit(subText, context);
  const indent = note.childIndent(task);

  const about = freeText(subText).about.map((line) => (line ? indent + line : ""));
  const all = new Set(sub.tree.byLine.values());
  const lines = new Transfer(sub, all, [...note.tree.byId.keys()], note.note.indentUnit).take(sub.tree.roots, indent);
  note.update(task.line, (raw) => setTitle(raw, withoutLink(task.parsed.title, intent.subPath)));
  note.insertAfter(task.endLine, [...about, ...lines]);
  return note.text();
}

function withoutLink(title: string, path: string): string {
  let removed = false;
  return title.replace(/\s*\[\[([^\]|#]+)[^\]]*\]\]/g, (link, target: string) => {
    if (removed || baseName(target.trim()) !== baseName(path)) return link;
    removed = true;
    return "";
  });
}

/** The text of a project note that isn't part of a task: what comes before the first one, and the rest. */
function freeText(text: string): { about: string[]; rest: string[] } {
  const lines = text.split("\n").map((line) => line.trimEnd());
  const { tasks, sections } = parseNote(text);
  const start = lines[0] === "---" ? lines.indexOf("---", 1) + 1 : 0;
  const first = Math.min(tasks[0]?.line ?? Infinity, sections[0]?.line ?? Infinity, lines.length);
  const isHeader = (line: string) => /^\s*(?:project|project_\w+|parent_project):/.test(line);
  const about = dedent(lines.slice(start, first).filter((line) => !isHeader(line) || !line.includes("::")));
  const properties = lines.slice(1, Math.max(1, start - 1)).filter((line) => line.trim() && !isHeader(line));
  const rest = lines.slice(first).filter((line, i) => line.trim() && !tasks.some((t) => t.line <= first + i && first + i <= t.endLine));
  return { about, rest: [...properties, ...rest].map((line) => line.trim().replace(/^#+\s+/, "")) };
}

/** Headings and other text that have no place in the parent note. */
export const textLostByMerge = (text: string): string[] => freeText(text).rest;

