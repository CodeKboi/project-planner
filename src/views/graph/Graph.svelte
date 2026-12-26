<script lang="ts">
  import { Platform } from "obsidian";
  import { onMount, tick, untrack } from "svelte";
  import { buildGraph } from "../../lib/graph";
  import type { TaskGraph } from "../../lib/graphTypes";
  import { plural, t } from "../../lib/i18n";
  import { isBlocked } from "../../lib/tree";
  import type { Project, TaskNode } from "../../lib/types";
  import { todayIso } from "../../planner";
  import { TaskIds } from "../board/identity";
  import { GraphCanvas } from "./canvas";
  import Details from "./Details.svelte";
  import { plainTitle } from "./label";
  import Mark from "./Mark.svelte";
  import { isArrow, step } from "./navigate";
  import { findSaved, type GraphState, type SavedTask } from "./state";
  import { STATES } from "./theme";
  import Toolbar from "./Toolbar.svelte";
  import type { GraphHost, GraphUi } from "./ui";

  const { host, initial }: { host: GraphHost; initial: GraphState } = $props();
  const { actions, app } = untrack(() => host);
  const { store } = actions.planner;
  const uid = $props.id();
  const NONE: TaskGraph = { nodes: [], edges: [], counts: { done: 0, next: 0, later: 0, cancelled: 0 } };

  let view = $state.raw(untrack(() => initial));
  const ids = new TaskIds();
  /** Parents shown as boxes, by uid. */
  let expanded = new Set<string>();
  /** Expanded parents from a saved state, until their project is there to look them up in. */
  let toExpand: SavedTask[] | null = untrack(() => initial.expanded);
  let selected = $state<string | null>(null);
  let panel = $state(false);
  let query = $state("");
  /** The match the search is at, by uid. */
  let current = $state<string | null>(null);
  let data = $state.raw(untrack(read));

  let root: HTMLElement;
  let region: HTMLElement;
  let surface: HTMLElement;
  let details = $state<{ focus(): void }>();
  let canvas: GraphCanvas | undefined;
  /** The direction and the project the canvas shows. */
  let drawn: string | null = null;
  let frame = 0;

  const { project, graph } = $derived(data);
  const chosen = $derived(selected === null ? undefined : data.byUid.get(selected));

  /* ---------- keeping up with the note ---------- */

  function read() {
    const projects = store.projects();
    if (view.project === null) {
      const active = app.workspace.getActiveFile();
      const first = (active && store.getProject(active.path)) ?? projects[0];
      if (first) {
        view = { ...view, project: first.meta.id };
        host.stateChanged(view);
      }
    }
    const project = projects.find(({ meta }) => meta.id === view.project);
    const today = todayIso();
    const byUid = new Map<string, TaskNode>();
    if (!project) return { projects, project, today, byUid, graph: NONE };

    for (const node of project.tree.byLine.values()) byUid.set(ids.of(project, node), node);
    if (toExpand) expanded = new Set(findSaved(project, toExpand, ids));
    toExpand = null;
    return { projects, project, today, byUid, graph: build(project, byUid, expanded, today) };
  }

  /** The graph with uids for IDs, so that nodes keep theirs when lines are added above them. */
  function build(project: Project, byUid: Map<string, TaskNode>, open: Iterable<string>, today: string): TaskGraph {
    const { showDone, showCancelled } = view;
    const lines = new Set([...open].flatMap((id) => byUid.get(id)?.task.line ?? []));
    const { nodes, edges, counts } = buildGraph(project, { showDone, showCancelled, expanded: lines, today });
    const names = new Map([...byUid].map(([id, node]) => [String(node.task.line), id]));
    const name = (line: string) => names.get(line) ?? line;
    return {
      nodes: nodes.map((node) => ({ ...node, id: name(node.id), box: node.box === null ? null : name(node.box) })),
      edges: edges.map((edge) => {
        const [from, to] = [name(edge.from), name(edge.to)];
        return { ...edge, id: `${from}>${to}`, from, to };
      }),
      counts,
    };
  }

  /** `anchor` is the node that stays where it is. */
  function rebuild(anchor = selected): void {
    root?.win.cancelAnimationFrame(frame);
    frame = 0;
    data = read();
    if (selected !== null && data.project && !data.byUid.has(selected)) {
      const focused = panel && root.contains(root.doc.activeElement) && !region.contains(root.doc.activeElement);
      selected = null;
      panel = false;
      if (focused) region.focus();
    }
    draw(anchor);
  }
  function draw(anchor: string | null): void {
    if (!canvas) return;
    const { direction } = host.settings().graph;
    canvas.render(data.graph, direction, anchor);
    // Another direction is another picture, so it starts afresh like another project.
    const id = data.project ? `${direction} ${data.project.meta.id}` : null;
    if (id !== null && id !== drawn && data.graph.nodes.length) {
      drawn = id;
      canvas.showFirst();
    }
  }
  function schedule(): void {
    if (!frame) frame = root.win.requestAnimationFrame(() => rebuild());
  }

  export function refresh(): void {
    rebuild();
  }
  export function setState(next: GraphState): void {
    if (next.project !== view.project) leaveProject();
    view = next;
    toExpand = next.expanded;
    rebuild();
  }
  function leaveProject(): void {
    selected = null;
    panel = false;
    current = null;
    query = "";
    expanded = new Set();
    drawn = null;
  }
  function change(part: Partial<GraphState>): void {
    if (part.project !== undefined && part.project !== view.project) {
      leaveProject();
      part = { ...part, expanded: [] };
    }
    view = { ...view, ...part };
    rebuild();
    host.stateChanged(view);
  }

  onMount(() => {
    canvas = new GraphCanvas(surface, { select: onClick, toggle, complete });
    draw(null);
    canvas.setMarks(marks);
    const unsubscribe = store.subscribe(schedule);
    const restyle = app.workspace.on("css-change", () => {
      canvas?.restyle();
      rebuild();
    });
    // A timer until midnight would be off after the computer has slept.
    const clock = window.setInterval(() => {
      if (todayIso() !== data.today) schedule();
    }, 20_000);
    const { win } = root;
    return () => {
      unsubscribe();
      app.workspace.offref(restyle);
      window.clearInterval(clock);
      win.cancelAnimationFrame(frame);
      canvas?.destroy();
      canvas = undefined;
    };
  });

  /* ---------- expanding and selecting ---------- */

  function setExpanded(next: Set<string>, anchor: string | null): void {
    expanded = next;
    const saved = [...next].flatMap((id) => {
      const task = data.byUid.get(id)?.task;
      return task ? [{ line: task.line, title: task.parsed.title }] : [];
    });
    view = { ...view, expanded: saved };
    rebuild(anchor);
    host.stateChanged(view);
  }
  function toggle(id: string): void {
    const next = new Set(expanded);
    if (!next.delete(id)) next.add(id);
    setExpanded(next, id);
  }
  /** Ticks a task, or opens it again. */
  function complete(id: string): void {
    const path = data.project?.path;
    if (path === undefined) return;
    void ui.run(path, id, (node) => {
      const { status } = node.task.parsed;
      return actions.setStatus(path, node, status === "done" || status === "cancelled" ? "todo" : "done");
    });
  }
  const parentsOf = ({ parent }: TaskNode): TaskNode[] => (parent ? [parent, ...parentsOf(parent)] : []);
  const idOf = (node: TaskNode): string => (data.project ? ids.of(data.project, node) : "");
  /** Opens the parents a task is hidden in. */
  function uncover(id: string): void {
    const node = data.byUid.get(id);
    if (!node) return;
    const closed = parentsOf(node).map(idOf).filter((parent) => !expanded.has(parent));
    if (closed.length) setExpanded(new Set([...expanded, ...closed]), closed[closed.length - 1] ?? null);
  }

  function select(id: string): void {
    selected = id;
    canvas?.revealSoon(id);
  }
  function onClick(id: string | null): void {
    if (id === null) {
      selected = null;
      panel = false;
    } else {
      select(id);
      panel = true;
    }
  }
  function closePanel(): void {
    panel = false;
    region.focus();
  }

  function onKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { key } = event;
    if (isArrow(key)) {
      const { nodes, edges } = data.graph;
      const at = nodes.some(({ id }) => id === selected) ? selected : null;
      const next = at === null ? nodes[0]?.id : canvas && step(at, key, edges, canvas.places, host.settings().graph.direction);
      if (next) select(next);
    } else if (key === "Enter") void openPanel();
    else if (key === "Escape" && panel) closePanel();
    else if (key === " ") {
      if (graph.nodes.some(({ id, expandable }) => id === selected && expandable) && selected !== null) toggle(selected);
    } else if (key === "x" && selected !== null) complete(selected);
    else if (key === "+" || key === "=") canvas?.zoomBy(1);
    else if (key === "-") canvas?.zoomBy(-1);
    else if (key === "0") canvas?.fit();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  async function openPanel(): Promise<void> {
    if (!chosen) return;
    panel = true;
    await tick();
    details?.focus();
  }

  /* ---------- searching ---------- */

  const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const search = $derived.by(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length || !project) return null;
    const all = [...data.byUid].filter(([, node]) => {
      const title = fold(node.task.parsed.title);
      return words.every((word) => title.includes(word));
    });
    // With every parent open, only what the filters hide is missing.
    const within = new Set(build(project, data.byUid, data.byUid.keys(), data.today).nodes.map(({ id }) => id));
    const matches = all.flatMap(([id]) => (within.has(id) ? [id] : []));
    const shown = new Set(graph.nodes.map(({ id }) => id));
    const holding = new Set<string>();
    for (const id of matches) {
      const node = data.byUid.get(id);
      const holder = !shown.has(id) && node && parentsOf(node).map(idOf).find((parent) => shown.has(parent));
      if (holder) holding.add(holder);
    }
    return { matches, holding, visible: new Set(matches.filter((id) => shown.has(id))), hidden: all.length - matches.length };
  });
  const marks = $derived({
    selected,
    matches: search?.visible ?? null,
    holding: search?.holding ?? new Set<string>(),
    current,
  });
  $effect(() => canvas?.setMarks(marks));
  const found = $derived.by(() => {
    if (!search) return "";
    const { matches, hidden } = search;
    const at = current === null ? -1 : matches.indexOf(current);
    const count = at < 0 ? (matches.length ? `${matches.length} found` : hidden ? "" : "None found") : `${at + 1} of ${matches.length}`;
    return [count, hidden ? `${hidden} filtered out` : ""].filter(Boolean).join(", ");
  });

  function nextMatch(back: boolean): void {
    const matches = search?.matches ?? [];
    if (!matches.length) return;
    const at = current === null ? -1 : matches.indexOf(current);
    const next = matches[at < 0 ? (back ? matches.length - 1 : 0) : (at + (back ? -1 : 1) + matches.length) % matches.length];
    if (next === undefined) return;
    uncover(next);
    current = next;
    canvas?.centre(next);
  }

  /* ---------- the panel ---------- */

  let queue: Promise<unknown> = Promise.resolve();
  const ui: GraphUi = {
    actions,
    uid: idOf,
    stateOf(node) {
      const { status } = node.task.parsed;
      if (status === "done" || status === "cancelled") return status;
      return isBlocked(node) ? "later" : "next";
    },
    show(node) {
      const id = idOf(node);
      uncover(id);
      select(id);
    },
    showProject: (id) => change({ project: id }),
    run(path, id, work) {
      const result = queue.then(async () => {
        const now = store.getProject(path);
        if (!now) return false;
        // The IDs follow the store in one direction only, so the graph has to be as fresh.
        if (data.project?.path === path && data.project !== now) rebuild();
        const task = now.note.tasks.find(({ line }) => {
          const node = now.tree.byLine.get(line);
          return node && ids.of(now, node) === id;
        });
        const node = task && now.tree.byLine.get(task.line);
        return node ? work(node) : false;
      });
      queue = result.catch((error: unknown) => console.error("Project Planner: the task could not be edited", error));
      return result.catch(() => false);
    },
  };
  /** Read out when the selection moves. */
  const spoken = $derived.by(() => {
    if (!chosen || selected === null) return "";
    const shown = graph.nodes.find(({ id }) => id === selected);
    const { rollup, blockers, dependents } = chosen;
    return [
      plainTitle(chosen.task.parsed.title),
      shown?.inProgress ? "In progress" : STATES.find(([state]) => state === ui.stateOf(chosen))?.[1],
      shown?.overdue && "Overdue",
      shown?.expandable && plural(rollup.childTotal, "{done} of {n} subtask done", "{done} of {n} subtasks done", { done: rollup.childDone }),
      shown?.expandable && (shown.expanded ? t("Expanded") : t("Collapsed")),
      blockers.length > 0 && plural(blockers.length, "Waits on {n} task", "Waits on {n} tasks"),
      dependents.length > 0 && plural(dependents.length, "{n} task waits on it", "{n} tasks wait on it"),
    ]
      .filter(Boolean)
      .join(". ");
  });
</script>

<div class={["graph", { touch: Platform.isMobile }]} bind:this={root}>
  <Toolbar
    projects={data.projects}
    {view}
    {query}
    {found}
    {change}
    search={(text) => {
      query = text;
      current = null;
    }}
    next={nextMatch}
    leaveSearch={() => region.focus()}
    fit={() => canvas?.fit()}
    zoom={(steps) => canvas?.zoomBy(steps)}
    refresh={() => void actions.refresh()}
    undo={() => void actions.undo()}
  />
  <div class="body">
    <div class="main">
      <!-- The graph is a widget with its own keys, described for screen readers and announced below. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="region"
        role="application"
        aria-label={project ? `Graph of ${project.name}` : "Project graph"}
        aria-describedby={`${uid}-help`}
        tabindex="0"
        data-ignore-swipe="true"
        bind:this={region}
        onkeydown={onKey}
        onpointerdown={() => region.focus({ preventScroll: true })}
      >
        <div class="surface" bind:this={surface}></div>
      </div>
      <p class="hidden" id={`${uid}-help`}>
        Arrow keys move along the dependencies, Space shows or hides subtasks, X marks a task as done, Enter opens the details, Escape closes them.
        Plus, minus and 0 zoom.
      </p>
      <p class="hidden" role="status">{spoken}</p>
      {#if !graph.nodes.length}
        <div class="empty">
          {#if !data.projects.length}
            <p class="empty-title">No projects yet</p>
            <p>Run the command “New project” to create one, or add a line like <code>project:: my-project</code> to a note.</p>
          {:else if !project}
            <p class="empty-title">Project not found</p>
            <p>No note has the project ID “{view.project}”. Choose another project above.</p>
          {:else if !data.byUid.size}
            <p class="empty-title">No tasks yet</p>
            <p>Add a checkbox like <code>- [ ] First task</code> to the note of this project.</p>
          {:else}
            <p class="empty-title">Every task is hidden</p>
            <p>All tasks in this project are done or cancelled.</p>
            <button type="button" onclick={() => change({ showDone: true, showCancelled: true })}>Show all tasks</button>
          {/if}
        </div>
      {/if}
      {#if data.byUid.size}
        <ul class="legend" aria-label="Legend">
          {#each STATES as [state, name] (state)}
            <li><Mark {state} />{name}<span class="count">{graph.counts[state]}</span></li>
          {/each}
          <li><Mark state="next" inProgress />In progress</li>
          <li><span class="overdue"></span>Overdue</li>
        </ul>
      {/if}
    </div>
    {#if panel && chosen && project && selected !== null}
      {#key selected}
        <Details {ui} {project} node={chosen} id={selected} close={closePanel} bind:this={details} />
      {/key}
    {/if}
  </div>
</div>

<style>
  :global(.workspace-leaf-content .view-content.project-planner-graph) {
    padding: 0;
    overflow: hidden;
  }
  .graph {
    display: flex;
    flex-direction: column;
    height: 100%;
    font-size: var(--font-ui-small);
    container-type: inline-size;
  }
  .body {
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .main {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .region {
    position: relative;
    flex: 1;
    min-height: 0;
    outline: none;
    touch-action: none;
  }
  .region:focus-visible {
    box-shadow: inset 0 0 0 2px var(--background-modifier-border-focus);
  }
  .surface {
    position: absolute;
    inset: 2px;
  }
  .hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: var(--size-4-6);
    color: var(--text-muted);
    text-align: center;
  }
  .empty p {
    max-width: 40ch;
    margin: 0 0 var(--size-4-2);
  }
  .empty .empty-title {
    color: var(--text-normal);
    font-size: var(--font-ui-medium);
    font-weight: var(--font-semibold);
  }
  .legend {
    position: relative;
    flex: none;
    display: flex;
    flex-wrap: wrap;
    gap: var(--size-4-1) var(--size-4-4);
    margin: 0;
    padding: var(--size-4-2) var(--size-4-3);
    border-top: 1px solid var(--background-modifier-border);
    color: var(--text-muted);
    font-size: var(--font-ui-smaller);
    list-style: none;
  }
  .legend li {
    display: flex;
    align-items: center;
    gap: var(--size-4-1);
    margin: 0;
  }
  .count {
    color: var(--text-normal);
    font-variant-numeric: tabular-nums;
  }
  .overdue {
    width: 14px;
    height: 11px;
    border: 2px solid var(--color-red);
    border-radius: 3px;
  }
  @container (max-width: 600px) {
    .body {
      flex-direction: column;
    }
  }
</style>
