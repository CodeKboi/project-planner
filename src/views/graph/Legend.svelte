<script lang="ts">
  import type { TaskGraph } from "../../lib/graphTypes";
  import { t } from "../../lib/i18n";
  import Mark from "./Mark.svelte";
  import { STATES } from "./theme";

  const { counts }: { counts: TaskGraph["counts"] } = $props();
</script>

<ul class="legend" aria-label={t("Legend")}>
  {#each STATES as [state, name] (state)}
    <li><Mark {state} />{name}<span class="count">{counts[state]}</span></li>
  {/each}
  <li><Mark state="next" inProgress />{t("In progress")}</li>
  <li><span class="overdue"></span>{t("Overdue")}</li>
</ul>

<style>
  /* Its label is for screen readers; Obsidian would show it as a tooltip. */
  .legend {
    --no-tooltip: true;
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
  /* Room for Obsidian's floating bar, unless the details are below this. */
  :global(.is-phone .markdown-project-planner-graph:not(:has(.details))) .legend {
    padding-bottom: calc(var(--size-4-2) + var(--navbar-height, 0px) + var(--navbar-bottom-offset, 0px));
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
</style>
