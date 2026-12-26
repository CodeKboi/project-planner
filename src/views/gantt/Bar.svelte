<!-- The bar of one task, with the parts it can be dragged by. The chart handles all events. -->
<script lang="ts">
  import type { Bar } from "../../lib/ganttTypes";
  import { barShapes, dueShape } from "./geometry";

  interface Props {
    rowKey: string;
    bar: Bar;
    /** Position of the bar and its due date from the left of the timeline. */
    x: number;
    width: number;
    dueX: number | null;
    y: number;
    height: number;
    summary: boolean;
    closed: boolean;
    overdue: boolean;
    color: string;
    name: string;
    /** Shows the handles. The one being dragged has to stay, because a finger's events go to where it went down. */
    handles: boolean;
    movable: boolean;
    resizable: boolean;
    touch: boolean;
    tabbable: boolean;
    dragged: boolean;
    target: boolean;
    /** Prefix of the masks that fade the side which is only a guess. */
    maskId: string;
  }
  const {
    rowKey, bar, x, width, dueX, y, height, summary, closed, overdue, color, name,
    handles, movable, resizable, touch, tabbable, dragged, target, maskId,
  }: Props = $props();

  const w = $derived(Math.max(width, 3));
  const reach = $derived(touch ? 24 : 7);
  /** How much of the edge handles lies on the bar: little on a short one, so that there is something left to move it by. */
  const inside = $derived(Math.max(0, Math.min(touch ? 10 : 7, w / 3 - 1)));
  const linkX = $derived(x + w + (touch ? reach + 16 : 13));
</script>

<g
  class={["bar", { summary, closed, late: bar.late, movable, dragged, target }]}
  style:--bar={color}
  transform={`translate(0 ${y})`}
  role="button"
  tabindex={tabbable ? 0 : -1}
  aria-label={name}
  data-tooltip-delay="0"
  data-key={rowKey}
  data-bar
>
  <!-- Keeps the handles in sight while the pointer goes to them. -->
  {#if handles}<rect class="reach" x={x - reach} width={w + reach + linkX - x - w + 12} {height} />{/if}
  <rect class="focus" x={x - 3} y={3} width={w + 6} height={height - 6} rx="6" />
  <g mask={bar.guessed ? `url(#${maskId}-${bar.guessed})` : undefined}>
    {#each barShapes(bar, summary, x, w, height) as { tone, d }, i (i)}<path class={tone} {d} />{/each}
  </g>
  {#if dueX !== null}<path class={["due", { overdue: overdue || bar.late }]} d={dueShape(dueX, height)} />{/if}
  <rect class="hit" x={x} width={w} {height} data-part={movable ? "move" : undefined} />
  {#if handles}
    {#if resizable}
      <rect class="edge" x={x - reach} width={reach + inside} {height} data-part="start" />
      <rect class="edge" x={x + w - inside} width={reach + inside} {height} data-part="end" />
      <rect class="grip" x={x - 3} y={height / 2 - 6} width="4" height="12" rx="2" />
      <rect class="grip" x={x + w - 1} y={height / 2 - 6} width="4" height="12" rx="2" />
    {/if}
    <circle class="link" cx={linkX} cy={height / 2} r={touch ? 7 : 4.5} />
    <circle class="hit link-hit" cx={linkX} cy={height / 2} r={touch ? 18 : 9} data-part="link" />
  {/if}
</g>

<style>
  .bar {
    outline: none;
  }
  .late {
    --bar: var(--color-red) !important;
  }
  .closed {
    opacity: 0.55;
  }
  .soft {
    fill: color-mix(in srgb, var(--bar) 32%, var(--background-primary));
    stroke: color-mix(in srgb, var(--bar) 65%, var(--background-primary));
  }
  .solid {
    fill: var(--bar);
  }
  .outline {
    fill: color-mix(in srgb, var(--bar) 8%, transparent);
    stroke: var(--bar);
    stroke-width: 1.2;
    stroke-dasharray: 4 3;
  }
  .due {
    fill: var(--text-muted);
    pointer-events: none;
  }
  .due.overdue {
    fill: var(--color-red);
  }
  .hit,
  .edge,
  .reach {
    fill: transparent;
  }
  .hit {
    cursor: pointer;
  }
  .movable .hit {
    cursor: grab;
  }
  .edge {
    cursor: ew-resize;
  }
  .hit.link-hit {
    cursor: crosshair;
  }
  .grip {
    fill: var(--text-normal);
    stroke: var(--background-primary);
    pointer-events: none;
  }
  .link {
    fill: var(--background-primary);
    stroke: var(--text-muted);
    stroke-width: 1.5;
    pointer-events: none;
  }
  .link:has(+ .link-hit:hover) {
    fill: var(--interactive-accent);
    stroke: var(--interactive-accent);
  }
  .focus {
    fill: none;
    stroke: none;
    pointer-events: none;
  }
  .bar:focus-visible .focus,
  .target .focus {
    stroke: var(--interactive-accent);
    stroke-width: 2;
  }
</style>
