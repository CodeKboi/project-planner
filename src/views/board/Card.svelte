<script lang="ts">
  import type { BoardFilter, CardField } from "../../lib/boardTypes";
  import { plural, t } from "../../lib/i18n";
  import { unreadable as unreadableIn } from "../../lib/parser";
  import Checklist from "./Checklist.svelte";
  import type { Item } from "./drag";
  import Inline from "./Inline.svelte";
  import StatusBox from "./StatusBox.svelte";
  import TextEditor from "./TextEditor.svelte";
  import { type BoardUi, icon, isClosed, longDate, PRIORITIES, shortDate } from "./ui";

  const { ui, item, filter }: { ui: BoardUi; item: Item; filter: BoardFilter } = $props();
  const uid = $props.id();
  let element: HTMLElement;

  const card = $derived(item.card);
  const project = $derived(card.project);
  const node = $derived(card.node);
  const parsed = $derived(node.task.parsed);
  const fields = $derived(parsed.fields);
  const rollup = $derived(node.rollup);
  const closed = $derived(isClosed(parsed.status));
  const subProject = $derived(project.subProjects.get(node.task.line));
  const editing = $derived(ui.editing() === item.id);
  const open = $derived(ui.expanded.has(item.uid));

  const has = (field: CardField) => ui.settings().board.cardFields.includes(field);
  // The column or lane already says which project it is.
  const showProject = $derived(has("project") && filter.groupBy !== "project" && filter.laneBy !== "project");
  const progress = $derived(
    has("progress") && (rollup.progressRolledUp || fields.progress !== undefined) ? rollup.progress : undefined,
  );
  const people = $derived((has("people") && fields.people) || []);
  const priority = $derived(has("priority") && fields.priority ? PRIORITIES[fields.priority] : undefined);
  const due = $derived(has("due") ? fields.due : undefined);
  const blocked = $derived(has("blocked") && card.blocked);
  const waitsFor = $derived(node.blockers.filter((b) => !isClosed(b.task.parsed.status)).map((b) => b.task.parsed.title));
  // An open list without subtasks yet needs a way to close it, whatever the settings say.
  const subtasks = $derived(open || (has("subtasks") && node.children.length > 0));
  const unreadable = $derived(parsed.invalid.flatMap((key) => unreadableIn(parsed, key) || key));
  const meta = $derived(unreadable.length > 0 || showProject || due || priority || people.length > 0 || blocked || subtasks);

  function onText(event: MouseEvent): void {
    // With Ctrl or Cmd the card handles it. Links have handled their own clicks.
    if (event.ctrlKey || event.metaKey) return;
    event.stopPropagation();
    ui.setEditing(item.id);
  }
  function endEditing(refocus: boolean): void {
    ui.setEditing(null);
    if (refocus) element.closest<HTMLElement>(".slot")?.focus();
  }
</script>

<div class={["task-card", { closed }]} bind:this={element}>
  {#if card.breadcrumb.length}
    <div class="breadcrumb">{card.breadcrumb.join(" › ")}</div>
  {/if}
  <div class="head">
    <StatusBox {node} labelledby={`${uid}-text`} onclick={() => ui.toggle(project, node)} />
    {#if editing}
      <TextEditor value={parsed.title} save={(text) => ui.actions.setText(project.path, node, text)} close={endEditing} />
    {:else}
      <!-- By keyboard, Enter on the card opens every field, this one included. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="text" id={`${uid}-text`} onclick={onText} ondblclick={(event) => event.stopPropagation()}>
        {#if parsed.title}<Inline text={parsed.title} path={project.path} {ui} />{:else}<em>{t("Untitled task")}</em>{/if}
      </div>
      {#if subProject}
        <button
          type="button"
          class="clickable-icon small"
          aria-label={t("Open sub-project note")}
          onclick={(event) => ui.openLink(event, subProject, project.path)}
          {@attach icon("folder-symlink")}
        ></button>
      {/if}
      <button
        type="button"
        class="clickable-icon small edit"
        aria-label={t("Edit task")}
        onclick={() => ui.actions.edit(project.path, node)}
        {@attach icon("pencil")}
      ></button>
      <button
        type="button"
        class="clickable-icon small"
        aria-label={t("Show in note")}
        onclick={() => void ui.actions.jump(project.path, node)}
        {@attach icon("file-text")}
      ></button>
    {/if}
  </div>

  {#if progress !== undefined}
    {const percent = $derived(Math.round(progress))}
    <div class="progress" aria-label={rollup.progressRolledUp ? t("Progress {percent}%, from subtasks", { percent }) : t("Progress {percent}%", { percent })}>
      <div class={["bar", { rolled: rollup.progressRolledUp }]}><div style:width={`${percent}%`}></div></div>
      <span>{percent}%</span>
      {#if rollup.progressRolledUp}<span class="rolled-mark" {@attach icon("list-tree")}></span>{/if}
    </div>
  {/if}

  {#if meta}
    <div class="meta">
      {#if unreadable.length}
        <span class="chip overdue" aria-label={t("The note says “{text}”, which can’t be read.", { text: unreadable.join(", ") })}>
          <span {@attach icon("triangle-alert")}></span><span class="name">{unreadable.join(", ")}</span>
        </span>
      {/if}
      {#if blocked}
        <span class="chip blocked" aria-label={waitsFor.length ? t("Waiting for {tasks}", { tasks: waitsFor.join(", ") }) : t("Waiting for another task")}>
          <span {@attach icon("lock")}></span>{waitsFor.length > 1 ? plural(waitsFor.length, "Waits for {n} task", "Waits for {n} tasks") : t("Blocked")}
        </span>
      {/if}
      {#if priority}
        <span class={["chip", "priority", fields.priority]} aria-label={t("Priority: {priority}", { priority: priority.label })}>
          <span {@attach icon(priority.icon)}></span>
        </span>
      {/if}
      {#if due}
        <span class={["chip", { overdue: card.overdue }]} aria-label={card.overdue ? t("Overdue: {date}", { date: longDate(due) }) : t("Due: {date}", { date: longDate(due) })}>
          <span {@attach icon("calendar")}></span>{shortDate(due, ui.today())}
        </span>
      {/if}
      {#if people.length}
        <span class="chip" aria-label={people.join(", ")}>
          <span {@attach icon("user")}></span><span class="name">{people.slice(0, 2).join(", ")}</span>
          {#if people.length > 2}+{people.length - 2}{/if}
        </span>
      {/if}
      {#if showProject}
        <button type="button" class="chip note" aria-label={t("Open {note}", { note: project.name })} onclick={() => void ui.actions.jump(project.path, node)}>
          <span class="dot" style:background-color={project.meta.color ?? "var(--text-faint)"}></span>
          <span class="name">{project.name}</span>
        </button>
      {/if}
      {#if subtasks}
        <button
          type="button"
          class="chip subtasks"
          aria-expanded={open}
          aria-label={open
            ? t("Hide subtasks, {done} of {total} done", { done: rollup.childDone, total: rollup.childTotal })
            : t("Show subtasks, {done} of {total} done", { done: rollup.childDone, total: rollup.childTotal })}
          onclick={() => (open ? ui.expanded.delete(item.uid) : ui.expanded.add(item.uid))}
        >
          <span {@attach icon("list-checks")}></span>
          {#if node.children.length}{rollup.childDone}/{rollup.childTotal}{/if}
          <span class={["chevron", { open }]} {@attach icon("chevron-down")}></span>
        </button>
      {/if}
    </div>
  {/if}

  {#if open}
    <Checklist {ui} {project} {node} root={item.uid} level={1} />
  {/if}
</div>

<style>
  .task-card {
    padding: var(--size-4-2);
    border: 1px solid var(--background-modifier-border);
    border-radius: var(--radius-s);
    background: var(--background-primary);
    --icon-size: 13px;
  }
  .task-card:hover {
    border-color: var(--background-modifier-border-hover);
  }
  .breadcrumb {
    margin-bottom: var(--size-2-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--font-ui-smaller);
    color: var(--text-faint);
  }
  .head {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: var(--size-4-2);
    line-height: var(--line-height-tight);
  }
  .text {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    cursor: text;
  }
  .closed .text {
    color: var(--text-muted);
    text-decoration: line-through;
    text-decoration-color: var(--text-faint);
  }
  .small {
    flex: none;
    height: auto;
    padding: 2px;
  }
  .small + .small {
    margin-inline-start: calc(-1 * var(--size-4-1));
  }
  .edit {
    opacity: 0;
  }
  .task-card:hover .edit,
  .edit:focus-visible,
  :global(.slot:focus-visible) .edit {
    opacity: 1;
  }
  .progress {
    display: flex;
    align-items: center;
    gap: var(--size-4-1);
    margin-top: var(--size-4-2);
    font-size: var(--font-ui-smaller);
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
  }
  .bar {
    flex: 1;
    height: 8px;
    overflow: hidden;
    border-radius: 4px;
    background: var(--background-modifier-border);
  }
  .bar div {
    height: 100%;
    border-radius: 4px;
    background: var(--interactive-accent);
  }
  .bar.rolled div {
    opacity: 0.55;
  }
  .rolled-mark {
    display: flex;
    color: var(--text-faint);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--size-4-1) var(--size-4-3);
    margin-top: var(--size-4-2);
    font-size: var(--font-ui-smaller);
    color: var(--text-muted);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: var(--size-2-2);
    min-width: 0;
    max-width: 100%;
  }
  .chip span {
    display: inline-flex;
  }
  .chip.note {
    height: auto;
    padding: 0;
    background: none;
    box-shadow: none;
    font-size: inherit;
    color: inherit;
  }
  .note:hover .name {
    text-decoration: underline;
  }
  .chip .name {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .overdue,
  .priority.highest {
    color: var(--text-error);
  }
  .priority.high {
    color: var(--color-orange);
  }
  .blocked {
    color: var(--text-warning);
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .subtasks {
    height: auto;
    margin-inline-start: auto;
    padding: 1px var(--size-2-2);
    background: none;
    box-shadow: none;
    font-size: inherit;
    font-variant-numeric: tabular-nums;
    color: inherit;
  }
  :global(.is-mobile) .note {
    min-height: 32px;
  }
  .subtasks:hover {
    background: var(--background-modifier-hover);
    color: var(--text-normal);
  }
  .chevron.open {
    transform: rotate(180deg);
  }
  :global(.is-mobile) .edit {
    opacity: 1;
  }
  :global(.is-mobile) .task-card {
    padding: var(--size-4-3);
  }
  :global(.is-mobile) .subtasks,
  :global(.is-mobile) .small {
    min-width: 36px;
    min-height: 32px;
    justify-content: center;
  }
  :global(.is-mobile) .small {
    margin: -6px -6px -6px 0;
  }
</style>
