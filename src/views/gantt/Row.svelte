<!-- A row of the task list: a group, or a task with its box. Clicks other than on the box are handled by the chart. -->
<script lang="ts">
  import type { GanttRow } from "../../lib/ganttTypes";
  import StatusBox from "../board/StatusBox.svelte";
  import { icon } from "../board/ui";
  import { titleOf } from "./labels";
  import type { Shortcut } from "./ui";
  import { barColor } from "./ui";

  interface Props {
    row: GanttRow;
    index: number;
    height: number;
    active: boolean;
    hovered: boolean;
    /** The one that Tab goes to. */
    tabbable: boolean;
    /** Being dragged to another place. */
    moving: boolean;
    /** Shows the handle to drag the row by with a finger. */
    grip: boolean;
    /** Rows of several projects are mixed, so each says which it is from. */
    mixed: boolean;
    tick: () => void;
    /** Shortcuts at the end of the row, which the menu has as well. */
    shortcuts: Shortcut[];
  }
  const { row, index, height, active, hovered, tabbable, moving, grip, mixed, tick, shortcuts }: Props = $props();
  const uid = $props.id();
  const task = $derived(row.kind === "task" ? row : null);
  const status = $derived(task?.node.task.parsed.status);
  const expandable = $derived(row.kind === "group" || row.expandable);
  const warning = $derived(task?.warnings.map(({ message }) => message).join("\n") ?? "");
  const serious = $derived(task?.warnings.some(({ kind }) => kind !== "stalled") ?? false);
</script>

<div
  class={["row", row.kind, status, { active, hovered, moving, section: row.kind === "group" && row.level > 0 }]}
  role="row"
  aria-level={(row.kind === "group" ? row.level : row.level + 2) + 1}
  aria-rowindex={index + 1}
  aria-expanded={expandable ? !row.collapsed : undefined}
  aria-selected={active}
  tabindex={tabbable ? 0 : -1}
  data-key={row.key}
  style:top={`${index * height}px`}
  style:height={`${height}px`}
  style:--level={row.kind === "group" ? row.level : row.level + 1}
>
  <span class="cell" role="gridcell">
    {#if expandable}
      <span class={["chevron", { open: !row.collapsed }]} data-part="toggle" aria-hidden="true" {@attach icon("chevron-right")}></span>
    {:else}
      <span class="chevron"></span>
    {/if}
    {#if task}
      <!-- Tab stops only at the box of the row it is in. -->
      <span class="box" {@attach (el) => void (el.querySelector("input") ?? el).setAttribute("tabindex", tabbable ? "0" : "-1")}>
        <StatusBox node={task.node} labelledby={`${uid}-title`} onclick={tick} />
      </span>
      <span class="title" id={`${uid}-title`}>{titleOf(task)}</span>
      {#if mixed}
        <span class="dot" style:background-color={barColor(task.project.meta.color)} aria-label={task.project.name} role="img"></span>
      {/if}
      {#if warning}
        <span class={["warning", { serious }]} role="img" aria-label={warning} {@attach icon("triangle-alert")}></span>
      {/if}
      {#if grip}<span class="grip" data-part="row" aria-hidden="true" {@attach icon("grip-vertical")}></span>{/if}
    {:else if row.kind === "group"}
      {#if row.project && row.level === 0}
        <span class="dot" style:background-color={barColor(row.project.meta.color)}></span>
      {/if}
      <span class="title">{row.label}</span>
      <span class="count">{row.count}</span>
    {/if}
    {#if shortcuts.length && (active || hovered)}
      <span class="shortcuts">
        {#each shortcuts as { name, label, run } (name)}
          <button type="button" class="clickable-icon" tabindex="-1" aria-label={label} onclick={run} {@attach icon(name)}></button>
        {/each}
      </span>
    {/if}
  </span>
</div>

<style>
  .row {
    position: absolute;
    left: 0;
    right: 0;
    box-sizing: border-box;
    padding-inline: var(--size-4-1) var(--size-4-2);
    border-bottom: 1px solid var(--line);
    outline: none;
  }
  .cell {
    display: flex;
    align-items: center;
    gap: var(--size-4-1);
    height: 100%;
    min-width: 0;
    padding-inline-start: calc(var(--level) * var(--indent));
  }
  .row.group {
    background: var(--group);
    font-weight: var(--font-semibold);
  }
  .row.section {
    background: none;
    color: var(--text-muted);
    font-weight: var(--font-medium);
  }
  .row.hovered {
    background: var(--hover);
  }
  .row.active {
    background: var(--active);
  }
  .row:focus-visible {
    box-shadow: inset 0 0 0 2px var(--background-modifier-border-focus);
  }
  .row.moving {
    opacity: 0.5;
  }
  .chevron {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 100%;
    color: var(--text-faint);
    --icon-size: 14px;
  }
  .chevron:hover {
    color: var(--text-normal);
  }
  .chevron.open :global(svg) {
    transform: rotate(90deg);
  }
  .box {
    flex: none;
    display: flex;
  }
  .title {
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .task .title {
    flex: 1;
  }
  .done .title,
  .cancelled .title {
    color: var(--text-faint);
  }
  .cancelled .title {
    text-decoration: line-through;
  }
  .count {
    color: var(--text-faint);
    font-weight: var(--font-normal);
    font-variant-numeric: tabular-nums;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .warning,
  .task .dot {
    --no-tooltip: false;
  }
  .warning {
    flex: none;
    display: flex;
    color: var(--color-orange);
    --icon-size: 14px;
  }
  .warning.serious {
    color: var(--color-red);
  }
  .shortcuts {
    --no-tooltip: false;
    flex: none;
    display: flex;
    margin-inline-start: auto;
  }
  .shortcuts button {
    height: auto;
    padding: 3px;
    --icon-size: 14px;
  }
  .grip {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 100%;
    color: var(--text-muted);
    touch-action: none;
  }
  :global(.gantt.touch) .shortcuts button {
    min-width: 36px;
    min-height: 36px;
  }
  :global(.gantt.touch) .chevron {
    width: 30px;
  }
</style>
