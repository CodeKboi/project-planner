import { addDays, daysBetween, shiftDate } from "./dates";
import { serializeLine } from "./serializer";
import { subtree } from "./tree";
import type { IsoDate, ParsedLine, Shift, TaskNode, TaskTree } from "./types";

export interface RescheduleOptions {
  workingDays: boolean;
  /** Parents' own dates are only copies of their subtasks', and will be written again. */
  writeRollups: boolean;
}

/** What happened to one task, and is to be passed on to the tasks downstream. */
export interface Move {
  /** Never shifted itself. Its line already has the new dates. */
  root: TaskNode;
  /** How far what waits on it shifts. */
  days: number;
  /** The end it had, to tell how the ends of its parents changed. */
  oldEnd?: IsoDate;
  /** Its open subtasks go along. */
  withSubtree: boolean;
}

export interface Cascade {
  /** New dates per task. Only fields that change. */
  edits: Map<TaskNode, Dates>;
  shifted?: Shift;
}

export type Dates = { start?: IsoDate; end?: IsoDate; due?: IsoDate; scheduled?: IsoDate };
const MOVING = ["start", "end", "scheduled"] as const;

const isOpen = ({ task }: TaskNode) => task.parsed.status === "todo" || task.parsed.status === "in-progress";
const counted = (node: TaskNode) => node.children.filter((child) => child.task.parsed.status !== "cancelled");
const latest = (dates: (IsoDate | undefined)[]) => dates.reduce((a, b) => (a && b ? (a > b ? a : b) : (a ?? b)), undefined);

/** `shiftDate`, in whole weeks where possible. */
export function shiftBy(date: IsoDate, days: number, working: boolean): IsoDate {
  if (!working || Math.abs(days) <= 5) return shiftDate(date, days, working);
  // After one step it is on a working day, from where five of them are a week.
  const step = Math.sign(days);
  const left = Math.abs(days) - 1;
  const weeks = Math.floor(left / 5);
  return shiftDate(addDays(shiftDate(date, step, true), step * weeks * 7), step * (left % 5), true);
}

/** The dates a task gets when it moves. A due date never does. */
export function shiftedDates(dates: Dates, days: number, working: boolean): Dates {
  const edits: Dates = {};
  for (const key of MOVING) {
    const date = dates[key];
    const next = date && shiftBy(date, days, working);
    if (next !== date) edits[key] = next;
  }
  return edits;
}

/** The line with other values for dates it already has: of each field the first readable one, which is the one in effect. */
export function replaceDates(line: ParsedLine, dates: Dates): string {
  const left = new Map(Object.entries(dates));
  const segments = line.segments.map((segment) => {
    const date = segment.kind === "field" && segment.valid ? left.get(segment.key) : undefined;
    if (segment.kind !== "field" || date === undefined) return segment;
    left.delete(segment.key);
    return { ...segment, raw: segment.raw.slice(0, segment.valueStart) + date + segment.raw.slice(segment.valueEnd) };
  });
  return serializeLine({ ...line, segments });
}

/** The end of a task as its roll-up has it, but with other dates of its own or other ends of its children. */
function endWith(node: TaskNode, dates: Dates, { writeRollups }: RescheduleOptions, endOf = (child: TaskNode) => child.rollup.end): IsoDate | undefined {
  const children = counted(node);
  const own = dates.end ?? dates.due;
  if (!children.length) return own;
  const span = latest(children.map(endOf));
  if (writeRollups) return span ?? own;
  return !dates.start && !dates.end && children.some(({ rollup }) => rollup.start ?? rollup.end) ? span : own;
}

/** The end that dependents go by. Undefined as well if there is one that can't be read, because the due date is then not the end. */
export function readableEnd(node: TaskNode, line: ParsedLine, options: RescheduleOptions): IsoDate | undefined {
  return line.invalid.includes("end") ? undefined : endWith(node, line.fields, options);
}

/** Compares a task with its line before an edit. Null if nothing has to follow. */
export function moveOf(root: TaskNode, before: ParsedLine, options: RescheduleOptions): Move | null {
  const now = root.task.parsed;
  const [a, b] = [before.fields, now.fields];
  if (a.start === b.start && a.end === b.end && a.due === b.due) return null;
  const oldEnd = readableEnd(root, before, options);
  const newEnd = readableEnd(root, now, options);
  if (!oldEnd || !newEnd) return null;

  const between = (from: IsoDate | undefined, to: IsoDate | undefined) => (from && to ? daysBetween(from, to, options.workingDays) : 0);
  const byStart = between(a.start, b.start);
  const withSubtree = byStart !== 0 && byStart === between(a.end ?? a.due, b.end ?? b.due);
  const days = withSubtree ? byStart : between(oldEnd, newEnd);
  return days ? { root, days, oldEnd, withSubtree } : null;
}

/**
 * Shifts everything downstream of a move: what waits on the task, on a parent whose end changed
 * with it, or on anything that shifts, and the subtasks of what shifts. Goes on behind tasks that
 * don't move themselves. Amounts only ever grow, up to that of the move, so circles come to an end.
 */
export function cascade(tree: TaskTree, { root, days, oldEnd, withSubtree }: Move, options: RescheduleOptions): Cascade {
  const working = options.workingDays;
  const shifts = new Map<TaskNode, number>();
  const ends = new Map<TaskNode, IsoDate | undefined>();
  const endOf = (node: TaskNode) => {
    const { fields } = node.task.parsed;
    const shift = isOpen(node) ? shifts.get(node) : undefined;
    const end = shift && fields.end ? shiftBy(fields.end, shift, working) : fields.end;
    return endWith(node, { start: fields.start, end, due: fields.due }, options, (child) => ends.get(child));
  };
  for (const top of tree.roots) {
    for (const node of subtree(top).reverse()) ends.set(node, node === root && oldEnd ? oldEnd : endOf(node));
  }
  const before = new Map(ends);

  const queue: TaskNode[] = [];
  /** A task that several blockers reach shifts once, by the larger amount. */
  const reach = (node: TaskNode, amount: number) => {
    if (node === root || Math.abs(amount) <= Math.abs(shifts.get(node) ?? 0)) return;
    shifts.set(node, amount);
    queue.push(node);
  };
  const followParents = (node: TaskNode) => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      const end = endOf(parent);
      if (end === ends.get(parent)) return;
      ends.set(parent, end);
      const was = before.get(parent);
      if (!was || !end) continue;
      const change = daysBetween(was, end, working);
      for (const dependent of parent.dependents) reach(dependent, change);
    }
  };

  if (withSubtree) for (const child of root.children) reach(child, days);
  ends.set(root, endOf(root));
  // With only a start, or subtasks that end later, a task can move without ending on another day.
  const newEnd = ends.get(root);
  const change = oldEnd && newEnd ? daysBetween(oldEnd, newEnd, working) : 0;
  for (const dependent of root.dependents) reach(dependent, change);
  followParents(root);
  // The array grows while it is walked.
  for (const node of queue) {
    const amount = shifts.get(node) ?? 0;
    for (const next of node.children) reach(next, amount);
    for (const next of node.dependents) reach(next, amount);
    ends.set(node, endOf(node));
    followParents(node);
  }

  const own = new Set(withSubtree ? subtree(root) : [root]);
  const edits = new Map<TaskNode, Dates>();
  let count = 0;
  let most = 0;
  for (const [node, amount] of shifts) {
    const dates = isOpen(node) ? shiftedDates(node.task.parsed.fields, amount, working) : {};
    if (!Object.keys(dates).length) continue;
    edits.set(node, dates);
    if (own.has(node)) continue;
    count++;
    if (Math.abs(amount) > Math.abs(most)) most = amount;
  }
  return count ? { edits, shifted: { count, days: most } } : { edits };
}
