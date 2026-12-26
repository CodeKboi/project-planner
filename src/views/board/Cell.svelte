<!-- One column, or one column within a lane. -->
<script lang="ts">
  import { untrack } from "svelte";
  import { flip } from "svelte/animate";
  import { type DndEvent, dndzone } from "svelte-dnd-action";
  import type { BoardCell, BoardContext, BoardFilter } from "../../lib/boardTypes";
  import { plural, t } from "../../lib/i18n";
  import type { Project } from "../../lib/types";
  import Card from "./Card.svelte";
  import type { DragEvents, Item, Place } from "./drag";
  import QuickAdd from "./QuickAdd.svelte";
  import { type BoardUi, onControl } from "./ui";

  interface Props {
    ui: BoardUi;
    cell: BoardCell;
    place: Place;
    items: Item[];
    limit: number;
    drags: DragEvents;
    projects: Project[];
    filter: BoardFilter;
    context: BoardContext;
    /** Cards stay within boards of the same type, so within this one. */
    type: string;
    label: string;
    labelledby: string;
    dragging: boolean;
    keyboard: boolean;
    refused: boolean;
    /** Nothing can be put here, as in Overdue. */
    fixed: boolean;
    /** So many cards on the board that sliding them aside stutters. */
    crowded: boolean;
  }
  const {
    ui, cell, place, items, limit, drags, projects, filter, context, type, label, labelledby, dragging, keyboard, refused, fixed, crowded,
  }: Props = $props();

  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const flipDurationMs = $derived(still || crowded ? 0 : 120);

  let more = $state(0);
  const shown = $derived(limit + more);
  /** Follows the note, except while a card is dragged over it. */
  let list = $derived(items.slice(0, shown));
  const hidden = $derived(items.length - shown);
  const closed = $derived(refused || fixed);
  const over = $derived(dragging && list.some((item) => item.isDndShadowItem));

  /** Where the dragged card came from, if that is this cell. */
  let origin: { item: Item; before: Item[] } | null = null;

  /** Without an order of its own, the cell keeps the gap where the card was. */
  function arrange(next: Item[]): Item[] {
    if (!origin || cell.reorderable) return next;
    const { item, before } = origin;
    const moved = next.find((other) => other.isDndShadowItem || other.id === item.id);
    if (!moved) return next;
    const rest = next.filter((other) => other !== moved);
    rest.splice(before.findIndex((other) => other.id === item.id), 0, moved);
    return rest;
  }

  function onConsider({ detail: { items: next, info } }: CustomEvent<DndEvent<Item>>): void {
    if (info.trigger === "dragStarted") {
      const before = untrack(() => list);
      const item = before.find((other) => other.id === info.id);
      if (item) {
        origin = { item, before };
        drags.start(item, place, cell, before, info.source === "keyboard");
      }
    }
    list = arrange(next);
    if (info.trigger === "dragStopped") drags.drop(place, next);
  }
  function onFinalize({ detail: { items: next, info } }: CustomEvent<DndEvent<Item>>): void {
    list = arrange(next);
    // By keyboard, every step is final to the library. For us it is when the card is let go.
    if (info.source === "keyboard" || info.trigger === "droppedIntoAnother") return;
    drags.drop(place, list);
  }
  $effect(() => {
    if (!dragging) origin = null;
  });

  /** Presses on controls never get to the library, so they can't start a drag. */
  function onPress(event: Event): void {
    if (onControl(event)) event.stopPropagation();
  }
  /** After a tap the library sends a click of its own, next to the real one. */
  function onClickCapture(event: Event): void {
    if (!("button" in event)) event.stopPropagation();
  }

  function onClick(event: MouseEvent, { card: { project, node } }: Item): void {
    if (onControl(event)) return;
    if (event.ctrlKey || event.metaKey) void ui.actions.jump(project.path, node);
    else (event.currentTarget as HTMLElement).focus({ preventScroll: true });
  }
  function onDoubleClick(event: MouseEvent, { card: { project, node } }: Item): void {
    if (!onControl(event) && !event.ctrlKey && !event.metaKey) ui.actions.edit(project.path, node);
  }
  function onKey(event: KeyboardEvent, { card: { project, node } }: Item): void {
    const card = event.currentTarget as HTMLElement;
    if (event.target !== card || event.key !== "Enter" || dragging) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) void ui.actions.jump(project.path, node);
    else ui.actions.edit(project.path, node);
  }
  function onMenu(event: MouseEvent, { uid, card: { project, node } }: Item): void {
    // Text fields keep their own menu, with paste and spelling.
    if ((event.target as HTMLElement).matches("input, textarea")) return;
    event.preventDefault();
    if (!dragging) ui.menu(event, project, node, uid);
  }
  /** Names a card and its column for the library's announcements. Only then, since Obsidian shows it as a tooltip. */
  function nameCard(event: KeyboardEvent): void {
    const card = event.target as HTMLElement;
    const item = event.key === " " && list.find(({ uid }) => uid === card.dataset.taskUid);
    if (!item) return;
    card.setAttribute("aria-label", item.card.node.task.parsed.title);
    (event.currentTarget as HTMLElement).setAttribute("aria-label", label);
  }
</script>

<div class={["cell", { closed: dragging && closed && !over, over }]}>
  {#if !fixed}
    <QuickAdd {ui} {place} {projects} {filter} {context} {label} />
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="cards"
    aria-label={keyboard ? label : undefined}
    aria-labelledby={labelledby}
    use:dndzone={{
      items: list,
      type,
      flipDurationMs,
      dropFromOthersDisabled: closed,
      dropTargetStyle: {},
      delayTouchStart: 250,
      useCursorForDetection: true,
      zoneTabIndex: -1,
    }}
    onconsider={onConsider}
    onfinalize={onFinalize}
    onmousedowncapture={onPress}
    ontouchstartcapture={onPress}
    onclickcapture={onClickCapture}
    onkeydowncapture={nameCard}
  >
    {#each list as item (item.id)}
      <!-- The library makes these focusable list items. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class={["slot", { lifted: keyboard, landing: item.isDndShadowItem }]}
        data-task-uid={item.uid}
        data-is-dnd-shadow-item-hint={item.isDndShadowItem}
        animate:flip={{ duration: flipDurationMs }}
        onclick={(event) => onClick(event, item)}
        ondblclick={(event) => onDoubleClick(event, item)}
        onkeydown={(event) => onKey(event, item)}
        oncontextmenu={(event) => onMenu(event, item)}
        onblur={(event) => event.currentTarget.removeAttribute("aria-label")}
      >
        <Card {ui} {item} {filter} />
        {#if item.isDndShadowItem}<div class="gap"></div>{/if}
      </div>
    {/each}
  </div>
  {#if hidden > 0}
    <button type="button" class="more" onclick={() => (more += 50)}>
      {hidden > 50 ? t("Show 50 of {count} more", { count: hidden }) : plural(hidden, "Show {n} more", "Show {n} more")}
    </button>
  {/if}
</div>

<style>
  .cell {
    display: flex;
    flex-direction: column;
    gap: var(--size-4-1);
    min-width: 0;
    padding: var(--size-4-1);
    border-radius: var(--radius-m);
    background: var(--background-secondary);
    transition: opacity 120ms, box-shadow 120ms;
  }
  .cell.closed {
    opacity: 0.4;
  }
  .cell.over {
    box-shadow: inset 0 0 0 2px var(--interactive-accent);
  }
  .cards {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--size-4-1);
    min-height: 32px;
    outline: none;
  }
  .slot {
    position: relative;
    /* Cards out of sight cost no layout. The size is a guess for those never seen. */
    content-visibility: auto;
    contain-intrinsic-height: auto 64px;
    border-radius: var(--radius-s);
    /* A long press drags; it doesn't open the system's menu. */
    -webkit-touch-callout: none;
  }
  /* The dragged card takes its size from the gap, so that can't be a guess. */
  .slot.landing,
  .slot:global(#dnd-action-dragged-el) {
    content-visibility: visible;
  }
  .slot:focus-visible {
    outline: 2px solid var(--background-modifier-border-focus);
  }
  .slot.lifted:focus {
    outline: 2px solid var(--interactive-accent);
    box-shadow: var(--shadow-s);
  }
  .gap {
    position: absolute;
    inset: 0;
    visibility: visible;
    border: 1px dashed var(--background-modifier-border-hover);
    border-radius: var(--radius-s);
    background: var(--background-modifier-hover);
  }
  .more {
    flex: none;
    background: none;
    box-shadow: none;
    color: var(--text-muted);
    font-size: var(--font-ui-smaller);
  }
  .more:hover {
    background: var(--background-modifier-hover);
  }
</style>
