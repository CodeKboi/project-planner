<script lang="ts">
  import { Platform } from "obsidian";
  import { onMount, tick, untrack } from "svelte";
  import type { TaskGraph } from "../../lib/graphTypes";
  import { plural, t } from "../../lib/i18n";
  import { isBlocked } from "../../lib/tree";
  import type { TaskNode } from "../../lib/types";
  import { todayIso } from "../../planner";
  import { TaskIds } from "../board/identity";
  import { buildByUid, tasksByUid } from "./build";
  import { GraphCanvas } from "./canvas";
  import Details from "./Details.svelte";
  import { plainTitle } from "./label";
  import Legend from "./Legend.svelte";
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
  let restyled = false;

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
    if (!project) return { projects, project, today, byUid: new Map<string, TaskNode>(), graph: NONE };

    const byUid = tasksByUid(project, ids);
    if (toExpand) expanded = new Set(findSaved(project, toExpand, ids));
    toExpand = null;
    return { projects, project, today, byUid, graph: buildByUid(project, byUid, expanded, { ...view, today }) };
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
    saveExpanded();
  }
  function draw(anchor: string | null): void {
    if (!canvas) return;
    if (restyled) canvas.restyle();
    restyled = false;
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
      restyled = true;
      schedule();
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
    rebuild(anchor);
  }
  /** They are found again by line and text, which change with the note. */
  function saveExpanded(): void {
    if (!data.project) return;
    const saved = [...expanded].flatMap((id) => {
      const task = data.byUid.get(id)?.task;
      return task ? [{ line: task.line, title: task.parsed.title }] : [];
    });
    if (JSON.stringify(saved) === JSON.stringify(view.expanded)) return;
    view = { ...view, expanded: saved };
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
    } else if (key.toLowerCase() === "x" && selected !== null) complete(selected);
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
    const within = new Set(buildByUid(project, data.byUid, data.byUid.keys(), { ...view, today: data.today }).nodes.map(({ id }) => id));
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
    const count = at < 0 ? (matches.length ? plural(matches.length, "{n} found", "{n} found") : hidden ? "" : t("None found")) : t("{position} of {total}", { position: at + 1, total: matches.length });
    return [count, hidden ? plural(hidden, "{n} filtered out", "{n} filtered out") : ""].filter(Boolean).join(", ");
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
      queue = result.catch((error: unknown) => console.error("Markdown Project Planner: the task could not be edited", error));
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
      shown?.inProgress ? t("In progress") : STATES.find(([state]) => state === ui.stateOf(chosen))?.[1],
      shown?.overdue && t("Overdue"),
      shown?.expandable && plural(rollup.childTotal, "{done} of {n} subtask done", "{done} of {n} subtasks done", { done: rollup.childDone }),
      shown?.expandable && (shown.expanded ? t("Expanded") : t("Collapsed")),
      blockers.length > 0 && plural(blockers.length, "Waits on {n} task", "Waits on {n} tasks"),
      dependents.length > 0 && plural(dependents.length, "{n} task waits on it", "{n} tasks wait on it"),
    ]
      .filter(Boolean)
      .join(". ");
  });
</script>

{#snippet withCode(text: string, code: string)}
  {const [before, after] = $derived(text.split("{example}"))}
  {before}<code>{code}</code>{after}
{/snippet}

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
        aria-label={project ? t("Graph of {project}", { project: project.name }) : t("Project graph")}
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
        {t("Arrow keys move along the dependencies, Space shows or hides subtasks, X marks a task as done, Enter opens the details, Escape closes them. Plus, minus and 0 zoom.")}
      </p>
      <p class="hidden" role="status">{spoken}</p>
      {#if !graph.nodes.length}
        <div class="empty">
          {#if !data.projects.length}
            <p class="empty-title">{t("No projects yet")}</p>
            <p>{@render withCode(t("Run the command “{command}” to create one, or add a property like {example} to a note.", { command: t("New project") }), "project: my-project")}</p>
          {:else if !project}
            <p class="empty-title">{t("Project not found")}</p>
            {const shared = $derived(data.byUid && store.conflicts().get(view.project ?? ""))}
            <p>
              {shared
                ? t("The project ID “{id}” is used by {notes}. The graph shows when only one of them has it.", { id: view.project ?? "", notes: shared.join(", ") })
                : t("No note has the project ID “{id}”. Choose another project above.", { id: view.project ?? "" })}
            </p>
          {:else if !data.byUid.size}
            <p class="empty-title">{t("No tasks yet")}</p>
            <p>{@render withCode(t("Add a checkbox like {example} to the note of this project."), "- [ ] First task")}</p>
          {:else}
            <p class="empty-title">{t("Every task is hidden")}</p>
            <p>{t("All tasks in this project are done or cancelled.")}</p>
            <button type="button" onclick={() => change({ showDone: true, showCancelled: true })}>{t("Show all tasks")}</button>
          {/if}
        </div>
      {/if}
      {#if data.byUid.size}
        <Legend counts={graph.counts} />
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
  :global(.workspace-leaf-content .view-content.markdown-project-planner-graph) {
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
  /* Its label is for screen readers; Obsidian would show it as a tooltip. */
  .region {
    --no-tooltip: true;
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
  @container (max-width: 600px) {
    .body {
      flex-direction: column;
    }
  }
</style>
