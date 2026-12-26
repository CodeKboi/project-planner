<script lang="ts">
  import { t } from "../../lib/i18n";
  import type { Project } from "../../lib/types";
  import { icon } from "../board/ui";
  import type { GraphState } from "./state";

  interface Props {
    projects: Project[];
    view: GraphState;
    query: string;
    /** Such as "2 of 5". Empty when nothing is searched for. */
    found: string;
    change: (change: Partial<GraphState>) => void;
    search: (query: string) => void;
    /** To the next match, or the one before. */
    next: (back: boolean) => void;
    leaveSearch: () => void;
    fit: () => void;
    zoom: (steps: number) => void;
    refresh: () => void;
    undo: () => void;
  }
  const { projects, view, query, found, change, search, next, leaveSearch, fit, zoom, refresh, undo }: Props = $props();
  const missing = $derived(view.project !== null && !projects.some(({ meta }) => meta.id === view.project));

  function onKey(event: KeyboardEvent): void {
    if (event.key === "Enter" && !event.isComposing) next(event.shiftKey);
    else if (event.key === "Escape") {
      if (query) search("");
      else leaveSearch();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

{#snippet button(name: string, label: string, onclick: () => void)}
  <button type="button" class="clickable-icon" aria-label={label} {onclick} {@attach icon(name)}></button>
{/snippet}

<div class="toolbar">
  <select
    class="dropdown"
    aria-label={t("Project")}
    value={view.project ?? ""}
    onchange={(event) => change({ project: event.currentTarget.value })}
  >
    {#if missing}<option value={view.project}>{t("{id} (not found)", { id: view.project ?? "" })}</option>{/if}
    {#each projects as { meta, name } (meta.id)}<option value={meta.id}>{name}</option>{/each}
  </select>
  <label>
    <input type="checkbox" checked={view.showDone} onchange={(event) => change({ showDone: event.currentTarget.checked })} />
    {t("Show done")}
  </label>
  <label>
    <input
      type="checkbox"
      checked={view.showCancelled}
      onchange={(event) => change({ showCancelled: event.currentTarget.checked })}
    />
    {t("Show cancelled")}
  </label>
  <span class="search">
    <input
      type="search"
      placeholder={t("Search tasks")}
      aria-label={t("Search tasks. Enter goes to the next match.")}
      enterkeyhint="search"
      value={query}
      oninput={(event) => search(event.currentTarget.value)}
      onkeydown={onKey}
    />
    <span class="found" role="status">{found}</span>
  </span>
  <span class="buttons">
    {@render button("zoom-out", t("Zoom out"), () => zoom(-1))}
    {@render button("zoom-in", t("Zoom in"), () => zoom(1))}
    {@render button("maximize", t("Fit to view"), fit)}
    <span class="line"></span>
    {@render button("refresh-cw", t("Refresh"), refresh)}
    {@render button("undo-2", t("Undo last planner edit"), undo)}
  </span>
</div>

<style>
  .toolbar {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--size-4-1) var(--size-4-3);
    padding: var(--size-4-2) var(--size-4-3);
    border-bottom: 1px solid var(--background-modifier-border);
  }
  select {
    flex: 0 1 auto;
    min-width: 90px;
    max-width: 16em;
    font-size: inherit;
    text-overflow: ellipsis;
  }
  label {
    display: flex;
    align-items: center;
    gap: var(--size-4-1);
    color: var(--text-muted);
    white-space: nowrap;
  }
  label input {
    margin: 0;
  }
  .search {
    flex: 0 1 240px;
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
    min-width: 0;
  }
  input[type="search"] {
    flex: 1 1 110px;
    min-width: 90px;
    height: var(--input-height);
    font-size: inherit;
  }
  .found {
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .found:empty {
    display: none;
  }
  .buttons {
    display: flex;
    align-items: center;
    margin-inline-start: auto;
  }
  .line {
    width: 1px;
    height: 16px;
    margin: 0 var(--size-4-1);
    background: var(--background-modifier-border);
  }
  @container (max-width: 600px) {
    select {
      flex: 1 1 40%;
      max-width: none;
    }
    .search {
      flex: 1 1 40%;
    }
  }
  :global(.graph.touch) :is(select, input[type="search"], .clickable-icon, label) {
    min-height: 40px;
  }
  :global(.graph.touch) .clickable-icon {
    min-width: 40px;
  }
</style>
