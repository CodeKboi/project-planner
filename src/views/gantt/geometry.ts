import type { Bar } from "../../lib/ganttTypes";

/** Shapes the view, the picture and the print share. All are path data with y counted from the top of the row. */

export const HEADER = 48;
/** Height of a row with a mouse, and with a finger. */
export const ROW = { mouse: 30, touch: 44 };

export const barHeight = (row: number): number => Math.round(row * 0.56);
const round = (value: number) => Math.round(value * 100) / 100;

/** A rectangle with its own corner radius on each side. */
export function box(x: number, y: number, width: number, height: number, left: number, right = left): string {
  const w = Math.max(0, width);
  const l = round(Math.min(left, w / 2, height / 2));
  const r = round(Math.min(right, w / 2, height / 2));
  const [x1, x2, y2] = [round(x), round(x + w), round(y + height)];
  return `M${x1 + l} ${y}H${x2 - r}q${r} 0 ${r} ${r}V${y2 - r}q0 ${r} ${-r} ${r}H${x1 + l}q${-l} 0 ${-l} ${-l}V${y + l}q0 ${-l} ${l} ${-l}Z`;
}

/** `soft` is what is left to do, `solid` what is done, `outline` a suggestion. */
export interface Shape {
  tone: "soft" | "solid" | "outline";
  d: string;
}

/** What a task's bar is made of. A parent gets a thin bar with bracket ends. */
export function barShapes(bar: Bar, summary: boolean, x: number, width: number, row: number): Shape[] {
  const w = Math.max(width, 3);
  const done = (w * bar.progress) / 100;
  const height = barHeight(row);
  const top = Math.round((row - height) / 2);
  if (!summary) {
    const whole = box(x, top, w, height, 4);
    if (bar.kind === "suggested") return [{ tone: "outline", d: whole }];
    const shapes: Shape[] = [{ tone: "soft", d: whole }];
    // The done part is rounded on the right only once it gets there.
    if (done > 0) shapes.push({ tone: "solid", d: box(x, top, done, height, 4, bar.progress >= 100 ? 4 : 0) });
    return shapes;
  }
  const thin = Math.round(height * 0.42);
  const notch = round(Math.min(7, w / 2));
  const [x1, x2, y, foot] = [round(x), round(x + w), top + 1, top + height - 1];
  if (bar.kind === "suggested") {
    const d = `M${x1} ${y}H${x2}V${foot}L${round(x2 - notch)} ${y + thin}H${round(x1 + notch)}L${x1} ${foot}Z`;
    return [{ tone: "outline", d }];
  }
  const shapes: Shape[] = [
    { tone: "soft", d: box(x, y, w, thin, 0) },
    { tone: "solid", d: `M${x1} ${foot}V${y}h${notch}v${thin}ZM${x2} ${foot}V${y}h${-notch}v${thin}Z` },
  ];
  if (done > notch) shapes.push({ tone: "solid", d: box(x, y, done, thin, 0) });
  return shapes;
}

/** A flag at the end of the due day. */
export function dueShape(x: number, row: number): string {
  const height = barHeight(row) + 6;
  const top = Math.round((row - height) / 2);
  return `M${round(x - 1)} ${top}h2v${height}h-2ZM${round(x + 1)} ${top}l5 3.5-5 3.5Z`;
}

export function diamond(x: number, row: number): string {
  const r = Math.round(row * 0.25);
  return `M${round(x)} ${row / 2 - r}l${r} ${r}-${r} ${r}-${r}-${r}Z`;
}

type Point = [number, number];
/** A line along the points with its corners rounded. */
function rounded(points: Point[]): string {
  let d = "";
  points.forEach(([x, y], i) => {
    const [before, after] = [points[i - 1], points[i + 1]];
    if (!before) d += `M${round(x)} ${round(y)}`;
    else if (!after) d += `L${round(x)} ${round(y)}`;
    else {
      const toward = ([px, py]: Point): Point => {
        const length = Math.hypot(px - x, py - y) || 1;
        const r = Math.min(4, length / 2);
        return [round(x + ((px - x) / length) * r), round(y + ((py - y) / length) * r)];
      };
      const [from, to] = [toward(before), toward(after)];
      d += `L${from[0]} ${from[1]}Q${round(x)} ${round(y)} ${to[0]} ${to[1]}`;
    }
  });
  return d;
}

/** An arrow from the end of one bar to the start of another, given the middles of their rows. */
export function linkShape(x1: number, y1: number, x2: number, y2: number, row: number): { line: string; head: string } {
  const [out, into] = [x1 + 8, x2 - 11];
  const tip = x2 - 1;
  // Without room in between it goes back along the edge of the waiting row.
  const back = y2 + (y2 > y1 ? -row / 2 : row / 2);
  const turn = Math.min(out, into);
  const points: Point[] =
    into >= out - 3
      ? [[x1, y1], [turn, y1], [turn, y2], [tip - 4, y2]]
      : [[x1, y1], [out, y1], [out, back], [into, back], [into, y2], [tip - 4, y2]];
  return { line: rounded(points), head: `M${round(tip)} ${y2}l-6-3.5v7Z` };
}
