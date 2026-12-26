<!-- A project's graph in a note. It only shows: nothing in here may write. -->
<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { TaskGraph } from "../../lib/graphTypes";
  import { t } from "../../lib/i18n";
  import type { Project, TaskNode } from "../../lib/types";
  import { todayIso } from "../../planner";
  import { TaskIds } from "../board/identity";
  import { icon } from "../board/ui";
  import { buildByUid, tasksByUid } from "./build";
  import { GraphCanvas } from "./canvas";
  import type { EmbedHost } from "./embed";
  import Legend from "./Legend.svelte";

  const props: { id: string; host: EmbedHost } = $props();
  const { id, host } = untrack(() => props);
  const { app, store } = host;
  const MAX_HEIGHT = 480;
  const NONE: TaskGraph = { nodes: [], edges: [], counts: { done: 0, next: 0, later: 0, cancelled: 0 } };

  const ids = new TaskIds();
  const expanded = new Set<string>();
  let indexed = $state(false);
  let data = $state.raw(read());

  let root: HTMLElement;
  let region: HTMLElement;
  let surface: HTMLElement;
  let canvas: GraphCanvas | undefined;
  /** What the first view depends on: another one starts afresh. */
  let drawn = "";
  let restyle = false;
  /** For a PDF, which has no use for a canvas that shows a part. */
  let picture = $state("");
  let frame = 0;

  const { project, graph } = $derived(data);
  const message = $derived.by(() => {
    if (!id) return t("Write the ID of a project in this code block to show its graph.");
    if (data.shared) return t("The project ID “{id}” is used by {notes}. The graph shows when only one of them has it.", { id, notes: data.shared.join(", ") });
    if (!project) return indexed ? t("No note has the project ID “{id}”.", { id }) : t("Loading graph…");
    if (!project.note.tasks.length) return t("{project} has no tasks yet.", { project: project.name });
    if (!graph.nodes.length) return t("All tasks in {project} are done or cancelled.", { project: project.name });
    return null;
  });

  function read(): { project?: Project; shared?: string[]; today: string; graph: TaskGraph } {
    const today = todayIso();
    const project = store.projects().find(({ meta }) => meta.id === id);
    if (!project) return { shared: store.conflicts().get(id), today, graph: NONE };
    const byUid: Map<string, TaskNode> = tasksByUid(project, ids);
    return { project, today, graph: buildByUid(project, byUid, expanded, { showDone: host.settings().graph.showDone, showCancelled: false, today }) };
  }

  /** `anchor` is the node that stays where it is, if not everything fits. */
  function rebuild(anchor: string | null = null): void {
    root.win.cancelAnimationFrame(frame);
    frame = 0;
    data = read();
    if (id && !data.project && !indexed) void host.indexed.then(() => (indexed = true));
    draw(anchor);
  }
  function draw(anchor: string | null): void {
    const width = region.clientWidth;
    // Without a width it is in a hidden tab or a folded section, where colours can't be read either.
    if (!width) return;
    canvas ??= new GraphCanvas(surface, { select, toggle }, true);
    if (restyle) canvas.restyle();
    restyle = false;
    const { direction } = host.settings().graph;
    const moved = canvas.render(data.graph, direction, anchor);
    region.setCssProps({ height: `${Math.min(MAX_HEIGHT, canvas.idealHeight)}px` });
    const now = data.graph.nodes.length ? `${width} ${direction}` : "";
    if (now !== drawn) canvas.showFirst();
    else if (moved && canvas.fits) canvas.showFirst(true);
    else if (anchor !== null) canvas.reveal(anchor);
    drawn = now;
    if (now && root.closest(".print")) picture = canvas.picture();
  }
  function schedule(): void {
    if (!frame) frame = root.win.requestAnimationFrame(() => rebuild());
  }

  function toggle(node: string): void {
    if (!expanded.delete(node)) expanded.add(node);
    rebuild(node);
  }
  /** Lights up the arrows of a task. */
  function select(selected: string | null): void {
    canvas?.setMarks({ selected, matches: null, holding: new Set(), current: null });
  }

  onMount(() => {
    rebuild();
    const unsubscribe = store.subscribe(() => {
      if (!project || store.getProject(project.path) !== project) schedule();
    });
    const themed = app.workspace.on("css-change", () => {
      restyle = true;
      schedule();
    });
    let width = 0;
    const resizing = new ResizeObserver(() => {
      if (region.clientWidth === width) return;
      width = region.clientWidth;
      schedule();
    });
    resizing.observe(region);
    const clock = window.setInterval(() => {
      if (todayIso() !== data.today) schedule();
    }, 20_000);
    const { win } = root;
    return () => {
      unsubscribe();
      app.workspace.offref(themed);
      resizing.disconnect();
      window.clearInterval(clock);
      win.cancelAnimationFrame(frame);
      canvas?.destroy();
    };
  });
</script>

{#snippet button(name: string, label: string, onclick: () => void)}
  <button type="button" class="clickable-icon" aria-label={label} {onclick} {@attach icon(name)}></button>
{/snippet}

<div class="embed" bind:this={root}>
  {#if project && message === null}
    <div class="bar">
      <span class="name">{project.name}</span>
      {#if !picture}
        {@render button("zoom-out", t("Zoom out"), () => canvas?.zoomBy(-1))}
        {@render button("zoom-in", t("Zoom in"), () => canvas?.zoomBy(1))}
        {@render button("maximize", t("Fit to view"), () => canvas?.fit())}
        {@render button("workflow", t("Open graph"), () => host.open(id))}
      {/if}
    </div>
  {/if}
  <div class={["region", { hidden: picture }]} role="img" aria-label={project && t("Graph of {project}", { project: project.name })} data-ignore-swipe="true" bind:this={region}>
    <div class="surface" bind:this={surface}></div>
  </div>
  {#if picture}<img src={picture} alt={project && t("Graph of {project}", { project: project.name })} />{/if}
  {#if message === null}
    <Legend counts={graph.counts} />
  {:else}
    <p class="message">{message}</p>
  {/if}
</div>

<style>
  .embed {
    border: 1px solid var(--background-modifier-border);
    border-radius: var(--radius-m);
    background: var(--background-primary);
    font-family: var(--font-interface);
    font-size: var(--font-ui-small);
    line-height: var(--line-height-tight);
    overflow: hidden;
  }
  /* Not in the editor, which can't measure margins. */
  :global(.markdown-preview-view) .embed {
    margin-block: var(--p-spacing);
  }
  .bar {
    display: flex;
    align-items: center;
    padding: var(--size-4-1) var(--size-4-1) var(--size-4-1) var(--size-4-3);
    border-bottom: 1px solid var(--background-modifier-border);
  }
  /* Room for Obsidian's own button to edit the block. */
  :global(.markdown-source-view) .bar {
    padding-inline-end: 40px;
  }
  .name {
    flex: 1;
    min-width: 0;
    font-weight: var(--font-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Its label is for screen readers; Obsidian would show it as a tooltip. */
  .region {
    --no-tooltip: true;
    position: relative;
    height: 0;
    touch-action: pan-x pan-y;
  }
  .region.hidden {
    display: none;
  }
  img {
    display: block;
    box-sizing: border-box;
    max-width: 100%;
    margin: 0 auto;
    padding: var(--size-4-2);
  }
  .surface {
    position: absolute;
    inset: 0;
  }
  .message {
    margin: 0;
    padding: var(--size-4-3);
    color: var(--text-muted);
    overflow-wrap: anywhere;
  }
</style>
