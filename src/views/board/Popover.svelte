<!-- A toolbar button that opens a panel. The panel is placed within the nearest positioned ancestor, the toolbar. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { icon } from "./ui";

  interface Props {
    label: string;
    iconName: string;
    /** Shown next to the label when it isn't zero. */
    count?: number;
    active?: boolean;
    children: Snippet;
  }
  const { label, iconName, count = 0, active = false, children }: Props = $props();
  const id = $props.id();

  let open = $state(false);
  let left = $state(0);
  let button: HTMLButtonElement;
  let panel = $state<HTMLElement>();

  $effect(() => {
    if (!open || !panel) return;
    const el = panel;
    const room = (el.offsetParent?.clientWidth ?? 0) - el.offsetWidth - 8;
    left = Math.max(8, Math.min(button.offsetLeft, room));
    el.focus();

    const { doc } = el;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (target.isConnected && !el.contains(target) && !button.contains(target)) open = false;
    };
    // Captured, because a press on a card doesn't get this far otherwise.
    doc.addEventListener("mousedown", outside, true);
    doc.addEventListener("touchstart", outside, true);
    doc.addEventListener("focusin", outside);
    return () => {
      doc.removeEventListener("mousedown", outside, true);
      doc.removeEventListener("touchstart", outside, true);
      doc.removeEventListener("focusin", outside);
    };
  });

  function onKey(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    open = false;
    button.focus();
  }
</script>

<button
  type="button"
  class={["trigger", { active: active || count > 0 }]}
  aria-expanded={open}
  bind:this={button}
  onclick={() => (open = !open)}
>
  <span class="icon" {@attach icon(iconName)}></span>
  <span class="label" id={`${id}-name`}>{label}</span>
  {#if count}<span class="count">{count}</span>{/if}
</button>
{#if open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="panel"
    role="group"
    aria-labelledby={`${id}-name`}
    tabindex="-1"
    style:left={`${left}px`}
    bind:this={panel}
    onkeydown={onKey}
  >
    {@render children()}
  </div>
{/if}

<style>
  .trigger {
    gap: var(--size-4-1);
    max-width: 14em;
    background: none;
    box-shadow: none;
    color: var(--text-muted);
    font-size: inherit;
  }
  .trigger:hover,
  .trigger[aria-expanded="true"] {
    background: var(--background-modifier-hover);
    color: var(--text-normal);
  }
  .trigger.active {
    color: var(--text-accent);
  }
  .icon {
    display: flex;
    --icon-size: 15px;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .count {
    min-width: 1.5em;
    padding: 0 0.35em;
    border-radius: 1em;
    background: var(--interactive-accent);
    color: var(--text-on-accent);
    font-size: var(--font-ui-smaller);
    line-height: 1.5em;
    text-align: center;
  }
  .panel {
    position: absolute;
    top: 100%;
    z-index: var(--layer-popover);
    box-sizing: border-box;
    width: 280px;
    max-width: calc(100% - 16px);
    max-height: min(70vh, 480px);
    overflow: auto;
    padding: var(--size-4-3);
    border: 1px solid var(--background-modifier-border-hover);
    border-radius: var(--radius-m);
    background: var(--background-primary);
    box-shadow: var(--shadow-s);
    outline: none;
  }
  :global(.board.touch) .trigger {
    min-height: 40px;
  }
</style>
