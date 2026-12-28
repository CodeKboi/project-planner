<script lang="ts">
  import { Menu, Platform } from "obsidian";
  import { onMount, tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { setAriaStrings, setKeyboardDragTrigger } from "svelte-dnd-action";
  import { buildBoard, dropOn } from "../../lib/board";
  import type { BoardCell, BoardFilter } from "../../lib/boardTypes";
  import { t } from "../../lib/i18n";
  import { todayIso } from "../../planner";
  import Cell from "./Cell.svelte";
  import { ANNOUNCEMENTS, type DragEvents, type Item, neighbour, type Place, placeKey } from "./drag";
  import { isFiltered, withoutFilters } from "./filter";
  import { TaskIds } from "./identity";
  import Toolbar from "./Toolbar.svelte";
  import { type BoardHost, type BoardUi, icon, isClosed, STATUSES } from "./ui";

  const { host, initial }: { host: BoardHost; initial: BoardFilter } = $props();
  const { actions } = untrack(() => host);
  const { store } = actions.planner;
  const uid = $props.id();

  // Enter opens a card, so only Space picks it up.
  setKeyboardDragTrigger("space");
  setAriaStrings(ANNOUNCEMENTS);

  let filter = $state.raw(untrack(() => initial));
  const ids = new TaskIds();
  let data = $state.raw(untrack(read));
  let root: HTMLElement;
  let adding = $state<string | null>(null);
  let editing = $state<string | null>(null);
  const expanded = new SvelteSet<string>();
  const collapsed = new SvelteSet<string>();

  const board = $derived(data.board);
  const cells = $derived(board.columns.length * board.lanes.length);
  /** Cards drawn per cell at first. Many cells share about 600, which keeps opening fast. */
  const limit = $derived(Math.max(10, Math.min(50, Math.floor(600 / Math.max(1, cells)))));
  const counts = $derived(
    board.columns.map((_, i) => board.lanes.reduce((sum, lane) => sum + (lane.cells[i]?.cards.length ?? 0), 0)),
  );

  /* ---------- keeping up with the notes ---------- */

  function read() {
    const settings = host.settings();
    const projects = store.projects();
    const context = { today: todayIso(), weekStart: settings.board.weekStart };
    return { settings: { ...settings }, projects, context, board: buildBoard(projects, filter, context) };
  }

  let frame = 0;
  /** Drags and drops in progress. The board stands still until they are done. */
  let holds = 0;

  function rebuild(): void {
    root?.win.cancelAnimationFrame(frame);
    frame = 0;
    if (!holds) data = read();
  }
  function schedule(): void {
    if (!frame && !holds) frame = root.win.requestAnimationFrame(rebuild);
  }
  function release(): void {
    holds--;
    rebuild();
  }

  export function refresh(): void {
    rebuild();
  }
  export function setFilter(next: BoardFilter): void {
    if (next.laneBy !== filter.laneBy) collapsed.clear();
    filter = next;
    rebuild();
  }
  function changeFilter(change: Partial<BoardFilter>): void {
    setFilter({ ...filter, ...change });
    host.filterChanged(filter);
  }

  onMount(() => {
    const unsubscribe = store.subscribe(schedule);
    // A timer until midnight would be off after the computer has slept.
    const clock = window.setInterval(() => {
      if (todayIso() !== data.context.today) schedule();
    }, 20_000);
    const { win } = root;
    win.addEventListener("keydown", onKey, true);
    win.addEventListener("touchcancel", onTouchCancel);
    win.addEventListener("touchmove", onTouchMove, { capture: true, passive: true });
    return () => {
      unsubscribe();
      window.clearInterval(clock);
      win.cancelAnimationFrame(frame);
      win.removeEventListener("keydown", onKey, true);
      win.removeEventListener("touchcancel", onTouchCancel);
      win.removeEventListener("touchmove", onTouchMove, true);
    };
  });

  /* ---------- dragging ---------- */

  interface Drag {
    item: Item;
    from: Place;
    cell: BoardCell;
    before: Item[];
    keyboard: boolean;
    cancelled: boolean;
    /** Where a finger went down. */
    touch: { x: number; y: number } | null;
    moved: boolean;
  }
  let drag = $state.raw<Drag | null>(null);
  /** Cells the dragged card can't be dropped in. */
  let refused = $state.raw(new Set<string>());
  let touch: Drag["touch"] = null;

  const drags: DragEvents = {
    start(item, from, cell, before, keyboard) {
      // A click on another card can start a new keyboard drag without ending the first.
      if (!drag) holds++;
      drag = { item, from, cell, before, keyboard, cancelled: false, touch, moved: false };
      const { projects, context } = data;
      const places = board.lanes.flatMap((lane) =>
        lane.cells.map(({ column }): Place => ({ column: column.key, lane: lane.group?.key ?? null })),
      );
      const impossible = (to: Place) => !dropOn(item.card, from, to, projects, filter, context);
      refused = new Set(places.filter(impossible).map(placeKey));
      // It can always go back.
      refused.delete(placeKey(from));
    },
    drop(to, items) {
      const current = drag;
      drag = null;
      refused = new Set();
      if (current) void drop(current, to, items).finally(release);
    },
  };

  async function drop({ item, from, cell, before, keyboard, cancelled, touch: start, moved }: Drag, to: Place, items: Item[]) {
    // The library still has to tidy up after the event that brought us here.
    await tick();
    if (keyboard) void focusCard(item.uid);
    const { project, node } = item.card;
    if (cancelled) return;
    if (start && !moved) {
      ui.menu(start, project, node, item.uid);
      return;
    }
    try {
      if (placeKey(from) !== placeKey(to)) {
        const change = dropOn(item.card, from, to, data.projects, filter, data.context);
        if (change) await actions.drop(project.path, node, change);
      } else if (cell.reorderable) {
        const next = neighbour(before, items, item.id);
        if (next) await actions.place(project.path, node, next.beside.card.node, next.position);
      }
    } catch (error) {
      console.error("Markdown Project Planner: the card could not be moved", error);
    }
  }

  /** Gives the focus back to a card that was drawn anew in another place. */
  async function focusCard(id: string): Promise<void> {
    while (holds) await new Promise((resolve) => root.win.requestAnimationFrame(resolve));
    await tick();
    if (root.doc.activeElement === root.doc.body) root.querySelector<HTMLElement>(`[data-task-uid="${id}"]`)?.focus();
  }

  function onKey(event: KeyboardEvent): void {
    if (!drag) return;
    if (event.key === "Escape") {
      drag.cancelled = true;
      if (!drag.keyboard) endPointerDrag();
      return;
    }
    // Moves to another column by giving it the focus. Tab alone would stop at every control on the way.
    const next = event.key === "ArrowRight" || (event.key === "Tab" && !event.shiftKey);
    if (!drag.keyboard || (!next && event.key !== "ArrowLeft" && event.key !== "Tab")) return;
    event.preventDefault();
    event.stopPropagation();
    const current = root.doc.activeElement?.closest(".cards");
    // The library makes the columns that can take the card focusable.
    const open = [...root.querySelectorAll<HTMLElement>(".cards")].filter((el) => el === current || el.tabIndex === 0);
    const target = open[open.findIndex((el) => el === current) + (next ? 1 : -1)];
    target?.focus();
  }
  function onTouchCancel(): void {
    if (drag) drag.cancelled = true;
    endPointerDrag();
  }
  /** The library ends a drag, or the wait for one, at this event only. */
  function endPointerDrag(): void {
    root.win.dispatchEvent(new MouseEvent("mouseup"));
  }
  function onTouchMove(event: TouchEvent): void {
    const point = event.touches[0];
    if (!drag?.touch || !point) return;
    if (Math.hypot(point.clientX - drag.touch.x, point.clientY - drag.touch.y) > 8) drag.moved = true;
  }

  /** Runs before the library, which blocks what a press normally does. */
  function onPress(event: MouseEvent | TouchEvent): void {
    const target = event.target as HTMLElement;
    const point = "touches" in event ? event.touches[0] : undefined;
    touch = point ? { x: point.clientX, y: point.clientY } : null;
    const active = root.doc.activeElement as HTMLElement | null;
    if (active !== target && active?.matches("input, textarea") && root.contains(active)) active.blur();
  }

  /* ---------- what cards share ---------- */

  const ui: BoardUi = {
    ...untrack(() => host),
    settings: () => data.settings,
    today: () => data.context.today,
    uid: (project, node) => ids.of(project, node),
    expanded,
    adding: () => adding,
    setAdding: (task) => (adding = task),
    editing: () => editing,
    setEditing(card) {
      // Shows the new text at once instead of flashing the old one.
      if (!card && frame) rebuild();
      editing = card;
    },
    onlyTag: (tag) => changeFilter({ tags: [tag] }),
    toggle: ({ path }, node) => void actions.setStatus(path, node, isClosed(node.task.parsed.status) ? "todo" : "done"),
    menu(event, project, node, card) {
      const { path } = project;
      const { line, parsed } = node.task;
      const menu = new Menu();
      menu.addItem((item) => item.setTitle(t("Edit")).setIcon("pencil").onClick(() => actions.edit(path, node)));
      menu.addItem((item) =>
        item.setTitle(t("Show in note")).setIcon("file-text").onClick(() => void actions.jump(path, node)),
      );
      menu.addItem((item) =>
        item
          .setTitle(t("Add subtask"))
          .setIcon("plus")
          .onClick(() => {
            const task = ids.of(project, node);
            expanded.add(card);
            expanded.add(task);
            adding = task;
          }),
      );
      menu.addItem((item) =>
        project.subProjects.has(line)
          ? item.setTitle(t("Merge sub-project back")).setIcon("fold-vertical").onClick(() => void actions.mergeBack(path, line))
          : item.setTitle(t("Promote to sub-project")).setIcon("folder-symlink").onClick(() => void actions.promote(path, line)),
      );
      const hasCompanion = actions.companionOf(path, node) !== null;
      menu.addItem((item) =>
        item
          .setTitle(hasCompanion ? t("Open companion note") : t("Create companion note"))
          .setIcon("notebook-pen")
          .onClick(() => void actions.companion(path, node)),
      );
      menu.addSeparator();
      for (const [status, name] of STATUSES) {
        menu.addItem((item) =>
          item
            .setTitle(name)
            .setChecked(parsed.status === status)
            .onClick(() => {
              if (parsed.status !== status) void actions.setStatus(path, node, status);
            }),
        );
      }
      if ("button" in event) menu.showAtMouseEvent(event);
      else menu.showAtPosition(event, root.doc);
    },
  };

  // The example is code, so the sentence is cut in two around it.
  const [beforeExample = "", afterExample = ""] = t(
    "Run the command “{command}” to create one, or add a property like {example} to a note.",
    { command: t("New project") },
  ).split("{example}");

  const itemsOf = (cell: BoardCell, place: Place): Item[] =>
    cell.cards.map((card) => {
      const task = ids.of(card.project, card.node);
      return { id: `${task}@${placeKey(place)}`, uid: task, card };
    });
  const toggleLane = (key: string) => (collapsed.has(key) ? collapsed.delete(key) : collapsed.add(key));
</script>

<div class={["board", { touch: Platform.isMobile }]} bind:this={root}>
  <Toolbar {ui} {filter} projects={data.projects} change={changeFilter} />

  {#if !data.projects.length}
    <div class="empty">
      <p class="empty-title">{t("No projects yet")}</p>
      <p>{beforeExample}<code>project: my-project</code>{afterExample}</p>
    </div>
  {:else}
    {#if !board.total && isFiltered(filter)}
      <div class="none" role="status">
        <span>{t("No cards match the filters.")}</span>
        <button type="button" onclick={() => changeFilter(withoutFilters(filter))}>{t("Clear filters")}</button>
      </div>
    {/if}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="scroller" onmousedowncapture={onPress} ontouchstartcapture={onPress}>
      <div
        class={["grid", { lanes: filter.laneBy && filter.laneBy !== filter.groupBy }]}
        style:--columns={board.columns.length}
      >
        {#each board.columns as column, i (column.key)}
          <div class="column" id={`${uid}-column-${i}`} style:grid-column={i + 1}>
            {#if column.color}<span class="dot" style:background-color={column.color}></span>{/if}
            <span class="column-name">{column.label}</span>
            <span class="count">{counts[i]}</span>
          </div>
        {/each}
        {#each board.lanes as lane (lane.group?.key ?? "")}
          {const key = $derived(lane.group?.key ?? null)}
          {const open = $derived(key === null || !collapsed.has(key))}
          {#if lane.group && key !== null}
            <div class="lane">
              <button type="button" class="lane-toggle" aria-expanded={open} onclick={() => toggleLane(key)}>
                <span class={["chevron", { open }]} {@attach icon("chevron-right")}></span>
                {#if lane.group.color}<span class="dot" style:background-color={lane.group.color}></span>{/if}
                <span class="lane-name">{lane.group.label}</span>
                <span class="count">{lane.cells.reduce((sum, cell) => sum + cell.cards.length, 0)}</span>
              </button>
            </div>
          {/if}
          {#if open}
            {#each lane.cells as cell, i (cell.column.key)}
              {const place = $derived({ column: cell.column.key, lane: key })}
              <Cell
                {ui}
                crowded={board.total > 100}
                {cell}
                {place}
                {limit}
                {drags}
                {filter}
                projects={data.projects}
                context={data.context}
                items={itemsOf(cell, place)}
                type={uid}
                labelledby={`${uid}-column-${i}`}
                label={[lane.group?.label, cell.column.label].filter(Boolean).join(", ")}
                dragging={drag !== null}
                keyboard={drag?.keyboard ?? false}
                refused={refused.has(placeKey(place))}
                fixed={!cell.column.droppable || lane.group?.droppable === false}
              />
            {/each}
          {/if}
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  :global(.workspace-leaf-content .view-content.markdown-project-planner-board) {
    padding: 0;
    overflow: hidden;
  }
  .board {
    display: flex;
    flex-direction: column;
    height: 100%;
    font-size: var(--font-ui-small);
    container-type: inline-size;
  }
  .scroller {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 var(--size-4-3) var(--size-4-3);
    overscroll-behavior: contain;
  }
  /* Room for Obsidian's floating bar below the last cards. */
  :global(.is-phone) .scroller {
    padding-bottom: calc(var(--size-4-3) + var(--navbar-height, 0px) + var(--navbar-bottom-offset, 0px));
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(var(--columns), minmax(240px, 1fr));
    grid-template-rows: auto 1fr;
    column-gap: var(--size-4-2);
    min-height: 100%;
    /* As wide as its columns, so that the lane headers can stick. */
    min-width: calc(var(--columns) * (240px + var(--size-4-2)) - var(--size-4-2));
  }
  .grid.lanes {
    grid-template-rows: none;
    align-content: start;
  }
  .column {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
    min-width: 0;
    padding: var(--size-4-2);
    background: var(--background-primary);
    font-weight: var(--font-semibold);
  }
  .column-name,
  .lane-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
  .lane {
    grid-column: 1 / -1;
    padding: var(--size-4-2) 0 var(--size-4-1);
  }
  .lane-toggle {
    position: sticky;
    left: 0;
    display: inline-flex;
    justify-content: flex-start;
    gap: var(--size-4-2);
    max-width: min(100%, 60vw);
    height: auto;
    padding: var(--size-4-1) var(--size-4-2);
    background: none;
    box-shadow: none;
    font-size: inherit;
    font-weight: var(--font-semibold);
  }
  .lane-toggle:hover {
    background: var(--background-modifier-hover);
  }
  .chevron {
    display: flex;
    color: var(--text-faint);
    --icon-size: 14px;
  }
  .chevron.open {
    transform: rotate(90deg);
  }
  .none {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--size-4-3);
    padding: var(--size-4-2) var(--size-4-5);
    color: var(--text-muted);
  }
  .empty {
    max-width: 34em;
    margin: 15vh auto 0;
    padding: var(--size-4-4);
    text-align: center;
    color: var(--text-muted);
  }
  .empty-title {
    font-size: var(--font-ui-large);
    font-weight: var(--font-semibold);
    color: var(--text-normal);
  }
  .touch .lane-toggle {
    min-height: 44px;
  }
</style>
