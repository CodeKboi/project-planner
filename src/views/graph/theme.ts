import type { NodeState } from "../../lib/graphTypes";
import { t } from "../../lib/i18n";

type Rgb = [number, number, number];

/** Obsidian's colours and font as the canvas needs them: plain values instead of CSS variables. */
export interface Theme {
  background: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  red: string;
  match: string;
  state: Record<NodeState, { line: string; fill: string; box: string }>;
  font: string;
  fontSize: number;
}

export const STATES: [NodeState, string][] = [
  ["done", t("Done")],
  ["next", t("Next")],
  ["later", t("Later")],
  ["cancelled", t("Cancelled")],
];
export const STATE_COLORS: Record<NodeState, string> = {
  done: "var(--color-green)",
  next: "var(--color-blue)",
  later: "var(--text-faint)",
  cancelled: "var(--text-faint)",
};

/** Reads the colours that apply at `el`. */
export function readTheme(el: HTMLElement): Theme {
  const probe = el.createDiv();
  probe.hide();
  const canvas = el.doc.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  // Drawing a pixel turns every notation, such as color-mix(), into RGB.
  const rgb = (color: string): Rgb => {
    probe.style.color = color;
    if (!context) return [128, 128, 128];
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = el.win.getComputedStyle(probe).color;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  };
  const css = (color: Rgb) => `rgb(${color.join()})`;
  const background = rgb("var(--background-primary)");
  const mix = ([r, g, b]: Rgb, part: number) => {
    const over = (value: number, under: number) => Math.round(value * part + under * (1 - part));
    return css([over(r, background[0]), over(g, background[1]), over(b, background[2])]);
  };
  const state = (name: NodeState) => {
    const color = rgb(STATE_COLORS[name]);
    return { line: css(color), fill: mix(color, name === "next" ? 0.2 : 0.13), box: mix(color, 0.05) };
  };
  const { fontFamily, fontSize } = el.win.getComputedStyle(el);
  // Obsidian puts "??" where a font isn't set, and Cytoscape refuses anything but plain names.
  const families = fontFamily.split(",").filter((name) => /^[\w\s"-]+$/.test(name));
  const theme: Theme = {
    background: css(background),
    text: css(rgb("var(--text-normal)")),
    muted: css(rgb("var(--text-muted)")),
    faint: mix(rgb("var(--text-faint)"), 0.6),
    accent: css(rgb("var(--interactive-accent)")),
    red: css(rgb("var(--color-red)")),
    match: css(rgb("var(--color-yellow)")),
    state: { done: state("done"), next: state("next"), later: state("later"), cancelled: state("cancelled") },
    font: families.join(", ") || "sans-serif",
    fontSize: parseFloat(fontSize) || 13,
  };
  probe.remove();
  return theme;
}

/* ---------- what is drawn in the nodes ---------- */

/** Path data of the marks, in a box of 14 by 14. */
export const MARKS = {
  done: "M4 7.2 6.2 9.4 10.2 5",
  half: "M7 3.5a3.5 3.5 0 0 0 0 7z",
  later: "M7 4v3.2l2 1.4",
  cancelled: "M4.2 7h5.6",
};

const uris = new Map<string, string>();
function svg(width: number, height: number, content: string): string {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${content}</svg>`;
  let uri = uris.get(source);
  if (!uri) uris.set(source, (uri = `data:image/svg+xml;utf8,${encodeURIComponent(source)}`));
  return uri;
}
const stroke = (d: string, color: string, more = "") =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ${more}/>`;

export function marker(state: NodeState, inProgress: boolean, theme: Theme): string {
  const { line } = theme.state[state];
  const half = inProgress ? `<path d="${MARKS.half}" fill="${line}"/>` : "";
  const mark = state === "next" ? half : stroke(MARKS[state], state === "done" ? theme.background : line);
  return svg(14, 14, `<circle cx="7" cy="7" r="6" fill="${state === "done" ? line : "none"}" stroke="${line}" stroke-width="1.6"/>${mark}`);
}

export const overdueBadge = (theme: Theme): string =>
  svg(14, 14, `<circle cx="7" cy="7" r="7" fill="${theme.red}"/>${stroke("M7 3.6v4M7 10.4v.1", theme.background)}`);

/** The button that shows or hides the subtasks, with how many are done. */
export function toggle(count: string, expanded: boolean, width: number, height: number, theme: Theme): string {
  const text = `x="${(width - 12) / 2}" y="${height / 2}" dy=".36em" text-anchor="middle" font-family="system-ui, sans-serif"`;
  return svg(
    width,
    height,
    `<rect x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="5" fill="${theme.background}" stroke="${theme.faint}"/>` +
      `<text ${text} font-size="${count.length > 5 ? 8 : 10.5}" fill="${theme.muted}">${count}</text>` +
      stroke(expanded ? "m-3 1.5 3-3 3 3" : "m-3-1.5 3 3 3-3", theme.muted, `transform="translate(${width - 10} ${height / 2})"`),
  );
}
