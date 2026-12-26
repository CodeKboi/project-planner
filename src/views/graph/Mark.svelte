<!-- The sign for a task's state, as it is drawn in the nodes. -->
<script lang="ts">
  import type { NodeState } from "../../lib/graphTypes";
  import { MARKS, STATE_COLORS } from "./theme";

  const { state, inProgress = false }: { state: NodeState; inProgress?: boolean } = $props();
</script>

<svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" style:color={STATE_COLORS[state]}>
  <circle cx="7" cy="7" r="6" class={{ filled: state === "done" }} />
  {#if state !== "next"}<path d={MARKS[state]} class={state} />{:else if inProgress}<path d={MARKS.half} class="half" />{/if}
</svg>

<style>
  svg {
    flex: none;
  }
  circle,
  path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .filled {
    fill: currentColor;
  }
  .done {
    stroke: var(--background-primary);
  }
  .half {
    fill: currentColor;
    stroke: none;
  }
</style>
