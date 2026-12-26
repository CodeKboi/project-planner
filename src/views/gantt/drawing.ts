import type { GanttLink, GanttRow } from "../../lib/ganttTypes";
import { t } from "../../lib/i18n";
import type { IsoDate, Milestone } from "../../lib/types";
import { type Measure, wrap } from "../graph/label";
import { barHeight, barShapes, diamond, dueShape, HEADER, linkShape } from "./geometry";
import { titleOf } from "./labels";
import { dayOf, headerCells, type Span, tierOf, weekends } from "./scale";

/** The chart as a plain list of things to draw, for the picture and the print. */

export type Rgb = [number, number, number];
export interface Palette {
  background: Rgb;
  text: Rgb;
  muted: Rgb;
  faint: Rgb;
  line: Rgb;
  band: Rgb;
  red: Rgb;
  accent: Rgb;
  project(color: string | undefined): Rgb;
}
export interface PathItem {
  kind: "path";
  d: string;
  /** Moves the path down. */
  y: number;
  fill?: string;
  stroke?: string;
  dash?: string;
  alpha: number;
  /** Fades out from one x to another. */
  fade?: { from: number; to: number; color: string };
}
export interface TextItem {
  kind: "text";
  x: number;
  y: number;
  text: string;
  size: number;
  bold: boolean;
  fill: string;
}
export interface Drawing {
  width: number;
  height: number;
  items: (PathItem | TextItem)[];
}

export interface DrawOptions {
  /** Every row, and the part of them to draw. */
  rows: GanttRow[];
  from: number;
  to: number;
  links: GanttLink[];
  /** Days shown, and the width of one. */
  span: Span;
  px: number;
  listWidth: number;
  row: number;
  fontSize: number;
  weekStart: 0 | 1;
  locale: string;
  today: IsoDate;
  palette: Palette;
  /** Width of a text at `fontSize`. */
  measure: Measure;
}

export const css = ([r, g, b]: Rgb): string => `rgb(${r},${g},${b})`;
export const mix = (a: Rgb, b: Rgb, part: number): Rgb => {
  const over = (i: 0 | 1 | 2) => Math.round(a[i] * part + b[i] * (1 - part));
  return [over(0), over(1), over(2)];
};
/** Cuts a text off with an ellipsis where it gets too wide. */
export const cut = (text: string, width: number, measure: Measure): string =>
  measure(text) <= width ? text : (wrap(text, width, 1, measure)[0] ?? "");

/** Milestones in order of date, with the text that fits before the next one. */
export function milestoneLabels(milestones: readonly Milestone[], xOf: (date: IsoDate) => number, measure: Measure) {
  const placed = milestones.map((milestone, index) => ({ milestone, index, x: xOf(milestone.date) })).sort((a, b) => a.x - b.x);
  return placed.map(({ milestone, index, x }, i) => {
    const room = (placed[i + 1]?.x ?? Infinity) - x - 26;
    return { milestone, index, x, label: room < 24 ? "" : cut(milestone.name, room, measure) };
  });
}

export function drawChart(options: DrawOptions): Drawing {
  const { rows, from, to, links, span, px, listWidth, row, fontSize, weekStart, locale, today, palette, measure } = options;
  const items: Drawing["items"] = [];
  const height = HEADER + (to - from) * row;
  const width = listWidth + (span.end - span.start) * px;
  /** Bars and arrows may start outside of what is drawn, but needn't go on for ever. */
  const xAt = (day: number) => listWidth + Math.min(span.end - span.start + 40, Math.max(-40, day - span.start)) * px;
  const { background, text, muted, faint, line, band, red, accent } = palette;

  const path = (d: string, y: number, fill: Rgb | null, more: Partial<PathItem> = {}) =>
    items.push({ kind: "path", d, y, alpha: 1, ...(fill ? { fill: css(fill) } : {}), ...more });
  const rect = (x: number, y: number, w: number, h: number, fill: Rgb) => path(`M${x} 0h${w}v${h}h${-w}Z`, y, fill);
  const write = (x: number, y: number, content: string, fill: Rgb, bold = false, size = fontSize) => {
    if (content) items.push({ kind: "text", x, y: y + size * 0.35, text: content, size, bold, fill: css(fill) });
  };
  const top = (index: number) => HEADER + (index - from) * row;
  const shown = rows.slice(from, to).map((entry, i) => ({ entry, y: top(from + i) }));

  /* the timeline */
  rect(0, 0, width, height, background);
  const tier = tierOf(px);
  const cells = headerCells(span, tier, weekStart, locale);
  if (tier === "day" || tier === "week") {
    for (const { start, end } of weekends(span)) rect(xAt(start), HEADER, (end - start) * px, height - HEADER, band);
  }
  for (const { entry, y } of shown) if (entry.kind === "group" && !entry.level) rect(0, y, width, row, band);
  for (const { y } of shown) rect(0, y + row - 1, width, 1, line);
  for (const { start } of cells.bottom) if (start > span.start) rect(xAt(start), HEADER, 1, height - HEADER, line);

  const indexOf = new Map(rows.map((entry, i) => [entry.key, i]));
  for (const { from: blocker, to: waiting, conflict } of links) {
    const [a, b] = [indexOf.get(blocker), indexOf.get(waiting)];
    const [first, second] = [rows[a ?? -1], rows[b ?? -1]];
    if (a === undefined || b === undefined || Math.max(a, b) < from || Math.min(a, b) >= to) continue;
    if (first?.kind !== "task" || second?.kind !== "task" || !first.bar || !second.bar) continue;
    const shape = linkShape(xAt(dayOf(first.bar.end) + 1), top(a) + row / 2, xAt(dayOf(second.bar.start)), top(b) + row / 2, row);
    const color = conflict ? red : faint;
    path(shape.line, 0, null, { stroke: css(color) });
    path(shape.head, 0, color);
  }
  const now = xAt(dayOf(today) + 0.5);
  rect(now, HEADER, 1.5, height - HEADER, accent);

  for (const { entry, y } of shown) {
    if (entry.kind === "group") {
      for (const { x, label } of milestoneLabels(entry.milestones, (date) => xAt(dayOf(date) + 0.5), measure)) {
        path(diamond(x, row), y, text);
        write(x + row * 0.25 + 5, y + row / 2, label, text);
      }
      continue;
    }
    const { bar, node, due, warnings } = entry;
    const { status } = node.task.parsed;
    const closed = status === "done" || status === "cancelled";
    if (bar) {
      const color = bar.late ? red : palette.project(entry.project.meta.color);
      const soft = css(mix(color, background, 0.32));
      const [x, end] = [xAt(dayOf(bar.start)), xAt(dayOf(bar.end) + 1)];
      const fades = { start: { from: end, to: x }, end: { from: x, to: end } };
      for (const { tone, d } of barShapes(bar, node.children.length > 0 || bar.kind === "rollup", x, end - x, row)) {
        const fill = tone === "solid" ? css(color) : tone === "soft" ? soft : css(mix(color, background, 0.08));
        path(d, y, null, {
          fill,
          alpha: closed ? 0.55 : 1,
          ...(tone === "solid" ? {} : { stroke: css(tone === "soft" ? mix(color, background, 0.65) : color) }),
          ...(tone === "outline" ? { dash: "4 3" } : {}),
          ...(bar.guessed ? { fade: { ...fades[bar.guessed], color: css(background) } } : {}),
        });
      }
    }
    if (due !== null) {
      const missed = bar?.late || warnings.some(({ kind }) => kind === "overdue");
      path(dueShape(xAt(dayOf(due) + 1), row), y, missed ? red : muted);
    }
  }

  /* the list, over whatever sticks out on its side */
  rect(0, HEADER, listWidth, height - HEADER, background);
  for (const { entry, y } of shown) {
    const middle = y + row / 2;
    if (entry.kind === "group") {
      if (!entry.level) rect(0, y, listWidth, row, band);
      const x = 12 + entry.level * 14;
      write(x, middle, cut(entry.label, listWidth - x - 10, measure), entry.level ? muted : text, true);
    } else {
      const { status, statusChar } = entry.node.task.parsed;
      const x = 26 + entry.level * 14;
      const size = Math.round(barHeight(row) * 0.7);
      const boxTop = Math.round(middle - size / 2);
      const frame = `M${x} 0h${size}v${size}h${-size}Z`;
      path(frame, boxTop, status === "done" ? muted : null, { stroke: css(muted) });
      if (status === "done") path(`M${x + size * 0.22} ${size * 0.52}l${size * 0.2} ${size * 0.2} ${size * 0.36}-${size * 0.42}`, boxTop, null, { stroke: css(background) });
      if (status === "in-progress") rect(x, boxTop, size / 2, size, muted);
      if (status === "cancelled" && statusChar) rect(x + 2, middle - 0.5, size - 4, 1.5, muted);
      const color = status === "done" || status === "cancelled" ? muted : entry.bar?.late || entry.warnings.some(({ kind }) => kind === "overdue") ? red : text;
      write(x + size + 7, middle, cut(titleOf(entry), listWidth - x - size - 15, measure), color);
    }
    rect(0, y + row - 1, listWidth, 1, line);
  }
  rect(listWidth - 1, 0, 1, height, line);

  /* the header */
  rect(0, 0, width, HEADER, background);
  write(12, HEADER * 0.75, t("Task"), muted);
  const headerRow = (list: typeof cells.top, y: number, color: Rgb, centred: boolean) => {
    for (const cell of list) {
      const [x1, x2] = [Math.max(listWidth, xAt(cell.start)), Math.min(width, xAt(cell.end))];
      if (cell.start > span.start) rect(x1, y - HEADER / 4, 1, HEADER / 2, line);
      const wide = measure(cell.label);
      if (wide + 6 <= x2 - x1) write(centred ? (x1 + x2 - wide) / 2 : x1 + 6, y, cell.label, color);
    }
  };
  headerRow(cells.top, HEADER / 4, text, false);
  headerRow(cells.bottom, (HEADER * 3) / 4, muted, tier === "day");
  rect(0, HEADER - 1, width, 1, line);
  rect(listWidth - 1, 0, 1, HEADER, line);
  return { width, height, items };
}

/** Draws on a canvas. Fades cover the shape with the background again, as far as they have progressed. */
export function paint(context: CanvasRenderingContext2D, { items }: Drawing, font: string): void {
  for (const item of items) {
    context.save();
    if (item.kind === "text") {
      context.font = `${item.bold ? 600 : 400} ${item.size}px ${font}`;
      context.fillStyle = item.fill;
      context.fillText(item.text, item.x, item.y);
      context.restore();
      continue;
    }
    context.translate(0, item.y);
    context.globalAlpha = item.alpha;
    const shape = new Path2D(item.d);
    const color = (value: string) => {
      if (!item.fade) return value;
      const gradient = context.createLinearGradient(item.fade.from, 0, item.fade.to, 0);
      gradient.addColorStop(0, value);
      gradient.addColorStop(0.35, value);
      gradient.addColorStop(1, item.fade.color);
      return gradient;
    };
    if (item.fill) {
      context.fillStyle = color(item.fill);
      context.fill(shape);
    }
    if (item.stroke) {
      context.strokeStyle = color(item.stroke);
      context.lineWidth = 1.2;
      context.setLineDash(item.dash ? item.dash.split(" ").map(Number) : []);
      context.stroke(shape);
    }
    context.restore();
  }
}
