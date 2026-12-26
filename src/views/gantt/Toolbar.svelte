<script lang="ts">
  import type { GanttGroupBy, GanttZoom } from "../../lib/ganttTypes";
  import { plural, t } from "../../lib/i18n";
  import type { Project } from "../../lib/types";
  import Popover from "../board/Popover.svelte";
  import { icon } from "../board/ui";
  import { type GanttState, GROUPINGS, ZOOMS } from "./state";
  import { barColor } from "./ui";

  interface Props {
    projects: Project[];
    view: GanttState;
    /** The zoom level in use. Null after *Fit*. */
    zoom: GanttZoom | null;
    /** Tasks with suggested dates. */
    suggestions: number;
    change: (change: Partial<GanttState>) => void;
    setZoom: (zoom: GanttZoom) => void;
    fit: () => void;
    today: () => void;
    acceptAll: () => void;
    exportMenu: (event: MouseEvent) => void;
    refresh: () => void;
    undo: () => void;
  }
  const { projects, view, zoom, suggestions, change, setZoom, fit, today, acceptAll, exportMenu, refresh, undo }: Props = $props();
  const uid = $props.id();

  /** Projects that are gone but still chosen are listed too, so that they can be switched off. */
  const listed = $derived([
    ...projects.map(({ meta, name }) => ({ id: meta.id, name, color: meta.color })),
    ...view.projects
      .filter((id) => !projects.some(({ meta }) => meta.id === id))
      .map((id) => ({ id, name: t("{id} (not found)", { id }), color: undefined })),
  ]);
  const projectLabel = $derived(
    view.projects.length > 1
      ? plural(view.projects.length, "{n} project", "{n} projects")
      : (listed.find(({ id }) => id === view.projects[0])?.name ?? t("All projects")),
  );
  function toggleProject(id: string): void {
    const { projects: chosen } = view;
    change({ projects: chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id] });
  }
</script>

{#snippet button(name: string, label: string, onclick: () => void)}
  <button type="button" class="clickable-icon" aria-label={label} {onclick} {@attach icon(name)}></button>
{/snippet}

<div class="toolbar">
  <Popover label={projectLabel} iconName="folder" active={view.projects.length > 0}>
    <ul>
      <li>
        <label class="check">
          <!-- Can only be ticked: unticking it would leave nothing. -->
          <input
            type="checkbox"
            checked={!view.projects.length}
            onclick={(event) => {
              if (!view.projects.length) event.preventDefault();
            }}
            onchange={() => change({ projects: [] })}
          />
          {t("All projects")}
        </label>
      </li>
      {#each listed as { id, name, color } (id)}
        <li>
          <label class="check">
            <input type="checkbox" checked={view.projects.includes(id)} onchange={() => toggleProject(id)} />
            <span class="dot" style:background-color={barColor(color)}></span>
            <span class="name">{name}</span>
          </label>
        </li>
      {/each}
    </ul>
  </Popover>

  <span class="group">
    <label class="caption" for={`${uid}-group`}>{t("Group by")}</label>
    <select
      id={`${uid}-group`}
      class="dropdown"
      value={view.groupBy}
      onchange={(event) => change({ groupBy: event.currentTarget.value as GanttGroupBy })}
    >
      {#each GROUPINGS as [value, name] (value)}<option {value}>{name}</option>{/each}
    </select>
  </span>

  <Popover label={t("Show")} iconName="eye">
    <ul>
      <li>
        <label class="check">
          <input type="checkbox" checked={view.showDone} onchange={(event) => change({ showDone: event.currentTarget.checked })} />
          {t("Done tasks")}
        </label>
      </li>
      <li>
        <label class="check">
          <input
            type="checkbox"
            checked={view.showCancelled}
            onchange={(event) => change({ showCancelled: event.currentTarget.checked })}
          />
          {t("Cancelled tasks")}
        </label>
      </li>
    </ul>
  </Popover>

  <span class="group">
    <span class="zooms" role="group" aria-label={t("Zoom")}>
      {#each ZOOMS as [value, name] (value)}
        <button type="button" class={["plain", { on: zoom === value }]} aria-pressed={zoom === value} onclick={() => setZoom(value)}>
          {name}
        </button>
      {/each}
    </span>
    <button type="button" class={["plain", { on: zoom === null }]} aria-pressed={zoom === null} onclick={fit}>{t("Fit")}</button>
    <button type="button" class="plain" onclick={today}>{t("Today")}</button>
  </span>

  {#if suggestions}
    <button type="button" class="plain accent" onclick={acceptAll}>
      <span class="icon" {@attach icon("check-check")}></span>{t("Accept all ({count})", { count: suggestions })}
    </button>
  {/if}

  <span class="buttons">
    <button type="button" class="clickable-icon" aria-label={t("Export")} aria-haspopup="menu" onclick={exportMenu} {@attach icon("download")}></button>
    {@render button("refresh-cw", t("Refresh"), refresh)}
    {@render button("undo-2", t("Undo last planner edit"), undo)}
  </span>
</div>

<style>
  .toolbar {
    position: relative;
    z-index: 5;
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--size-4-1) var(--size-4-3);
    padding: var(--size-4-2) var(--size-4-3);
    border-bottom: 1px solid var(--background-modifier-border);
  }
  .group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--size-4-1);
  }
  .caption {
    margin-inline-end: var(--size-4-1);
    color: var(--text-muted);
  }
  select {
    font-size: inherit;
  }
  .zooms {
    display: flex;
    flex-wrap: wrap;
    padding: 2px;
    border-radius: var(--button-radius);
    background: var(--background-secondary);
  }
  .plain {
    gap: var(--size-4-1);
    padding: 0 var(--size-4-2);
    background: none;
    box-shadow: none;
    color: var(--text-muted);
    font-size: inherit;
  }
  .zooms .plain {
    height: calc(var(--input-height) - 4px);
  }
  .plain:hover {
    background: var(--background-modifier-hover);
    color: var(--text-normal);
  }
  .plain.on {
    background: var(--background-modifier-active-hover);
    color: var(--text-normal);
  }
  .plain.accent {
    color: var(--text-accent);
  }
  .icon {
    display: flex;
    --icon-size: 15px;
  }
  .buttons {
    display: flex;
    align-items: center;
    margin-inline-start: auto;
  }
  .check {
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
    min-width: 0;
    padding: var(--size-4-1) 0;
    white-space: nowrap;
  }
  .check input {
    flex: none;
    margin: 0;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    margin: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  /* In a narrow pane only screen readers get the label: the value says enough. */
  @container (max-width: 500px) {
    .caption {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .toolbar {
      gap: var(--size-4-1) var(--size-4-2);
      padding: var(--size-4-1) var(--size-4-2);
    }
  }
  :global(.gantt.touch) .toolbar :global(:is(button, select, .check)) {
    min-width: 40px;
    min-height: 40px;
  }
</style>
