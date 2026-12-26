import cytoscape, { type Core, type ElementDefinition, type EventObjectNode, type NodeSingular, type StylesheetStyle } from "cytoscape";
import { layoutGraph } from "../../lib/graph";
import type { Direction, GraphNode, Placed, TaskGraph } from "../../lib/graphTypes";
import { t } from "../../lib/i18n";
import { BADGE, GAP, layoutLabel, LINE_HEIGHT, MARKER, type Measure, type NodeLabel, PAD, TOGGLE } from "./label";
import { route, toSegments } from "./route";
import { marker, overdueBadge, readTheme, type Theme, toggle } from "./theme";

const ZOOM = { min: 0.03, max: 2.5, step: 1.25 };
/** The first view doesn't go below this, so that titles can be read. */
const READABLE = 0.75;
const MARGIN = 24;
const DURATION = 220;
/** With more nodes on the move than this, the animation would only stutter. */
const MOST_ANIMATED = 150;
/** Boxes lie under the arrows, plain nodes on top. */
const ABOVE_ARROWS = 10_000;

export interface CanvasEvents {
  /** Null for a click on the background. */
  select(id: string | null): void;
  toggle(id: string): void;
  /** The status marker was clicked. Without this, the marker is a part of the node like any other. */
  complete?(id: string): void;
}

/** What is drawn on top of the graph itself. */
export interface Marks {
  selected: string | null;
  /** Null when nothing is searched for. */
  matches: ReadonlySet<string> | null;
  /** Collapsed parents with a match inside. */
  holding: ReadonlySet<string>;
  /** The match the search is at. */
  current: string | null;
}

/** Draws a graph with Cytoscape. Everything about pixels is in here. */
export class GraphCanvas {
  private readonly cy: Core;
  private readonly resizing: ResizeObserver;
  private theme: Theme;
  private measure: Measure;
  private labels = new Map<string, NodeLabel>();
  private graph: TaskGraph = { nodes: [], edges: [], counts: { done: 0, next: 0, later: 0, cancelled: 0 } };
  private direction: Direction = "LR";
  private layoutKey = "";
  private marks: Marks = { selected: null, matches: null, holding: new Set(), current: null };
  private toFit = false;
  private toReveal: string | null = null;
  /** The node whose marker the mouse is on. */
  private hovered: string | null = null;
  places = new Map<string, Placed>();

  constructor(
    private readonly el: HTMLElement,
    private readonly events: CanvasEvents,
    /** In a note: the wheel and one finger scroll the note, Ctrl or Cmd with the wheel and two fingers zoom. */
    inNote = false,
  ) {
    this.theme = readTheme(el);
    this.measure = measureIn(el, this.theme);
    if (inNote) this.shareGestures();
    this.cy = cytoscape({
      container: el,
      style: stylesheet(this.theme),
      layout: { name: "preset" },
      minZoom: ZOOM.min,
      maxZoom: ZOOM.max,
      autoungrabify: true,
      autounselectify: true,
      boxSelectionEnabled: false,
    });
    this.cy.on("tap", (event) => {
      if (event.target === this.cy) events.select(null);
    });
    this.cy.on("tap", "node", (event: EventObjectNode) => {
      const id = event.target.id();
      if (this.onToggle(event)) events.toggle(id);
      else if (this.onMarker(event)) events.complete?.(id);
      else events.select(id);
    });
    this.cy.on("mousemove mouseout", "node", (event: EventObjectNode) => {
      const over = event.type === "mousemove";
      el.style.cursor = over ? "pointer" : "";
      this.hover(over && this.onMarker(event) ? event.target.id() : null);
    });
    this.resizing = new ResizeObserver(() => this.resized());
    this.resizing.observe(el);
  }

  /** Decides what Cytoscape may do with a gesture. Its own listeners come after these, and act on the same event. */
  private shareGestures(): void {
    const { el } = this;
    const first = { capture: true, passive: true };
    // The note may have moved the canvas without scrolling, and Cytoscape remembers where it was.
    el.addEventListener("pointerenter", () => this.cy.resize());
    el.addEventListener("pointerdown", ({ pointerType }) => this.cy.userPanningEnabled(pointerType !== "touch"), first);
    el.addEventListener("wheel", ({ ctrlKey, metaKey }) => this.cy.userZoomingEnabled(ctrlKey || metaKey), first);
    el.addEventListener(
      "touchstart",
      ({ touches }) => {
        this.cy.userPanningEnabled(touches.length > 1);
        this.cy.userZoomingEnabled(touches.length > 1);
      },
      first,
    );
  }

  /** The whole graph as an image, at its own size. */
  picture(): string {
    return this.cy.png({ full: true, scale: 2 });
  }

  destroy(): void {
    this.resizing.disconnect();
    // Cytoscape removes its listeners with `off` where an element has that, and Obsidian gives every element an `off` that does something else.
    const { bindings } = (this.cy as unknown as { renderer(): { bindings: { target: EventTarget; args: Parameters<EventTarget["removeEventListener"]> }[] } }).renderer();
    for (const { target, args } of bindings) target.removeEventListener?.(...args);
    this.cy.destroy();
  }

  /* ---------- drawing ---------- */

  /**
   * Shows a graph. Nodes that were there already move to their new places, seen from `anchor`,
   * which stays where it is. Returns whether the places changed.
   */
  render(graph: TaskGraph, direction: Direction, anchor: string | null): boolean {
    this.graph = graph;
    const labels = new Map(graph.nodes.map((node) => [node.id, layoutLabel(node, this.theme.fontSize, this.measure)]));
    const key = JSON.stringify([
      direction,
      graph.nodes.map(({ id, box, expanded }) => [id, box, expanded, labels.get(id)?.width, labels.get(id)?.height]),
      graph.edges.map(({ id }) => id),
    ]);
    this.labels = labels;
    this.direction = direction;
    const moved = key !== this.layoutKey;
    if (moved) {
      this.layoutKey = key;
      this.places = this.arrange(anchor);
    }
    this.draw(moved);
    return moved;
  }

  private arrange(anchor: string | null): Map<string, Placed> {
    const places = layoutGraph(this.graph, (node) => this.labels.get(node.id) ?? { width: 0, height: 0 }, this.direction);
    const before = anchor === null ? undefined : this.places.get(anchor);
    const after = anchor === null ? undefined : places.get(anchor);
    if (!before || !after) return places;
    // Its top left corner stays, which is where the title is.
    const dx = before.x - before.width / 2 - (after.x - after.width / 2);
    const dy = before.y - before.height / 2 - (after.y - after.height / 2);
    return new Map([...places].map(([id, place]) => [id, { ...place, x: place.x + dx, y: place.y + dy }]));
  }

  private draw(moved: boolean): void {
    const { cy, graph, places } = this;
    const wanted = new Set([...graph.nodes, ...graph.edges].map(({ id }) => id));
    const travels: { node: NodeSingular; to: Placed }[] = [];
    cy.batch(() => {
      cy.elements().forEach((element) => {
        if (!wanted.has(element.id())) element.remove();
      });
      const added: ElementDefinition[] = [];
      graph.nodes.forEach((node, depth) => {
        const place = places.get(node.id);
        if (!place) return;
        const data = { id: node.id, ...this.look(node, place), z: node.expanded ? depth : ABOVE_ARROWS + depth };
        const known = cy.getElementById(node.id);
        if (known.empty()) {
          added.push({ group: "nodes", data, position: { x: place.x, y: place.y }, pannable: true });
          return;
        }
        known.data(data);
        if (moved) travels.push({ node: known, to: place });
      });
      const segments = moved ? this.routes() : null;
      const ends = this.direction === "LR" ? { start: "50% 0%", end: "-50% 0%" } : { start: "0% 50%", end: "0% -50%" };
      for (const { id, from, to, active } of graph.edges) {
        const data = { id, source: from, target: to, color: active ? this.theme.muted : this.theme.faint, ...ends, ...segments?.get(id) };
        const known = cy.getElementById(id);
        if (known.empty()) added.push({ group: "edges", data, classes: active ? "active" : "" });
        else known.data(data).toggleClass("active", active);
      }
      cy.add(added);
    });
    this.travel(travels);
    this.showMarks();
  }

  private travel(travels: { node: NodeSingular; to: Placed }[]): void {
    const far = travels.filter(({ node, to }) => {
      node.stop(true);
      const { x, y } = node.position();
      return Math.hypot(x - to.x, y - to.y) > 0.5;
    });
    const animated = this.animates && far.length <= MOST_ANIMATED;
    for (const { node, to } of far) {
      const position = { x: to.x, y: to.y };
      if (animated) node.animate({ position }, { duration: DURATION, easing: "ease-out" });
      else node.position(position);
    }
  }

  private look(node: GraphNode, place: Placed): Record<string, unknown> {
    const { theme } = this;
    const label = this.labels.get(node.id);
    if (!label) return {};
    const colors = theme.state[node.state];
    const { childDone, childTotal } = node.task.rollup;
    const images = [{ url: marker(node.state, node.inProgress, theme), x: PAD.x, width: MARKER, height: MARKER }];
    let right = place.width - PAD.x;
    if (node.expandable) {
      const { width, height } = TOGGLE;
      right += 3 - width;
      images.push({ url: toggle(`${childDone}/${childTotal}`, node.expanded, width, height, theme), x: right, width, height });
      right -= GAP;
    }
    if (node.overdue) images.push({ url: overdueBadge(theme), x: right - BADGE, width: BADGE, height: BADGE });
    return {
      label: label.text,
      // Cytoscape centres the text, so this is how far it is off the centre.
      labelX: PAD.x + MARKER + GAP + label.textWidth / 2 - place.width / 2,
      labelY: label.height / 2 - place.height / 2,
      width: place.width,
      height: place.height,
      fill: node.expanded ? colors.box : colors.fill,
      line: node.overdue ? theme.red : colors.line,
      border: node.overdue ? 2.5 : 1.2,
      opacity: node.state === "cancelled" ? 0.6 : 1,
      images: images.map(({ url }) => url),
      imageX: images.map(({ x }) => `${x}px`),
      imageY: images.map(({ height }) => `${(label.height - height) / 2}px`),
      imageWidth: images.map(({ width }) => `${width}px`),
      imageHeight: images.map(({ height }) => `${height}px`),
    };
  }

  private routes(): Map<string, { weights: number[]; distances: number[] }> {
    const { graph, places, direction } = this;
    const boxOf = new Map(graph.nodes.map(({ id, box }) => [id, box]));
    const holders = (id: string): string[] => {
      const box = boxOf.get(id) ?? null;
      return box === null ? [id] : [id, ...holders(box)];
    };
    const around = new Map(graph.nodes.map(({ id }) => [id, holders(id)]));
    const result = new Map<string, { weights: number[]; distances: number[] }>();
    for (const { id, from, to } of graph.edges) {
      const [start, end] = [places.get(from), places.get(to)];
      if (!start || !end) continue;
      const passed = new Set([...(around.get(from) ?? []), ...(around.get(to) ?? [])]);
      // A box is passed as a whole, unless the arrow starts or ends in it.
      const obstacles = graph.nodes.flatMap((node) => {
        const place = places.get(node.id);
        return !place || passed.has(node.id) || (node.box !== null && !passed.has(node.box)) ? [] : [place];
      });
      result.set(id, toSegments(route(start, end, obstacles, direction), start, end, direction));
    }
    return result;
  }

  setMarks(marks: Marks): void {
    this.marks = marks;
    this.showMarks();
  }
  private showMarks(): void {
    const { cy, marks, graph } = this;
    const { selected, matches, holding, current } = marks;
    // A box stays clear when something in it matches.
    const clear = new Set([...(matches ?? []), ...holding]);
    for (const { id, box } of [...graph.nodes].reverse()) if (box !== null && clear.has(id)) clear.add(box);
    cy.batch(() => {
      cy.nodes().forEach((node) => {
        const id = node.id();
        node.toggleClass("dim", matches !== null && !clear.has(id));
        node.toggleClass("match", matches?.has(id) ?? false);
        node.toggleClass("holding", holding.has(id));
        node.toggleClass("current", id === current);
        node.toggleClass("selected", id === selected);
      });
      cy.edges().forEach((edge) => {
        const { source, target } = edge.data() as { source: string; target: string };
        edge.toggleClass("dim", matches !== null);
        edge.toggleClass("near", source === selected || target === selected);
      });
    });
  }

  /** Reads the colours and the font again, after a change of theme. The caller renders. */
  restyle(): void {
    this.theme = readTheme(this.el);
    this.measure = measureIn(this.el, this.theme);
    this.cy.style(stylesheet(this.theme));
  }

  /* ---------- viewport ---------- */

  private get animates(): boolean {
    return !this.el.win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  private get hasSize(): boolean {
    return this.el.clientWidth > 0 && this.el.clientHeight > 0;
  }

  private resized(): void {
    if (!this.hasSize) return;
    this.cy.resize();
    if (this.toFit) this.showFirst();
    else if (this.toReveal !== null) this.reveal(this.toReveal);
    this.toReveal = null;
  }

  /** Around where every node is or is on its way to. */
  private bounds(): { x1: number; y1: number; w: number; h: number } | null {
    const all = [...this.places.values()];
    if (!all.length) return null;
    const x1 = Math.min(...all.map(({ x, width }) => x - width / 2));
    const y1 = Math.min(...all.map(({ y, height }) => y - height / 2));
    const x2 = Math.max(...all.map(({ x, width }) => x + width / 2));
    const y2 = Math.max(...all.map(({ y, height }) => y + height / 2));
    return { x1, y1, w: x2 - x1, h: y2 - y1 };
  }

  /** The zoom at which the whole graph fits in a space. */
  private whole(box: { w: number; h: number }, width: number, height = Infinity): number {
    return Math.min((width - 2 * MARGIN) / box.w, (height - 2 * MARGIN) / box.h);
  }
  /** The height the first view needs at the current width. */
  get idealHeight(): number {
    const box = this.bounds();
    if (!box) return 0;
    return Math.ceil(box.h * Math.max(READABLE, Math.min(1, this.whole(box, this.el.clientWidth))) + 2 * MARGIN);
  }
  /** Whether the first view shows the whole graph. */
  get fits(): boolean {
    const box = this.bounds();
    return !box || this.whole(box, this.el.clientWidth, this.el.clientHeight) >= READABLE;
  }

  /** The first view of a graph: all of it, or if that would be too small to read, where the work starts. */
  showFirst(animated = false): void {
    this.toFit = !this.hasSize;
    const box = this.bounds();
    if (this.toFit || !box) return;
    this.cy.stop(true);
    this.cy.resize();
    const [width, height] = [this.el.clientWidth, this.el.clientHeight];
    const zoom = Math.max(READABLE, Math.min(1, this.whole(box, width, height)));
    const start = (from: number, size: number, room: number) =>
      size * zoom <= room - 2 * MARGIN ? (room - size * zoom) / 2 - from * zoom : MARGIN - from * zoom;
    const pan = { x: start(box.x1, box.w, width), y: start(box.y1, box.h, height) };
    if (animated) this.move(zoom, pan);
    else this.cy.viewport({ zoom, pan });
  }

  fit(): void {
    const { cy } = this;
    const box = this.bounds();
    if (!box) return;
    const [width, height] = [cy.width(), cy.height()];
    const zoom = Math.max(ZOOM.min, Math.min(1.25, this.whole(box, width, height)));
    this.move(zoom, { x: width / 2 - (box.x1 + box.w / 2) * zoom, y: height / 2 - (box.y1 + box.h / 2) * zoom });
  }

  zoomBy(steps: number): void {
    const { cy } = this;
    const zoom = Math.max(ZOOM.min, Math.min(ZOOM.max, cy.zoom() * ZOOM.step ** steps));
    const factor = zoom / cy.zoom();
    const [x, y] = [cy.width() / 2, cy.height() / 2];
    const pan = cy.pan();
    this.move(zoom, { x: x - (x - pan.x) * factor, y: y - (y - pan.y) * factor });
  }

  centre(id: string): void {
    const place = this.places.get(id);
    if (!place) return;
    const zoom = Math.max(READABLE, this.cy.zoom());
    this.move(zoom, { x: this.cy.width() / 2 - place.x * zoom, y: this.cy.height() / 2 - place.y * zoom });
  }

  /** Moves the view just enough to show a node. */
  reveal(id: string): void {
    const place = this.places.get(id);
    if (!place || !this.hasSize) return;
    const { cy } = this;
    const zoom = cy.zoom();
    const pan = cy.pan();
    const shift = (centre: number, size: number, offset: number, room: number) => {
      const from = centre * zoom - (size * zoom) / 2 + offset;
      const to = from + size * zoom;
      if (from < MARGIN || size * zoom > room - 2 * MARGIN) return from < MARGIN || from > room / 2 ? MARGIN - from : 0;
      return to > room - MARGIN ? room - MARGIN - to : 0;
    };
    const dx = shift(place.x, place.width, pan.x, this.el.clientWidth);
    const dy = shift(place.y, place.height, pan.y, this.el.clientHeight);
    if (dx || dy) this.move(zoom, { x: pan.x + dx, y: pan.y + dy });
  }
  /** Same, now and once more if the canvas is about to change its size. */
  revealSoon(id: string): void {
    this.toReveal = id;
    this.el.win.setTimeout(() => {
      if (this.toReveal !== id) return;
      this.toReveal = null;
      this.reveal(id);
    }, 60);
  }

  private move(zoom: number, pan: { x: number; y: number }): void {
    this.cy.stop(true);
    if (this.animates) this.cy.animate({ zoom, pan }, { duration: DURATION, easing: "ease-out" });
    else this.cy.viewport({ zoom, pan });
  }

  /** Shows what a click on the marker does. */
  private hover(id: string | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    const node = this.graph.nodes.find((other) => other.id === id);
    if (node) this.el.title = node.state === "done" || node.state === "cancelled" ? t("Reopen") : t("Mark as done");
    else this.el.removeAttribute("title");
  }

  private onMarker({ target, position }: EventObjectNode): boolean {
    const place = this.places.get(target.id());
    const label = this.labels.get(target.id());
    if (!this.events.complete || !place || !label) return false;
    const [x, y] = [position.x - (place.x - place.width / 2), position.y - (place.y - place.height / 2)];
    return x < PAD.x + MARKER + MARKER_REACH && Math.abs(y - label.height / 2) < MARKER / 2 + MARKER_REACH;
  }

  private onToggle({ target, position }: EventObjectNode): boolean {
    const node = this.graph.nodes.find(({ id }) => id === target.id());
    const place = this.places.get(target.id());
    const label = this.labels.get(target.id());
    if (!node?.expandable || !place || !label) return false;
    const [x, y] = [position.x - (place.x - place.width / 2), position.y - (place.y - place.height / 2)];
    return x > place.width - PAD.x - TOGGLE.width - 3 && y < label.height;
  }
}

/** A marker is small, so the space around it counts too. */
const MARKER_REACH = 5;

function measureIn(el: HTMLElement, { font, fontSize }: Theme): Measure {
  const context = el.doc.createElement("canvas").getContext("2d");
  if (context) context.font = `400 ${fontSize}px ${font}`;
  const known = new Map<string, number>();
  return (text) => {
    let width = known.get(text);
    if (width === undefined) known.set(text, (width = context?.measureText(text).width ?? text.length * fontSize * 0.55));
    return width;
  };
}

function stylesheet(theme: Theme): StylesheetStyle[] {
  return [
    {
      selector: "node",
      style: {
        shape: "round-rectangle",
        "corner-radius": "7",
        width: "data(width)",
        height: "data(height)",
        "z-index": "data(z)",
        "z-index-compare": "manual",
        "background-color": "data(fill)",
        "border-color": "data(line)",
        "border-width": "data(border)",
        opacity: "data(opacity)",
        "overlay-opacity": 0,
        label: "data(label)",
        color: theme.text,
        "font-family": theme.font,
        "font-size": theme.fontSize,
        "line-height": LINE_HEIGHT,
        "text-wrap": "wrap",
        "text-max-width": "9999px",
        "text-justification": "left",
        "text-halign": "center",
        "text-valign": "center",
        "text-margin-x": "data(labelX)",
        "text-margin-y": "data(labelY)",
        "min-zoomed-font-size": 4,
        "background-image": "data(images)",
        "background-image-crossorigin": "null",
        "background-fit": "none",
        "background-clip": "none",
        "background-image-containment": "over",
        "background-position-x": "data(imageX)",
        "background-position-y": "data(imageY)",
        "background-width": "data(imageWidth)",
        "background-height": "data(imageHeight)",
      },
    },
    {
      selector: "edge",
      style: {
        events: "no",
        "z-index": ABOVE_ARROWS - 1,
        "z-index-compare": "manual",
        width: 1.2,
        "line-color": "data(color)",
        "curve-style": "round-segments",
        "segment-weights": "data(weights)",
        "segment-distances": "data(distances)",
        "segment-radii": 16,
        "radius-type": "arc-radius",
        "edge-distances": "endpoints",
        "source-endpoint": "data(start)",
        "target-endpoint": "data(end)",
        "target-arrow-shape": "triangle",
        "target-arrow-color": "data(color)",
        "arrow-scale": 0.9,
      },
    },
    { selector: "edge.active", style: { width: 2 } },
    { selector: "edge.near", style: { "line-color": theme.accent, "target-arrow-color": theme.accent, width: 2.4 } },
    { selector: ".dim", style: { opacity: 0.22 } },
    { selector: "node.match", style: { "outline-color": theme.match, "outline-width": 2, "outline-offset": 2 } },
    { selector: "node.holding", style: { "outline-color": theme.match, "outline-width": 2, "outline-offset": 2, "outline-style": "dashed" } },
    { selector: "node.selected", style: { "outline-color": theme.accent, "outline-width": 3, "outline-offset": 2, "outline-style": "solid" } },
    { selector: "node.current", style: { "outline-color": theme.match, "outline-width": 4, "outline-offset": 2, "outline-style": "solid" } },
  ] as unknown as StylesheetStyle[];
}
