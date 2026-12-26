import { type App, Notice, Platform } from "obsidian";
import { mount, unmount } from "svelte";
import { t } from "../../lib/i18n";
import type { Measure } from "../graph/label";
import { css, drawChart, type DrawOptions, type Palette, paint, type Rgb } from "./drawing";
import { HEADER } from "./geometry";
import Print from "./Print.svelte";
import { fitPx } from "./scale";

/** What the view knows about the chart. The rest depends on where it is drawn. */
export type ChartOptions = Omit<DrawOptions, "from" | "to" | "palette" | "measure" | "fontSize" | "row" | "listWidth">;

const MAX_SIDE = 16_384;
/** iOS refuses larger canvases than this. */
const MAX_AREA = Platform.isMobile ? 16_000_000 : 200_000_000;
const LIST_WIDTH = 300;
const ROW_HEIGHT = 28;
const FONT_SIZE = 13;

/** Reads colours at `el` as plain values, and the font that applies there. */
function reader(el: HTMLElement): { rgb: (color: string) => Rgb; font: string; measure: Measure } {
  const canvas = el.doc.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const { fontFamily } = el.win.getComputedStyle(el);
  // Obsidian puts "??" where a font isn't set, which a canvas doesn't take.
  const font = fontFamily.split(",").filter((name) => /^[\w\s"-]+$/.test(name)).join(", ") || "sans-serif";
  if (context) context.font = `500 ${FONT_SIZE}px ${font}`;
  return {
    font,
    measure: (text) => context?.measureText(text).width ?? text.length * FONT_SIZE * 0.6,
    // Drawing a pixel turns every notation, such as color-mix(), into RGB.
    rgb(color) {
      const probe = el.createDiv();
      probe.style.color = color;
      const value = el.win.getComputedStyle(probe).color;
      probe.remove();
      if (!context) return [128, 128, 128];
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    },
  };
}
/** Bar colours are looked up once per project. */
function projectColors(rgb: (color: string) => Rgb, barColor: (color: string | undefined) => string): Palette["project"] {
  const known = new Map<string | undefined, Rgb>();
  return (color) => {
    let value = known.get(color);
    if (!value) known.set(color, (value = rgb(barColor(color))));
    return value;
  };
}

/** Saves the whole chart as a picture where the vault keeps attachments. */
export async function savePng(
  app: App,
  el: HTMLElement,
  chart: ChartOptions,
  barColor: (color: string | undefined) => string,
  name: string,
  notePath: string,
): Promise<void> {
  const { rgb, font, measure } = reader(el);
  const line = rgb("color-mix(in srgb, var(--background-modifier-border) 70%, var(--background-primary))");
  const palette: Palette = {
    background: rgb("var(--background-primary)"),
    text: rgb("var(--text-normal)"),
    muted: rgb("var(--text-muted)"),
    faint: rgb("var(--text-faint)"),
    line,
    band: rgb("var(--background-secondary)"),
    red: rgb("var(--color-red)"),
    accent: rgb("var(--interactive-accent)"),
    project: projectColors(rgb, barColor),
  };
  const days = chart.span.end - chart.span.start;
  // A long chart gets narrower days rather than a blurry picture.
  const px = Math.min(chart.px, (MAX_SIDE / 2 - LIST_WIDTH) / days);
  const drawing = drawChart({
    ...chart,
    px,
    from: 0,
    to: chart.rows.length,
    listWidth: LIST_WIDTH,
    row: ROW_HEIGHT,
    fontSize: FONT_SIZE,
    palette,
    measure,
  });
  const { width, height } = drawing;
  const scale = Math.min(2, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
  const canvas = el.doc.createElement("canvas");
  canvas.width = Math.floor(width * scale);
  canvas.height = Math.floor(height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.scale(scale, scale);
  paint(context, drawing, font);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  // Frees the memory at once, which matters on a phone.
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error("the picture is too large");
  const path = await app.fileManager.getAvailablePathForAttachment(`${name.replace(/[\\/:*?"<>|#^[\]]+/g, " ").trim()}.png`, notePath);
  const file = await app.vault.createBinary(path, await blob.arrayBuffer());
  const small = scale < 1 ? `${t("The chart is so large that it was scaled down to {percent}%.", { percent: Math.round(scale * 100) })} ` : "";
  const content = createFragment((part) => {
    part.createSpan({ text: `${t("Saved “{path}”.", { path: file.path })} ${small}` });
    const button = part.createEl("button", { text: t("Open") });
    button.addEventListener("click", () => {
      notice.hide();
      void app.workspace.getLeaf("tab").openFile(file);
    });
  });
  const notice = new Notice(content, 8000);
}

/** Pages in the shape of a landscape sheet, which prints as large as the paper allows. */
const PAGE = { width: 1040, height: 660 };
const PRINT_ROW = 22;

/** Opens the print dialog with the chart in light colours, fitted to the width of the paper. */
export async function print(el: HTMLElement, chart: ChartOptions, barColor: (color: string | undefined) => string, title: string): Promise<void> {
  const { rgb, measure, font } = reader(el);
  const fontSize = 11;
  const listWidth = 260;
  const palette: Palette = {
    background: [255, 255, 255],
    text: [34, 34, 34],
    muted: [90, 90, 90],
    faint: [150, 150, 150],
    line: [226, 226, 226],
    band: [244, 244, 244],
    red: [200, 40, 45],
    accent: [110, 80, 200],
    project: projectColors(rgb, barColor),
  };
  const perPage = Math.floor((PAGE.height - HEADER - 30) / PRINT_ROW);
  const width = PAGE.width - listWidth;
  const px = fitPx(chart.span, width);
  // Wide days only when the chart is short. The rest of the sheet shows what comes next.
  const span = { start: chart.span.start, end: chart.span.start + width / px };
  const pages = Array.from({ length: Math.ceil(chart.rows.length / perPage) }, (_, i) =>
    drawChart({
      ...chart,
      span,
      px,
      from: i * perPage,
      to: Math.min(chart.rows.length, (i + 1) * perPage),
      listWidth,
      row: PRINT_ROW,
      fontSize,
      palette,
      measure: (text) => (measure(text) * fontSize) / FONT_SIZE,
    }),
  );
  const { body, defaultView } = el.doc;
  const sheet = mount(Print, { target: body, props: { pages, title, font, background: css(palette.background) } });
  try {
    await new Promise((resolve) => el.win.setTimeout(resolve, 50));
    // The event is certain only in browsers. Working in the app again also means that the dialog is gone.
    const closed = Promise.race(
      ["afterprint", "pointerdown", "keydown"].map(
        (event) => new Promise<void>((resolve) => defaultView?.addEventListener(event, () => resolve(), { once: true, capture: true })),
      ),
    );
    defaultView?.print();
    await closed;
  } finally {
    await unmount(sheet);
  }
}
