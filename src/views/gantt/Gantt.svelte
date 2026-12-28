<script lang="ts">
  import { QuickAddModal } from "../../ui/QuickAddModal";
  import { Menu, moment, Notice, Platform } from "obsidian";
  import { flushSync, onMount, untrack } from "svelte";
  import { buildGantt } from "../../lib/gantt";
  import type { Bar as BarData, GanttRow, GanttZoom, Suggested, TaskRow } from "../../lib/ganttTypes";
  import { plural, t } from "../../lib/i18n";
  import type { IsoDate, Milestone, TaskNode } from "../../lib/types";
  import { todayIso } from "../../planner";
  import { TaskIds } from "../board/identity";
  import { isClosed, STATUSES } from "../board/ui";
  import { plainTitle } from "../graph/label";
  import Bar from "./Bar.svelte";
  import { canReorder, type Dates, type Edge, type Gap, gapAt, moveDays, resize, resizedFields, shiftDates } from "./drag";
  import { milestoneLabels } from "./drawing";
  import { type ChartOptions, print, savePng } from "./export";
  import { diamond, HEADER, linkShape, ROW } from "./geometry";
  import { barName, dayCount, milestoneName, shortRange, signedDays, spokenRange, titleOf } from "./labels";
  import Row from "./Row.svelte";
  import { dayOf, drawnSpan, extentFor, firstDay, fitPx, headerCells, isoOf, type Span, tierOf, weekends, ZOOM_PX } from "./scale";
  import { type GanttState, isSaved, LIST, type SavedRow, saveRow } from "./state";
  import Toolbar from "./Toolbar.svelte";
  import { barColor, type GanttHost, type Shortcut } from "./ui";

  const { host, initial }: { host: GanttHost; initial: GanttState } = $props();
  const { actions, app } = untrack(() => host);
  const { store } = actions.planner;
  const uid = $props.id();
  const touch = Platform.isMobile;
  const rowHeight = touch ? ROW.touch : ROW.mouse;
  const locale = moment.locale();

  let view = $state.raw(untrack(() => initial));
  const ids = new TaskIds();
  /** Rows whose collapsed state isn't the default, by key, as they are saved. */
  const toggled = new Map<string, SavedRow>();
  /** The same from a saved state, until their rows show up. */
  let toRestore: SavedRow[] = untrack(() => initial.toggled);
  let data = $state.raw(untrack(read));

  let root: HTMLElement;
  let scroller: HTMLElement;
  let frame = 0;

  const { chart, today, working, span } = $derived(data);
  const rows = $derived(chart.rows);
  const indexOf = $derived(new Map(rows.map((row, i) => [row.key, i])));
  const rowAt = (key: string | null | undefined): GanttRow | undefined => (key == null ? undefined : rows[indexOf.get(key) ?? -1]);

  /* ---------- keeping up with the notes ---------- */

  function read() {
    const settings = host.settings();
    const projects = store.projects();
    const shown = view.projects.length ? projects.filter(({ meta }) => view.projects.includes(meta.id)) : projects;
    const now = todayIso();
    const build = () =>
      buildGantt(shown, {
        groupBy: view.groupBy,
        showDone: view.showDone,
        showCancelled: view.showCancelled,
        toggled: new Set(toggled.keys()),
        visibleDepth: settings.subtasks.visibleDepth,
        today: now,
        workingDays: settings.gantt.workingDays,
        stalledAfter: settings.gantt.stalledAfter,
        changedOn: (project, node) => actions.changedOn(project.path, node),
        uidOf: (project, node) => ids.of(project, node),
        projectAt: (path) => store.getProject(path),
      });
    let chart = build();
    // Opening a row can bring up others that were opened or closed.
    for (let left = 10; toRestore.length && left; left--) {
      const found = chart.rows.filter((row) => !toggled.has(row.key) && toRestore.some((saved) => isSaved(saved, row)));
      if (!found.length) break;
      for (const row of found) toggled.set(row.key, saveRow(row));
      toRestore = toRestore.filter((saved) => !found.some((row) => isSaved(saved, row)));
      chart = build();
    }
    /** The suggestions of each task and those below it. */
    const offers = new Map<TaskNode, Suggested[]>();
    for (const suggestion of chart.suggestions) {
      for (let node: TaskNode | null = suggestion.node; node; node = node.parent) {
        const list = offers.get(node);
        if (list) list.push(suggestion);
        else offers.set(node, [suggestion]);
      }
    }
    return {
      projects,
      shown,
      chart,
      offers,
      today: now,
      span: drawnSpan(chart.range, now),
      working: settings.gantt.workingDays,
      weekStart: settings.board.weekStart,
    };
  }

  function rebuild(): void {
    root?.win.cancelAnimationFrame(frame);
    frame = 0;
    const before = rowAt(active);
    const place = indexOf.get(active ?? "") ?? 0;
    const focused = root?.doc.activeElement?.closest("[data-key]");
    const hadFocus = focused != null && root.contains(focused);
    data = read();
    if (active !== null && !indexOf.has(active)) {
      // The task may have moved to another group. Otherwise what is in its place now is the closest.
      const same = before?.kind === "task" ? rows.find((row) => row.kind === "task" && row.uid === before.uid) : undefined;
      active = (same ?? rows[Math.min(place, rows.length - 1)])?.key ?? null;
    }
    if (!root) return;
    grow();
    if (press && drag) follow();
    if (nudge && !barOf(nudge.key) && !nudge.milestone) dropNudge();
    if (hadFocus) {
      flushSync();
      if (!focused.isConnected) focusActive();
    }
    showFirst();
  }
  function schedule(): void {
    if (!frame) frame = root.win.requestAnimationFrame(rebuild);
  }
  export function refresh(): void {
    rebuild();
  }
  export function setState(next: GanttState): void {
    const { zoom } = view;
    if (next.toggled !== view.toggled) {
      toggled.clear();
      toRestore = next.toggled;
    }
    view = next;
    rebuild();
    if (next.zoom !== zoom) setZoom(next.zoom);
  }
  export function showStart(): void {
    placed = false;
    showFirst();
  }
  function change(part: Partial<GanttState>): void {
    view = { ...view, ...part };
    rebuild();
    host.stateChanged(view);
    // Other projects may be somewhere else entirely.
    if (part.projects && span && timelineWidth > 0) {
      const from = extent.start + scroller.scrollLeft / px;
      if (span.end < from || span.start > from + timelineWidth / px) showStart();
    }
  }

  onMount(() => {
    const unsubscribe = store.subscribe(schedule);
    // A timer until midnight would be off after the computer has slept.
    const clock = window.setInterval(() => {
      if (todayIso() !== data.today) schedule();
    }, 20_000);
    const { win } = root;
    const resized = new ResizeObserver(() => onResize());
    resized.observe(scroller);
    win.addEventListener("keydown", onWindowKey, true);
    // The CSS for this, touch-action, has no effect on shapes in an SVG.
    const keepStill = (event: TouchEvent) => {
      if (press) event.preventDefault();
    };
    scroller.addEventListener("touchmove", keepStill, { passive: false });
    return () => {
      unsubscribe();
      window.clearInterval(clock);
      win.cancelAnimationFrame(frame);
      win.cancelAnimationFrame(scrolling);
      resized.disconnect();
      win.removeEventListener("keydown", onWindowKey, true);
      window.clearTimeout(hintTimer);
      writeNudge();
    };
  });

  /* ---------- the time scale and scrolling ---------- */

  let px = $state(untrack(() => ZOOM_PX[view.zoom]));
  /** After *Fit*, no zoom level applies. */
  let fitted = $state(false);
  let extent = $state.raw<Span>(untrack(() => extentFor(data.span, data.today, px, 1000)));
  let scrollLeft = $state(0);
  let scrollTop = $state(0);
  let viewWidth = $state(0);
  let viewHeight = $state(0);
  /** Whether the timeline has been put at a sensible date. */
  let placed = false;
  /** The day at the left edge, for when the browser forgets the scroll position of a hidden tab. */
  let leftDay = 0;

  /** The list never takes more than about half of a narrow pane. */
  const listWidth = $derived(viewWidth ? Math.min(view.listWidth, Math.max(LIST.min, Math.round(viewWidth * 0.45))) : view.listWidth);
  const timelineWidth = $derived(Math.max(0, viewWidth - listWidth));
  const fullWidth = $derived(Math.ceil((extent.end - extent.start) * px));
  const bodyHeight = $derived(Math.max(rows.length * rowHeight, viewHeight - HEADER));
  /** Where a day begins. What lies far outside is cut off, so that a mistyped year can't make a bar of any width. */
  const xOf = (day: number) => Math.min(fullWidth + 60, Math.max(-60, (day - extent.start) * px));

  function onResize(): void {
    const { clientWidth, clientHeight } = scroller;
    const hidden = !viewWidth;
    const day = leftDay;
    if (!clientWidth) {
      viewWidth = 0;
      return;
    }
    viewWidth = clientWidth;
    viewHeight = clientHeight;
    grow();
    if (hidden && placed) scrollToDay(day);
    showFirst();
  }
  function onScroll(): void {
    if (!scroller.clientWidth) return;
    scrollLeft = scroller.scrollLeft;
    scrollTop = scroller.scrollTop;
    leftDay = extent.start + scrollLeft / px;
  }
  /** Makes room for new dates without moving what is in view. The timeline doesn't shrink while it is used. */
  function grow(): void {
    const wanted = extentFor(span, today, px, timelineWidth);
    setExtent({ start: Math.min(extent.start, wanted.start), end: Math.max(extent.end, wanted.end) });
  }
  function setExtent(next: Span): void {
    if (next.start === extent.start && next.end === extent.end) return;
    const left = scroller.scrollLeft + (extent.start - next.start) * px;
    const moved = next.start !== extent.start;
    extent = next;
    if (moved && scroller.clientWidth) scrollTo(left);
  }
  function scrollTo(left: number, smooth = false): void {
    flushSync();
    const still = root.win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (smooth && !still) scroller.scrollTo({ left, behavior: "smooth" });
    else {
      scroller.scrollLeft = left;
      onScroll();
    }
  }
  const scrollToDay = (day: number, smooth = false) => scrollTo((day - extent.start) * px, smooth);
  function showFirst(): void {
    if (placed || !viewWidth || !rows.length) return;
    placed = true;
    scrollToDay(firstDay(span, today, timelineWidth / px));
  }

  /** Changes the width of a day. `day` ends up at `at`, a distance from the left of the timeline. */
  function setScale(next: number, day: number, at: number): void {
    px = next;
    extent = extentFor(span, today, px, timelineWidth);
    // Where the user scrolled to may lie outside of what the chart needs.
    const left = day - at / px;
    extent = { start: Math.min(extent.start, Math.floor(left)), end: Math.max(extent.end, Math.ceil(left + timelineWidth / px)) };
    scrollToDay(left);
  }
  function setZoom(zoom: GanttZoom): void {
    const centre = extent.start + (scroller.scrollLeft + timelineWidth / 2) / px;
    fitted = false;
    setScale(ZOOM_PX[zoom], centre, timelineWidth / 2);
    if (view.zoom === zoom) return;
    view = { ...view, zoom };
    host.stateChanged(view);
  }
  function fit(): void {
    if (!span) return;
    // The name of the last milestone comes after its date.
    const width = timelineWidth - (rows.some((row) => milestonesOf(row).length) ? Math.min(90, timelineWidth / 5) : 0);
    fitted = true;
    setScale(fitPx(span, width), (span.start + span.end) / 2, width / 2);
  }
  const showToday = () => scrollToDay(dayOf(today) - (timelineWidth / px) * 0.3, true);
  /** Scrolls a bar into view if nothing of it can be seen. */
  function revealBar(key: string): void {
    const dates = barOf(key);
    if (!dates) return;
    const [x1, x2] = [xOf(dayOf(dates.start)), xOf(dayOf(dates.end) + 1)];
    const { scrollLeft: left } = scroller;
    if (x2 < left + 20 || x1 > left + timelineWidth - 20) scrollTo(x1 - timelineWidth * 0.2, true);
  }
  function revealRow(index: number): void {
    const [top, bottom] = [index * rowHeight, (index + 1) * rowHeight + HEADER];
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
    onScroll();
  }

  /* ---------- the part that is drawn ---------- */

  // In steps, so that most scrolling changes nothing here.
  const STEP = 8;
  const firstRow = $derived(Math.max(0, (Math.floor(scrollTop / rowHeight / STEP) - 1) * STEP));
  const lastRow = $derived(firstRow + Math.ceil(viewHeight / rowHeight / STEP + 3) * STEP);
  const visible = $derived.by(() => {
    const list = rows.slice(firstRow, lastRow).map((row, i) => ({ row, index: firstRow + i }));
    // The focus is lost if its row goes, and so is a drag.
    for (const key of new Set([active, drag?.key])) {
      const index = indexOf.get(key ?? "");
      const row = rows[index ?? -1];
      if (row && index !== undefined && (index < firstRow || index >= lastRow)) list.push({ row, index });
    }
    return list;
  });
  const chunk = $derived(Math.max(300, Math.ceil(timelineWidth / 2)));
  const firstX = $derived((Math.floor(scrollLeft / chunk) - 1) * chunk);
  const inView = $derived({ start: extent.start + firstX / px, end: extent.start + (firstX + timelineWidth + 3 * chunk) / px });
  const tier = $derived(tierOf(px));
  const cells = $derived(headerCells(inView, tier, data.weekStart, locale));
  const shaded = $derived(tier === "day" || tier === "week" ? weekends(inView) : []);
  const todayX = $derived(xOf(dayOf(today) + 0.5));

  const links = $derived.by(() =>
    chart.links.flatMap((link) => {
      const [a, b] = [indexOf.get(link.from), indexOf.get(link.to)];
      if (a === undefined || b === undefined || Math.max(a, b) < firstRow || Math.min(a, b) >= lastRow) return [];
      const [from, to] = [barOf(link.from), barOf(link.to)];
      if (!from || !to) return [];
      const middle = (index: number) => (index + 0.5) * rowHeight;
      return [{ ...link, ...linkShape(xOf(dayOf(from.end) + 1), middle(a), xOf(dayOf(to.start)), middle(b), rowHeight) }];
    }),
  );
  const linkClass = ({ from, to, conflict }: { from: string; to: string; conflict: boolean }) => [
    "arrow",
    { conflict, near: active !== null && (from === active || to === active) },
  ];

  /** Measures texts in the font of the view. */
  let context: CanvasRenderingContext2D | null = null;
  function measure(text: string): number {
    if (!context && root) {
      context = root.doc.createElement("canvas").getContext("2d");
      const { fontSize, fontFamily } = root.win.getComputedStyle(root);
      if (context) context.font = `${fontSize} ${fontFamily.replace(/['"]?\?\?['"]?,?/g, "")}`;
    }
    return context?.measureText(text).width ?? text.length * 7;
  }

  /* ---------- rows ---------- */

  let active = $state<string | null>(null);
  let hovered = $state<string | null>(null);
  /** Which half of the active row the focus belongs in. */
  let side = $state<"list" | "bar">("list");
  const tabbable = $derived(active !== null && indexOf.has(active) ? active : rows[0]?.key);

  const isSummary = ({ node, bar }: TaskRow) => node.children.length > 0 || bar?.kind === "rollup";
  const offersOf = (row: TaskRow): Suggested[] => (row.bar?.kind === "suggested" ? (data.offers.get(row.node) ?? []) : []);
  /** The dates of a sub-project's line are in the other note. */
  function isMovable(row: TaskRow): boolean {
    if (row.bar?.kind === "suggested") return offersOf(row).length > 0;
    return row.bar !== null && !(row.bar.kind === "rollup" && !row.node.children.length);
  }
  const isResizable = (row: TaskRow) => row.bar?.kind === "own" || (offersOf(row).length === 1 && !isSummary(row));

  function toggle(row: GanttRow): void {
    if (row.kind === "task" && !row.expandable) return;
    if (!toggled.delete(row.key)) toggled.set(row.key, saveRow(row));
    view = { ...view, toggled: [...toggled.values(), ...toRestore] };
    rebuild();
    host.stateChanged(view);
  }
  function activate(key: string, half: "list" | "bar", focus = true): void {
    if (nudge && nudge.key !== key) writeNudge();
    active = key;
    side = half;
    if (!focus) return;
    flushSync();
    focusActive();
  }
  function focusActive(): void {
    if (active === null) return;
    const key = CSS.escape(active);
    const bar = side === "bar" ? root.querySelector<SVGElement>(`[data-bar][data-key="${key}"]`) : null;
    (bar ?? root.querySelector<HTMLElement>(`.row[data-key="${key}"]`))?.focus({ preventScroll: true });
  }

  /* ---------- edits ---------- */

  let queue: Promise<unknown> = Promise.resolve();
  function enqueue(work: () => Promise<boolean>): Promise<boolean> {
    const result = queue.then(work);
    queue = result.catch((error: unknown) => console.error("Markdown Project Planner: the edit failed", error));
    return result.catch(() => false);
  }
  function locate(path: string, id: string): TaskNode | undefined {
    const project = store.getProject(path);
    return project && [...project.tree.byLine.values()].find((node) => ids.of(project, node) === id);
  }
  /** Edits a task when earlier edits are done, as it is by then. */
  function run({ project, uid: id }: TaskRow, work: (node: TaskNode) => Promise<boolean>): Promise<boolean> {
    writeNudge();
    const { path } = project;
    return enqueue(async () => {
      const node = locate(path, id);
      if (node) return work(node);
      new Notice(t("The task isn’t in the note any more."));
      return false;
    });
  }

  /** Dates that are being written, by uid or milestone. They stay on screen until the note has them, or refuses. */
  let held = $state.raw<ReadonlyMap<string, Dates>>(new Map());
  function hold(key: string, dates: Dates, write: Promise<boolean>): void {
    held = new Map([...held, [key, dates]]);
    void write.finally(() => {
      if (held.get(key) !== dates) return;
      held = new Map([...held].filter(([other]) => other !== key));
      if (frame) rebuild();
    });
  }

  /** The dates of a row as they are drawn: with what is being dragged, pressed or written. */
  function datesOf(row: TaskRow): Dates | null {
    const { bar, uid: id } = row;
    if (!bar) return null;
    if (drag?.uid === id && drag.dates) return drag.dates;
    if (nudge?.uid === id && !nudge.milestone) return shiftDates(bar, nudge.days, working);
    return held.get(id) ?? bar;
  }
  function barOf(key: string): Dates | null {
    const row = rowAt(key);
    return row?.kind === "task" ? datesOf(row) : null;
  }

  function moveBar(row: TaskRow, days: number): void {
    const { bar } = row;
    if (!bar || !days) return;
    const dates = shiftDates(bar, days, working);
    const offers = offersOf(row);
    const write = offers.length ? accept(offers, days) : run(row, (node) => actions.shift(row.project.path, node, days));
    hold(row.uid, dates, write);
  }
  function resizeBar(row: TaskRow, edge: Edge, dates: Dates): void {
    const { bar } = row;
    if (!bar || (dates.start === bar.start && dates.end === bar.end)) return;
    const { path } = row.project;
    hold(
      row.uid,
      dates,
      run(row, (node) => {
        if (bar.kind === "suggested") return actions.acceptDates([{ path, node, ...dates }]);
        const { start, end, due } = node.task.parsed.fields;
        return actions.setFields(path, node, resizedFields(bar, edge, dates, (start ?? "") > (end ?? due ?? "9")));
      }),
    );
  }
  /** Writes suggested dates, moved by a number of days if they were dragged. */
  function accept(offers: Suggested[], days = 0): Promise<boolean> {
    writeNudge();
    const wanted = offers.map(({ project, node, start, end }) => ({
      path: project.path,
      id: ids.of(project, node),
      ...shiftDates({ start, end }, days, working),
    }));
    return enqueue(() =>
      actions.acceptDates(
        wanted.flatMap(({ path, id, start, end }) => {
          const node = locate(path, id);
          return node ? [{ path, node, start, end }] : [];
        }),
      ),
    );
  }
  function complete(row: TaskRow): void {
    const { path } = row.project;
    void run(row, (node) => actions.setStatus(path, node, isClosed(node.task.parsed.status) ? "todo" : "done"));
  }
  function edit(row: TaskRow): void {
    writeNudge();
    void enqueue(async () => {
      const node = locate(row.project.path, row.uid);
      if (node) actions.edit(row.project.path, node);
      return false;
    });
  }

  /** A milestone of a project's row. */
  interface MilestoneAt {
    path: string;
    index: number;
    milestone: Milestone;
  }
  const milestoneKey = ({ path, index }: Pick<MilestoneAt, "path" | "index">) => `${path}#${index}`;
  function milestoneDate(at: MilestoneAt): IsoDate {
    const key = milestoneKey(at);
    if (drag?.uid === key && drag.dates) return drag.dates.start;
    if (nudge?.uid === key) return isoOf(dayOf(at.milestone.date) + nudge.days);
    return held.get(key)?.start ?? at.milestone.date;
  }
  function moveMilestone(at: MilestoneAt, date: IsoDate): void {
    const { path, milestone } = at;
    if (date === milestone.date) return;
    writeNudge();
    const write = enqueue(async () => {
      const now = store.getProject(path)?.meta.milestones ?? [];
      const same = now.filter(({ name }) => name === milestone.name);
      const found = same.find((other) => other.date === milestone.date) ?? (same.length === 1 ? same[0] : undefined);
      if (found) return actions.moveMilestone(path, found, date);
      new Notice(t("The milestone isn’t in the note any more."));
      return false;
    });
    hold(milestoneKey(at), { start: date, end: date }, write);
  }
  const milestonesOf = (row: GanttRow) => (row.kind === "group" && row.project ? row.milestones : []);

  /* ---------- dragging ---------- */

  type Kind = "move" | Edge | "link" | "milestone" | "row";
  /** What a pointer went down on. It becomes a drag once it has moved far enough. */
  interface Press {
    kind: Kind;
    pointer: number;
    byMouse: boolean;
    key: string;
    /** Of the task, or the key of the milestone. */
    uid: string;
    milestone: MilestoneAt | null;
    /** Where it went down, on the screen and in time. */
    from: { x: number; y: number; day: number };
    x: number;
    y: number;
  }
  interface Drag {
    kind: Kind;
    key: string;
    uid: string;
    dates: Dates | null;
    /** Days a bar moves by. */
    days: number;
    /** The row a dependency is drawn to, if it can go there. */
    target: TaskRow | null;
    gap: Gap | null;
    /** The pointer in the timeline, where the line of a new dependency ends. */
    tip: { x: number; y: number };
    /** Next to the pointer. */
    note: string;
    x: number;
    y: number;
  }
  let press: Press | null = null;
  let drag = $state.raw<Drag | null>(null);
  let scrolling = 0;

  const dayAt = (clientX: number) =>
    extent.start + (clientX - scroller.getBoundingClientRect().left - listWidth + scroller.scrollLeft) / px;
  /** Height in the list of rows, in rows. */
  const heightAt = (clientY: number) => (clientY - scroller.getBoundingClientRect().top - HEADER + scroller.scrollTop) / rowHeight;
  function hit(event: Event) {
    const target = event.target as Element | null;
    const part = target?.closest?.("[data-part]")?.getAttribute("data-part") ?? null;
    const holder = target?.closest?.("[data-key]") ?? null;
    return { part, holder, row: rowAt(holder?.getAttribute("data-key")), onBox: target?.closest?.("input, button") != null };
  }

  function onPointerDown(event: PointerEvent): void {
    dropHint();
    if (event.button !== 0 || !event.isPrimary || press) return;
    const { part, holder, row, onBox } = hit(event);
    if (!row || onBox || part === "toggle") return;
    const byMouse = event.pointerType === "mouse";
    const from = { x: event.clientX, y: event.clientY, day: dayAt(event.clientX) };
    const start = (kind: Kind, id: string, milestone: MilestoneAt | null = null) => {
      press = { kind, pointer: event.pointerId, byMouse, key: row.key, uid: id, milestone, from, x: from.x, y: from.y };
    };
    if (part === "milestone" && row.kind === "group" && row.project) {
      const index = Number(holder?.getAttribute("data-milestone"));
      const milestone = row.milestones[index];
      const { path } = row.project;
      if (milestone) start("milestone", milestoneKey({ path, index }), { path, index, milestone });
    } else if (row.kind === "task") {
      // Until it is selected, a finger on a bar scrolls the chart.
      if (part === "move" || part === "start" || part === "end" || part === "link") {
        if (byMouse || row.key === active) start(part, row.uid);
      } else if (holder?.classList.contains("row") && (byMouse || part === "row")) {
        if (view.groupBy === "project" && canReorder(rows, row)) start("row", row.uid);
      }
    }
    if (press) writeNudge();
  }
  function onPointerMove(event: PointerEvent): void {
    if (!press) {
      if (event.pointerType !== "touch") onHover(event);
      return;
    }
    if (event.pointerId !== press.pointer) return;
    press.x = event.clientX;
    press.y = event.clientY;
    if (!drag) {
      if (Math.hypot(press.x - press.from.x, press.y - press.from.y) < (press.byMouse ? 4 : 8)) return;
      scroller.setPointerCapture(press.pointer);
      leave();
      autoScroll();
    }
    follow();
  }

  /** What a bar or milestone is, shown when the pointer rests on it. Obsidian's own tooltips can't deal with SVG. */
  let hint = $state.raw<{ text: string; x: number; y: number } | null>(null);
  let hintTimer = 0;
  function onHover(event: PointerEvent): void {
    hovered = rows[Math.floor(heightAt(event.clientY))]?.key ?? null;
    const { part, holder } = hit(event);
    const text = part === "move" || part === "milestone" ? holder?.getAttribute("aria-label") : null;
    if (hint && hint.text === text) return;
    dropHint();
    if (!text) return;
    const { left, top } = root.getBoundingClientRect();
    hintTimer = window.setTimeout(() => (hint = { text, x: event.clientX - left, y: event.clientY - top }), 500);
  }
  function dropHint(): void {
    window.clearTimeout(hintTimer);
    if (hint) hint = null;
  }
  function leave(): void {
    hovered = null;
    dropHint();
  }

  /** Works out what letting go now would do. */
  function follow(): void {
    if (!press) return;
    const { kind, key, uid: id, from, x, y, milestone } = press;
    const box = root.getBoundingClientRect();
    const tip = { x: xOf(dayAt(x)), y: heightAt(y) * rowHeight };
    const base: Drag = { kind, key, uid: id, dates: null, days: 0, target: null, gap: null, tip, note: "", x: x - box.left, y: y - box.top };
    const delta = Math.round(dayAt(x) - from.day);
    if (milestone) {
      const date = isoOf(dayOf(milestone.milestone.date) + delta);
      const dates = { start: date, end: date };
      drag = { ...base, dates, note: t("{name}: {dates}", { name: milestone.milestone.name, dates: noteFor(dates, delta, false) }) };
      return;
    }
    const row = rowAt(key);
    if (row?.kind !== "task" || (kind !== "row" && !row.bar)) {
      stopDrag();
      return;
    }
    const { bar } = row;
    if (kind === "row") {
      const gap = gapAt(rows, row, heightAt(y));
      drag = { ...base, gap, note: titleOf(row) };
    } else if (kind === "link") {
      const { target, note } = linkTarget(row, x, y);
      drag = { ...base, target, note };
    } else if (bar && kind === "move") {
      const days = moveDays(bar, delta, working);
      const dates = shiftDates(bar, days, working);
      drag = { ...base, days, dates, note: noteFor(dates, days, working) };
    } else if (bar && (kind === "start" || kind === "end")) {
      const dates = resize(bar, kind, delta, working);
      drag = { ...base, dates, note: noteFor(dates, dayOf(dates.end) - dayOf(dates.start) + 1, false, true) };
    }
  }
  const noteFor = (dates: Dates, days: number, inWorkingDays: boolean, isLength = false) =>
    `${shortRange(dates, today, locale)} · ${isLength ? dayCount(days) : signedDays(days, inWorkingDays)}`;

  function linkTarget(row: TaskRow, x: number, y: number): { target: TaskRow | null; note: string } {
    const waiting = rows[Math.floor(heightAt(y))];
    const dates = waiting?.kind === "task" ? datesOf(waiting) : null;
    const over = xOf(dayAt(x));
    const near = dates && over > xOf(dayOf(dates.start)) - 14 && over < xOf(dayOf(dates.end) + 1) + 14;
    if (waiting?.kind !== "task" || !near || waiting.uid === row.uid) return { target: null, note: t("Drop on the task that has to wait") };
    if (waiting.project.path !== row.project.path) return { target: null, note: t("Tasks of different projects can’t be linked") };
    if (waiting.node.blockers.includes(row.node)) return { target: null, note: t("“{task}” already waits on this", { task: titleOf(waiting) }) };
    return { target: waiting, note: t("“{task}” waits on “{other}”", { task: titleOf(waiting), other: titleOf(row) }) };
  }

  /** Scrolls while the pointer is held near an edge, and makes the timeline longer when it gets to the end. */
  function autoScroll(): void {
    scrolling = root.win.requestAnimationFrame(autoScroll);
    if (!press || !drag) return;
    const { left, right, top, bottom } = scroller.getBoundingClientRect();
    const speed = (at: number, low: number, high: number) => {
      const zone = Math.min(36, (high - low) / 5);
      if (at < low + zone) return -Math.min(18, (low + zone - at) / 2);
      return at > high - zone ? Math.min(18, (at - high + zone) / 2) : 0;
    };
    const dx = press.kind === "row" ? 0 : speed(press.x, left + listWidth, right);
    const dy = press.kind === "row" || press.kind === "link" ? speed(press.y, top + HEADER, bottom) : 0;
    if (!dx && !dy) return;
    if (dx < 0 && scroller.scrollLeft < 40) setExtent({ ...extent, start: extent.start - Math.ceil(400 / px) });
    if (dx > 0 && scroller.scrollLeft > fullWidth - timelineWidth - 40) {
      setExtent({ ...extent, end: extent.end + Math.ceil(400 / px) });
      flushSync();
    }
    scroller.scrollBy({ left: dx, top: dy, behavior: "instant" });
    onScroll();
    follow();
  }

  function onPointerUp(event: PointerEvent): void {
    if (event.pointerId !== press?.pointer) return;
    if (drag) {
      if (frame) rebuild();
      follow();
    }
    const [done, { milestone }] = [drag, press];
    const row = rowAt(done?.key);
    stopDrag();
    if (!done) return;
    if (milestone && done.dates) moveMilestone(milestone, done.dates.start);
    if (row?.kind !== "task") return;
    const { path } = row.project;
    if (done.kind === "move") moveBar(row, done.days);
    else if ((done.kind === "start" || done.kind === "end") && done.dates) resizeBar(row, done.kind, done.dates);
    else if (done.kind === "link" && done.target) {
      const { target } = done;
      void run(target, async (node) => {
        const on = locate(path, row.uid);
        return on ? actions.link(path, node, on) : false;
      });
    } else if (done.kind === "row" && done.gap) {
      const { beside, position } = done.gap;
      void run(row, async (node) => {
        const other = locate(path, beside.uid);
        return other ? actions.place(path, node, other, position) : false;
      });
    }
    activate(row.key, done.kind === "row" ? "list" : "bar");
  }
  function stopDrag(): void {
    root.win.cancelAnimationFrame(scrolling);
    if (press && drag && scroller.hasPointerCapture(press.pointer)) scroller.releasePointerCapture(press.pointer);
    press = null;
    drag = null;
  }
  function onPointerCancel(event: PointerEvent): void {
    if (event.pointerId === press?.pointer) stopDrag();
  }
  function onWindowKey(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !press) return;
    event.preventDefault();
    event.stopPropagation();
    stopDrag();
  }

  /* ---------- moving with the keyboard ---------- */

  /** Days pressed so far. They are written together once the keys rest. */
  interface Nudge {
    key: string;
    uid: string;
    milestone: MilestoneAt | null;
    days: number;
  }
  let nudge = $state.raw<Nudge | null>(null);
  let nudgeTimer = 0;
  let spoken = $state("");

  function nudgeBy(key: string, id: string, milestone: MilestoneAt | null, step: number): void {
    if (nudge && nudge.uid !== id) writeNudge();
    nudge = { key, uid: id, milestone, days: (nudge?.days ?? 0) + step };
    window.clearTimeout(nudgeTimer);
    nudgeTimer = window.setTimeout(writeNudge, 700);
    const date = milestone && milestoneDate(milestone);
    const dates = date ? { start: date, end: date } : barOf(key);
    if (dates) spoken = spokenRange(dates, today, locale);
    if (!milestone) revealBar(key);
  }
  function dropNudge(): Nudge | null {
    window.clearTimeout(nudgeTimer);
    const last = nudge;
    nudge = null;
    return last;
  }
  function writeNudge(): void {
    if (!nudge) return;
    if (frame) rebuild();
    const last = dropNudge();
    if (!last?.days) return;
    const row = rowAt(last.key);
    if (last.milestone) moveMilestone(last.milestone, isoOf(dayOf(last.milestone.milestone.date) + last.days));
    else if (row?.kind === "task") moveBar(row, last.days);
  }

  function onKey(event: KeyboardEvent): void {
    const { key, shiftKey } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { row, holder, onBox } = hit(event);
    if (!row || (onBox && key !== "Escape")) return;
    const index = indexOf.get(row.key) ?? 0;
    const onBar = holder?.hasAttribute("data-bar") ?? false;
    const sideways = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
    const onMilestone = Number(holder?.getAttribute("data-milestone") ?? -1);
    const page = Math.max(1, Math.floor(viewHeight / rowHeight) - 2);
    const goTo = (next: number) => {
      const to = rows[Math.max(0, Math.min(rows.length - 1, next))];
      if (!to) return;
      revealRow(indexOf.get(to.key) ?? 0);
      activate(to.key, side);
      if (side === "bar") revealBar(to.key);
    };
    if (shiftKey && sideways && onMilestone >= 0 && row.kind === "group" && row.project) {
      const milestone = row.milestones[onMilestone];
      const at = milestone && { path: row.project.path, index: onMilestone, milestone };
      if (at) nudgeBy(row.key, milestoneKey(at), at, sideways);
    } else if (shiftKey && sideways && onBar && row.kind === "task") {
      if (isMovable(row)) nudgeBy(row.key, row.uid, null, sideways);
      else spoken = t("These dates come from the sub-project");
    } else if (key === "ArrowDown") goTo(index + 1);
    else if (key === "ArrowUp") goTo(index - 1);
    else if (key === "Home") goTo(0);
    else if (key === "End") goTo(rows.length - 1);
    else if (key === "PageDown") goTo(index + page);
    else if (key === "PageUp") goTo(index - page);
    else if (sideways && !shiftKey) step(row, index, onBar, sideways);
    else if (key === "Enter") {
      if (row.kind === "task") edit(row);
      else toggle(row);
    } else if (key === " ") toggle(row);
    else if (key.toLowerCase() === "x" && row.kind === "task") complete(row);
    else if (key === "Escape" && nudge) {
      dropNudge();
      spoken = t("Not moved");
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  /** Left and right in a tree: close or go to the parent, open or go inside. From a row without subtasks, right leads to its bar. */
  function step(row: GanttRow, index: number, onBar: boolean, direction: number): void {
    const expandable = row.kind === "group" || row.expandable;
    if (onBar) {
      if (direction < 0) activate(row.key, "list");
    } else if (direction > 0) {
      if (expandable && row.collapsed) toggle(row);
      else if (row.kind === "task" && row.bar) {
        activate(row.key, "bar");
        revealBar(row.key);
      }
    } else if (expandable && !row.collapsed) toggle(row);
    else {
      const depth = (other: GanttRow) => (other.kind === "group" ? other.level : other.level + 2);
      let parent = index - 1;
      while (parent >= 0 && depth(rows[parent] ?? row) >= depth(row)) parent--;
      const to = rows[parent];
      if (!to) return;
      revealRow(parent);
      activate(to.key, "list");
    }
  }

  /* ---------- clicks and menus ---------- */

  function onClick(event: MouseEvent): void {
    const { part, holder, onBox } = hit(event);
    const row = rows[Math.floor(heightAt(event.clientY))];
    if (!row || onBox) return;
    const inList = holder?.classList.contains("row") ?? false;
    if (part === "milestone") {
      (holder as SVGElement).focus({ preventScroll: true });
      active = row.key;
      return;
    }
    if (part === "toggle" || (inList && row.kind === "group")) toggle(row);
    activate(row.key, inList ? "list" : "bar");
    if (inList && part !== "toggle") revealBar(row.key);
  }
  function onDoubleClick(event: MouseEvent): void {
    const { row, part, onBox } = hit(event);
    if (row?.kind === "task" && !onBox && part !== "toggle") edit(row);
  }

  /** What builds up a plan: subtasks, dependencies and parents. */
  function shortcutsOf(row: GanttRow): Shortcut[] {
    if (row.kind === "group") {
      const { project } = row;
      if (!project || row.level) return [];
      return [{ name: "plus", label: t("Add task to {project}", { project: project.name }), run: () => new QuickAddModal(app, actions.planner, project.path).open() }];
    }
    const { path } = row.project;
    return [
      { name: "plus", label: t("Add subtask"), run: () => void addSubtask(row) },
      { name: "link", label: t("Wait on another task"), run: () => void run(row, (node) => actions.pickDependency(path, node)) },
      row.node.parent
        ? { name: "corner-left-up", label: t("Take out of its parent"), run: () => void run(row, (node) => actions.leaveParent(path, node)) }
        : { name: "list-tree", label: t("Make it a subtask"), run: () => void run(row, (node) => actions.pickParent(path, node)) },
    ];
  }
  async function addSubtask(row: TaskRow): Promise<void> {
    if (row.expandable && row.collapsed) toggle(row);
    await run(row, (node) => actions.askSubtask(row.project.path, node));
  }

  function onContextMenu(event: MouseEvent): void {
    const { row } = hit(event);
    // A long press that is about to become a drag.
    if (!row || drag) return;
    press = null;
    event.preventDefault();
    activate(row.key, side, false);
    const menu = new Menu();
    if (row.kind === "group") {
      const { project } = row;
      menu.addItem((item) =>
        item
          .setTitle(row.collapsed ? t("Expand") : t("Collapse"))
          .setIcon(row.collapsed ? "chevrons-up-down" : "chevrons-down-up")
          .onClick(() => toggle(row)),
      );
      for (const { name, label, run } of shortcutsOf(row)) menu.addItem((item) => item.setTitle(label).setIcon(name).onClick(run));
      if (project) {
        menu.addItem((item) =>
          item.setTitle(t("Open note")).setIcon("file-text").onClick(() => void app.workspace.openLinkText(project.path, "", "tab")),
        );
      }
      menu.showAtMouseEvent(event);
      return;
    }
    const { path } = row.project;
    const { fields, status } = row.node.task.parsed;
    menu.addItem((item) => item.setTitle(t("Edit")).setIcon("pencil").onClick(() => edit(row)));
    menu.addItem((item) =>
      item
        .setTitle(t("Show in note"))
        .setIcon("file-text")
        .onClick(
          () =>
            void run(row, async (node) => {
              await actions.jump(path, node);
              return false;
            }),
        ),
    );
    menu.addItem((item) =>
      item
        .setTitle(actions.companionOf(path, row.node) ? t("Open companion note") : t("Create companion note"))
        .setIcon("notebook-pen")
        .onClick(
          () =>
            void run(row, async (node) => {
              await actions.companion(path, node);
              return false;
            }),
        ),
    );
    const offers = offersOf(row);
    if (offers.length) {
      menu.addItem((item) =>
        item
          .setTitle(isSummary(row) ? t("Accept suggested dates of subtasks ({count})", { count: offers.length }) : t("Accept suggested dates"))
          .setIcon("check")
          .onClick(() => void accept(offers)),
      );
    }
    menu.addSeparator();
    for (const [value, name] of STATUSES) {
      menu.addItem((item) =>
        item
          .setTitle(name)
          .setChecked(status === value)
          .onClick(() => {
            if (status !== value) void run(row, (node) => actions.setStatus(path, node, value));
          }),
      );
    }
    menu.addSeparator();
    for (const { name, label, run } of shortcutsOf(row)) menu.addItem((item) => item.setTitle(label).setIcon(name).onClick(run));
    for (const id of new Set(fields.dependsOn)) {
      const blocker = row.project.tree.byId.get(id);
      const name = blocker ? plainTitle(blocker.task.parsed.title) : t("{id} (not in the note)", { id });
      menu.addItem((item) =>
        item
          .setTitle(t("Stop waiting on “{task}”", { task: name.length > 40 ? `${name.slice(0, 40)}…` : name }))
          .setIcon("unlink")
          .onClick(() => void run(row, (node) => actions.removeDependency(path, node, id))),
      );
    }
    menu.showAtMouseEvent(event);
  }

  /* ---------- the width of the list ---------- */

  let resizing: { x: number; width: number } | null = null;
  function setListWidth(width: number): void {
    view = { ...view, listWidth: Math.min(LIST.max, Math.max(LIST.min, Math.round(width))) };
  }
  const divider = {
    down(event: PointerEvent) {
      if (event.button !== 0) return;
      event.stopPropagation();
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      resizing = { x: event.clientX, width: listWidth };
    },
    move(event: PointerEvent) {
      if (resizing) setListWidth(resizing.width + event.clientX - resizing.x);
    },
    up() {
      if (!resizing) return;
      resizing = null;
      host.stateChanged(view);
    },
    key(event: KeyboardEvent) {
      const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!direction) return;
      event.preventDefault();
      event.stopPropagation();
      setListWidth(listWidth + direction * 20);
      host.stateChanged(view);
    },
  };

  /* ---------- export ---------- */

  function exportMenu(event: MouseEvent): void {
    const button = event.currentTarget as HTMLElement;
    const { left, bottom } = button.getBoundingClientRect();
    const menu = new Menu();
    menu.addItem((item) => item.setTitle(t("Save as PNG")).setIcon("image").onClick(() => void exportAs("png")));
    // A phone has no print dialog that an app can open.
    if (!Platform.isMobile) {
      menu.addItem((item) => item.setTitle(t("Print")).setIcon("printer").onClick(() => void exportAs("print")));
    }
    menu.showAtPosition({ x: left, y: bottom + 4 }, button.doc);
  }
  async function exportAs(kind: "png" | "print"): Promise<void> {
    if (!rows.length) {
      new Notice(t("There is nothing to export."));
      return;
    }
    const [only] = data.shown.length === 1 ? data.shown : [];
    const now = dayOf(today);
    const range = span ?? { start: now, end: now + 1 };
    const air = Math.max(1, Math.ceil((range.end - range.start) * 0.02));
    const options: ChartOptions = {
      rows,
      links: chart.links,
      // A last milestone needs room for its name.
      span: { start: range.start - air, end: range.end + air + Math.ceil(60 / px) },
      px,
      weekStart: data.weekStart,
      locale,
      today,
    };
    try {
      if (kind === "png") {
        const name = only ? t("{project} Gantt {date}", { project: only.name, date: today }) : t("Projects Gantt {date}", { date: today });
        await savePng(app, root, options, barColor, name, only?.path ?? "");
      } else await print(root, options, barColor, `${only?.name ?? t("Projects")}, ${shortRange({ start: today, end: today }, "", locale)}`);
    } catch (error) {
      console.error("Markdown Project Planner: the chart could not be exported", error);
      new Notice(t("The chart could not be exported."));
    }
  }

  const overdue = (row: TaskRow) => row.warnings.some(({ kind }) => kind === "overdue");
  /** The row with an Accept button. */
  const offering = $derived.by(() => {
    if (drag || nudge) return [];
    return [...new Set([hovered, active])].flatMap((key) => {
      const row = rowAt(key);
      const index = indexOf.get(key ?? "");
      if (row?.kind !== "task" || index === undefined || held.has(row.uid)) return [];
      const [offers, dates] = [offersOf(row), datesOf(row)];
      if (!offers.length || !dates) return [];
      const label = isSummary(row) ? t("Accept {count}", { count: offers.length }) : t("Accept");
      return [{ row, index, offers, label, x: xOf(dayOf(dates.end) + 1) + (touch ? 62 : 28) }];
    });
  });
  const floating = $derived(drag?.note ? { text: drag.note, x: drag.x, y: drag.y } : drag ? null : hint);
  const noteLeft = $derived(floating !== null && floating.x > viewWidth - 240);
  const barLabel = (row: TaskRow, bar: BarData) => barName(row, datesOf(row) ?? bar, today, locale);
  // The example is code, so the sentence is cut in two around it.
  const [beforeExample = "", afterExample = ""] = t(
    "Run the command “{command}” to create one, or add a property like {example} to a note.",
    { command: t("New project") },
  ).split("{example}");
</script>

<div class={["gantt", { touch, dragging: drag !== null, linking: drag?.kind === "link" }]} style:--list={`${listWidth}px`} bind:this={root}>
  <Toolbar
    projects={data.projects}
    {view}
    zoom={fitted ? null : view.zoom}
    suggestions={chart.suggestions.length}
    {change}
    {setZoom}
    {fit}
    today={showToday}
    acceptAll={() => void accept(chart.suggestions)}
    {exportMenu}
    refresh={() => void actions.refresh()}
    undo={() => {
      writeNudge();
      void enqueue(() => actions.undo());
    }}
  />

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class={["scroller", { hiddenAway: !rows.length }]}
    data-ignore-swipe="true"
    bind:this={scroller}
    onscroll={onScroll}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
    onpointerleave={leave}
  >
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="content"
      style:width={`${listWidth + fullWidth}px`}
      onpointerdown={onPointerDown}
      onclick={onClick}
      ondblclick={onDoubleClick}
      oncontextmenu={onContextMenu}
      onkeydown={onKey}
      ondragstart={(event) => event.preventDefault()}
    >
      <div class="head" style:height={`${HEADER}px`}>
        <div class="corner">{t("Task")}</div>
        <svg width={fullWidth} height={HEADER} aria-hidden="true">
          {#each cells.top as { start, end, label } (start)}
            <line class="tick" x1={xOf(start)} x2={xOf(start)} y1="0" y2={HEADER / 2} />
            <!-- Stays in view while any of its period does. -->
            <text class="top" x={Math.max((start - extent.start) * px, Math.min(scrollLeft, (end - extent.start) * px - measure(label) - 12)) + 6} y={HEADER / 4} dy=".36em">{label}</text>
          {/each}
          {#each cells.bottom as { start, end, label } (start)}
            {const [x1, x2] = $derived([xOf(start), xOf(end)])}
            <line class="tick" {x1} x2={x1} y1={HEADER / 2} y2={HEADER} />
            {#if tier === "day"}
              {#if start === dayOf(today)}<circle class="now" cx={(x1 + x2) / 2} cy={HEADER * 0.75} r="10" />{/if}
              <text class={["bottom", { now: start === dayOf(today) }]} x={(x1 + x2) / 2} y={HEADER * 0.75} dy=".36em" text-anchor="middle">{label}</text>
            {:else if x2 - x1 > 22}
              <text class="bottom" x={x1 + 6} y={HEADER * 0.75} dy=".36em">{label}</text>
            {/if}
          {/each}
          {#if tier !== "day"}<path class="now" d={`M${todayX - 5} ${HEADER - 7}h10l-5 7Z`} />{/if}
        </svg>
      </div>

      <div class="body" style:height={`${bodyHeight}px`}>
        <div class="list">
          <div role="treegrid" aria-label={t("Tasks")} aria-rowcount={rows.length} class="rows">
            {#each visible as { row, index } (row.key)}
              <Row
                {row}
                {index}
                height={rowHeight}
                active={row.key === active}
                hovered={row.key === hovered}
                tabbable={row.key === tabbable}
                moving={drag?.kind === "row" && drag.key === row.key}
                grip={touch && row.key === active && row.kind === "task" && view.groupBy === "project" && canReorder(rows, row)}
                mixed={view.groupBy !== "project" && data.shown.length > 1}
                shortcuts={Platform.isPhone || listWidth < 220 ? [] : shortcutsOf(row)}
                tick={() => {
                  if (row.kind === "task") complete(row);
                }}
              />
            {/each}
          </div>
          {#if drag?.gap}<div class="gap" style:top={`${drag.gap.index * rowHeight}px`}></div>{/if}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
          <div
            class="divider"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("Width of the task list")}
            aria-valuenow={listWidth}
            aria-valuemin={LIST.min}
            aria-valuemax={LIST.max}
            tabindex="0"
            onpointerdown={divider.down}
            onpointermove={divider.move}
            onpointerup={divider.up}
            onpointercancel={divider.up}
            onkeydown={divider.key}
            ondblclick={(event) => {
              event.stopPropagation();
              setListWidth(LIST.initial);
              host.stateChanged(view);
            }}
          ></div>
        </div>

        <svg class="timeline" width={fullWidth} height={bodyHeight} role="group" aria-label={t("Timeline")} data-tooltip-delay="0">
          <defs>
            {#each ["start", "end"] as guessed (guessed)}
              <linearGradient id={`${uid}-fade-${guessed}`} x1={guessed === "start" ? 1 : 0} x2={guessed === "start" ? 0 : 1}>
                <stop offset="0.35" stop-color="white" />
                <stop offset="1" stop-color="white" stop-opacity="0.08" />
              </linearGradient>
              <mask id={`${uid}-${guessed}`} maskContentUnits="objectBoundingBox" x="-0.1" width="1.2" y="-0.2" height="1.4">
                <rect x="-0.1" width="1.2" y="-0.2" height="1.4" fill={`url(#${uid}-fade-${guessed})`} />
              </mask>
            {/each}
          </defs>
          {#each shaded as { start, end } (start)}
            <rect class="weekend" x={xOf(start)} width={xOf(end) - xOf(start)} height={bodyHeight} />
          {/each}
          {#each visible as { row, index } (row.key)}
            <rect
              class={["band", { group: row.kind === "group" && !row.level, hovered: row.key === hovered, active: row.key === active }]}
              y={index * rowHeight}
              width={fullWidth}
              height={rowHeight}
            />
            <line class="rule" x2={fullWidth} y1={(index + 1) * rowHeight - 0.5} y2={(index + 1) * rowHeight - 0.5} />
          {/each}
          {#each cells.bottom as { start } (start)}
            <line class="tick" x1={xOf(start)} x2={xOf(start)} y2={bodyHeight} />
          {/each}
          <line class="today" x1={todayX} x2={todayX} y2={bodyHeight} />
          {#each links as link (`${link.from} ${link.to}`)}
            <path class={linkClass(link)} d={link.line} />
            <path class={[linkClass(link), "tip"]} d={link.head} />
          {/each}

          {#each visible as { row, index } (row.key)}
            {#if row.kind === "task"}
              {const dates = $derived(datesOf(row))}
              {#if row.bar && dates}
                {const x = $derived(xOf(dayOf(dates.start)))}
                <Bar
                  rowKey={row.key}
                  bar={row.bar}
                  {x}
                  width={xOf(dayOf(dates.end) + 1) - x}
                  dueX={row.due === null ? null : xOf(dayOf(row.due) + 1)}
                  y={index * rowHeight}
                  height={rowHeight}
                  summary={isSummary(row)}
                  closed={isClosed(row.node.task.parsed.status)}
                  overdue={overdue(row)}
                  color={barColor(row.project.meta.color)}
                  name={barLabel(row, row.bar)}
                  handles={drag ? drag.key === row.key : row.key === hovered || row.key === active}
                  movable={isMovable(row)}
                  resizable={isResizable(row)}
                  {touch}
                  tabbable={row.key === tabbable}
                  dragged={drag?.uid === row.uid}
                  target={drag?.target?.key === row.key}
                  maskId={uid}
                />
              {/if}
            {:else if row.project && row.milestones.length}
              {const path = $derived(row.project.path)}
              {const placedMilestones = $derived(
                milestoneLabels(
                  milestonesOf(row).map((milestone, i) => ({ ...milestone, date: milestoneDate({ path, index: i, milestone }) })),
                  (date) => xOf(dayOf(date) + 0.5),
                  measure,
                ),
              )}
              {#each placedMilestones as { milestone, index: i, x, label } (i)}
                <g
                  class={["milestone", { dragged: drag?.uid === milestoneKey({ path, index: i }) }]}
                  transform={`translate(0 ${index * rowHeight})`}
                  role="button"
                  tabindex={row.key === tabbable ? 0 : -1}
                  aria-label={milestoneName(milestone, milestone.date, today, locale)} data-tooltip-delay="0"
                  data-key={row.key}
                  data-milestone={i}
                  data-part="milestone"
                >
                  <circle class="ring" cx={x} cy={rowHeight / 2} r={rowHeight * 0.4} />
                  <rect class="hit" x={x - rowHeight / 2} width={rowHeight} height={rowHeight} />
                  <path d={diamond(x, rowHeight)} />
                  <text x={x + rowHeight * 0.25 + 5} y={rowHeight / 2} dy=".36em">{label}</text>
                </g>
              {/each}
            {/if}
          {/each}

          {#if drag?.kind === "link"}
            {const dates = $derived(barOf(drag.key))}
            {#if dates}
              <path
                class="drawing"
                d={`M${xOf(dayOf(dates.end) + 1)} ${((indexOf.get(drag.key) ?? 0) + 0.5) * rowHeight}L${drag.tip.x} ${drag.tip.y}`}
              />
            {/if}
          {/if}
          {#if drag?.dates}
            {const [x1, x2] = $derived([xOf(dayOf(drag.dates.start)), xOf(dayOf(drag.dates.end) + 1)])}
            <path class="guide" d={`M${x1} 0V${bodyHeight}${drag.kind === "milestone" ? "" : `M${x2} 0V${bodyHeight}`}`} />
          {/if}
        </svg>

        {#each offering as { row, index, offers, x, label } (row.key)}
          <button
            type="button"
            class="accept"
            style:top={`${index * rowHeight}px`}
            style:left={`${listWidth + Math.max(scrollLeft + 8, Math.min(x, scrollLeft + timelineWidth - measure(label) - 30))}px`}
            style:height={`${rowHeight - 6}px`}
            data-tooltip-delay="0"
            aria-label={isSummary(row)
              ? plural(offers.length, "Accept suggested dates of {n} subtask", "Accept suggested dates of {n} subtasks")
              : t("Accept suggested dates of {task}", { task: titleOf(row) })}
            onclick={(event) => {
              event.stopPropagation();
              void accept(offers);
            }}
          >
            {label}
          </button>
        {/each}
      </div>
    </div>
  </div>

  {#if !rows.length}
    <div class="empty">
      {#if !data.projects.length}
        <p class="empty-title">{t("No projects yet")}</p>
        <p>{beforeExample}<code>project: my-project</code>{afterExample}</p>
      {:else if !data.shown.length}
        <p class="empty-title">{t("Project not found")}</p>
        <p>{t("No note has the chosen project ID.")}</p>
        <button type="button" onclick={() => change({ projects: [] })}>{t("Show all projects")}</button>
      {:else}
        <p class="empty-title">{t("Nothing to show")}</p>
        <p>{t("There are no tasks here, or they are all hidden by the filters.")}</p>
        <button type="button" onclick={() => change({ showDone: true, showCancelled: true })}>{t("Show all tasks")}</button>
      {/if}
    </div>
  {/if}
  {#if floating}
    <div class={["note", { left: noteLeft }]} aria-hidden="true" style:left={`${floating.x + (noteLeft ? -14 : 14)}px`} style:top={`${floating.y + 18}px`}>
      {floating.text}
    </div>
  {/if}
  <p class="spoken" role="status">{spoken}</p>
</div>

<style>
  :global(.workspace-leaf-content .view-content.markdown-project-planner-gantt) {
    padding: 0;
    overflow: hidden;
  }
  .gantt {
    --line: color-mix(in srgb, var(--background-modifier-border) 60%, transparent);
    --group: color-mix(in srgb, var(--background-modifier-border) 45%, transparent);
    --hover: var(--background-modifier-hover);
    --active: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
    --indent: 14px;
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    font-size: var(--font-ui-small);
    container-type: inline-size;
  }
  .scroller {
    /* Labels in here are for screen readers, and Obsidian's tooltip for them fails on SVG. */
    /* Obsidian's tooltips fail on SVG. It reads this after a delay, when a shape may be gone, so shapes also set that to 0. */
    --no-tooltip: true;
    flex: 1;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .hiddenAway {
    visibility: hidden;
  }
  .content {
    position: relative;
  }
  .head {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    background: var(--background-primary);
    box-shadow: inset 0 -1px var(--background-modifier-border);
  }
  .head svg {
    flex: none;
  }
  .corner {
    position: sticky;
    left: 0;
    z-index: 1;
    flex: none;
    display: flex;
    align-items: flex-end;
    box-sizing: border-box;
    width: var(--list);
    padding: 0 var(--size-4-3) 5px;
    border-inline-end: 1px solid var(--background-modifier-border);
    background: var(--background-primary);
    box-shadow: inset 0 -1px var(--background-modifier-border);
    color: var(--text-muted);
  }
  .body {
    position: relative;
  }
  .list {
    position: sticky;
    left: 0;
    z-index: 2;
    box-sizing: border-box;
    width: var(--list);
    height: 100%;
    border-inline-end: 1px solid var(--background-modifier-border);
    background: var(--background-primary);
  }
  .rows {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .divider {
    position: absolute;
    top: 0;
    right: -4px;
    width: 7px;
    height: 100%;
    cursor: col-resize;
    touch-action: none;
  }
  .divider:hover,
  .divider:focus-visible {
    background: linear-gradient(to right, transparent 2px, var(--interactive-accent) 2px 5px, transparent 5px);
    outline: none;
  }
  .gap {
    position: absolute;
    left: 0;
    right: 0;
    height: 2px;
    margin-top: -1px;
    background: var(--interactive-accent);
    pointer-events: none;
  }
  .timeline {
    position: absolute;
    top: 0;
    left: var(--list);
    display: block;
  }
  .tick {
    stroke: var(--line);
    shape-rendering: crispEdges;
  }
  .rule {
    stroke: var(--line);
  }
  text {
    fill: var(--text-normal);
    font-size: var(--font-ui-small);
  }
  .top {
    font-weight: var(--font-medium);
  }
  .bottom {
    fill: var(--text-muted);
    font-size: var(--font-ui-smaller);
    font-variant-numeric: tabular-nums;
  }
  circle.now,
  path.now {
    fill: var(--interactive-accent);
  }
  text.now {
    fill: var(--text-on-accent);
  }
  .weekend {
    fill: color-mix(in srgb, var(--background-modifier-border) 28%, transparent);
  }
  .band {
    fill: none;
  }
  .band.group {
    fill: var(--group);
  }
  .band.hovered {
    fill: var(--hover);
  }
  .band.active {
    fill: var(--active);
  }
  .today {
    stroke: var(--interactive-accent);
    stroke-width: 1.5;
  }
  .arrow {
    fill: none;
    stroke: var(--text-faint);
    stroke-width: 1.2;
    pointer-events: none;
  }
  .arrow.near {
    stroke: var(--text-normal);
    stroke-width: 1.6;
  }
  .arrow.conflict {
    stroke: var(--color-red);
  }
  .arrow.tip {
    fill: var(--text-faint);
    stroke: none;
  }
  .arrow.tip.near {
    fill: var(--text-normal);
  }
  .arrow.tip.conflict {
    fill: var(--color-red);
  }
  .milestone {
    cursor: grab;
    outline: none;
  }
  .milestone path {
    fill: var(--text-normal);
  }
  .milestone text {
    font-weight: var(--font-medium);
  }
  .milestone.dragged path {
    fill: var(--interactive-accent);
  }
  .milestone .hit,
  .ring {
    fill: transparent;
  }
  .milestone:focus-visible .ring {
    stroke: var(--interactive-accent);
    stroke-width: 2;
  }
  .drawing {
    fill: none;
    stroke: var(--interactive-accent);
    stroke-width: 2;
    stroke-dasharray: 5 4;
    pointer-events: none;
  }
  .guide {
    fill: none;
    stroke: var(--interactive-accent);
    stroke-opacity: 0.5;
    stroke-dasharray: 3 3;
    pointer-events: none;
  }
  .dragging .scroller {
    cursor: grabbing;
  }
  .linking .scroller {
    cursor: crosshair;
  }
  .accept {
    position: absolute;
    z-index: 1;
    margin-top: 3px;
    padding: 0 var(--size-4-2);
    background: var(--interactive-accent);
    color: var(--text-on-accent);
    font-size: var(--font-ui-smaller);
  }
  .accept:hover {
    background: var(--interactive-accent-hover);
  }
  .note {
    position: absolute;
    z-index: 4;
    max-width: 280px;
    padding: var(--size-4-1) var(--size-4-2);
    border-radius: var(--radius-s);
    background: var(--background-modifier-message);
    color: var(--text-on-accent);
    font-size: var(--font-ui-smaller);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .note.left {
    transform: translateX(-100%);
  }
  .empty {
    position: absolute;
    inset: 15vh 0 auto;
    padding: var(--size-4-4);
    color: var(--text-muted);
    text-align: center;
  }
  .empty p {
    max-width: 34em;
    margin: 0 auto var(--size-4-2);
  }
  .empty .empty-title {
    color: var(--text-normal);
    font-size: var(--font-ui-large);
    font-weight: var(--font-semibold);
  }
  .spoken {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
  }
  /* Room for Obsidian's floating bar over the last rows. */
  :global(.is-phone) .content {
    padding-bottom: calc(var(--navbar-height, 0px) + var(--navbar-bottom-offset, 0px));
  }
  @container (max-width: 500px) {
    .content {
      --indent: 8px;
    }
  }
</style>
