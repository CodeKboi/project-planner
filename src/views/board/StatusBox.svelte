<script lang="ts">
  import type { TaskNode } from "../../lib/types";

  const { node, labelledby, onclick }: { node: TaskNode; labelledby: string; onclick: () => void } = $props();
  const parsed = $derived(node.task.parsed);
  const status = $derived(parsed.status);
</script>

<input
  type="checkbox"
  class={["task-list-item-checkbox", "box", status]}
  data-task={parsed.statusChar}
  aria-labelledby={labelledby}
  aria-checked={status === "in-progress" ? "mixed" : status === "done"}
  checked={status === "done"}
  onclick={(event) => {
    // The box follows the note, not the click: the edit may be refused or cancelled.
    event.preventDefault();
    event.stopPropagation();
    onclick();
  }}
/>

<style>
  .box {
    flex: none;
    margin: 0;
  }
  /* A finger needs more room than the box. */
  :global(.is-mobile) .box {
    position: relative;
    overflow: visible;
  }
  :global(.is-mobile) .box::before {
    content: "";
    position: absolute;
    inset: -10px -8px;
  }
  .box.in-progress {
    border-color: var(--interactive-accent);
    background: linear-gradient(to right, var(--interactive-accent) 50%, transparent 50%);
  }
  .box.cancelled {
    border-color: var(--text-faint);
    background: linear-gradient(var(--text-faint), var(--text-faint)) center / 60% 2px no-repeat;
  }
</style>
