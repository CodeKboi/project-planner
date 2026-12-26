import { addDays, daysBetween, isWorkingDay, shiftDate } from "../../lib/dates";
import type { Bar, GanttRow, TaskRow } from "../../lib/ganttTypes";
import type { FieldEdits, IsoDate } from "../../lib/types";

export interface Dates {
  start: IsoDate;
  end: IsoDate;
}
export type Edge = "start" | "end";

/** How many days a bar moves when it is dragged over `delta` calendar days: working days if that setting is on. */
export const moveDays = (bar: Dates, delta: number, working: boolean): number =>
  daysBetween(bar.start, addDays(bar.start, delta), working);

export const shiftDates = ({ start, end }: Dates, days: number, working: boolean): Dates => ({
  start: shiftDate(start, days, working),
  end: shiftDate(end, days, working),
});

/** Moves one edge, which stops at the other. With working days it stays off the weekend. */
export function resize({ start, end }: Dates, edge: Edge, delta: number, working: boolean): Dates {
  if (!delta) return { start, end };
  let to = addDays(edge === "start" ? start : end, delta);
  if (working && !isWorkingDay(to)) to = shiftDate(to, edge === "start" ? 1 : -1, true);
  if (edge === "start") return { start: to > end ? end : to, end };
  return { start, end: to < start ? start : to };
}

/** The fields that make the note match a resized bar, including the side that was only a guess, or both if they were the wrong way round. */
export const resizedFields = ({ guessed }: Bar, edge: Edge, { start, end }: Dates, reversed = false): FieldEdits => ({
  ...(edge === "start" || guessed === "start" || reversed ? { start } : {}),
  ...(edge === "end" || guessed === "end" || reversed ? { end } : {}),
});

/* ---------- reordering rows ---------- */

/** A place between rows, before the row with this index. */
export interface Gap {
  index: number;
  beside: TaskRow;
  position: "before" | "after";
}

/** Rows a task can be placed next to: same parent, same section, and nested the same way. */
const areSiblings = (a: TaskRow, b: TaskRow): boolean =>
  a.project === b.project &&
  a.node.parent === b.node.parent &&
  a.node.task.section === b.node.task.section &&
  a.node.task.nestedUnder === b.node.task.nestedUnder;

/** Index of the first row after a task and the subtasks shown below it. */
function endOf(rows: readonly GanttRow[], index: number): number {
  const row = rows[index];
  let end = index + 1;
  for (let next = rows[end]; row && next?.kind === "task" && next.level > row.level; next = rows[++end]);
  return end;
}

/** Indices of a row and its siblings around it. A sub-project's tasks may have more rows elsewhere, which don't count. */
function siblingsOf(rows: readonly GanttRow[], row: TaskRow): number[] {
  const own = rows.indexOf(row);
  const inBlock = (other: GanttRow | undefined) => other?.kind === "task" && other.level >= row.level;
  let first = own;
  while (inBlock(rows[first - 1])) first--;
  const found: number[] = [];
  for (let i = first; i <= own || inBlock(rows[i]); i++) {
    const other = rows[i];
    if (other?.kind === "task" && other.level === row.level && areSiblings(other, row)) found.push(i);
  }
  return found;
}

/** Every place between the siblings of a row, where it is now included. */
function gapsFor(rows: readonly GanttRow[], row: TaskRow): Gap[] {
  return siblingsOf(rows, row).flatMap((index, i): Gap[] => {
    const beside = rows[index];
    if (beside?.kind !== "task") return [];
    return [...(i ? [] : [{ index, beside, position: "before" as const }]), { index: endOf(rows, index), beside, position: "after" }];
  });
}

export const canReorder = (rows: readonly GanttRow[], row: TaskRow): boolean => siblingsOf(rows, row).length > 1;

/** The place nearest to `at`, a height in rows. Null if that is where the row already is. */
export function gapAt(rows: readonly GanttRow[], row: TaskRow, at: number): Gap | null {
  const own = rows.indexOf(row);
  let best: Gap | null = null;
  for (const gap of gapsFor(rows, row)) if (!best || Math.abs(gap.index - at) < Math.abs(best.index - at)) best = gap;
  return best && best.index !== own && best.index !== endOf(rows, own) ? best : null;
}
