<!-- The subtasks of one task, as a list to tick and add to. -->
<script lang="ts">
  import { t } from "../../lib/i18n";
  import type { Project, TaskNode } from "../../lib/types";
  import Checklist from "./Checklist.svelte";
  import Inline from "./Inline.svelte";
  import StatusBox from "./StatusBox.svelte";
  import { type BoardUi, icon, isClosed, onControl } from "./ui";

  interface Props {
    ui: BoardUi;
    project: Project;
    /** The parent. */
    node: TaskNode;
    /** uid of the task the card is about. */
    root: string;
    level: number;
  }
  const { ui, project, node, root, level }: Props = $props();
  const id = $props.id();

  const self = $derived(ui.uid(project, node));
  const adding = $derived(ui.adding() === self);
  const deepest = $derived(level >= ui.settings().subtasks.visibleDepth);
  let text = $state("");
  let input = $state<HTMLInputElement>();

  $effect(() => {
    if (!adding || !input) return;
    // The menu that asked for this takes the focus back when it closes.
    const field = input;
    const timer = window.setTimeout(() => field.focus(), 50);
    return () => window.clearTimeout(timer);
  });

  async function add(): Promise<void> {
    const value = text.trim();
    if (!value) return;
    text = "";
    const added = await ui.actions.addSubtask(project.path, node, value).catch(() => false);
    if (!added && !text) text = value;
  }
  function onKey(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === "Escape") {
      text = "";
      input?.closest<HTMLElement>("[data-task-uid]")?.focus();
    } else if (event.key === "Enter" && !event.isComposing) void add();
    else return;
    event.preventDefault();
  }

  function onRow(event: MouseEvent, child: TaskNode): void {
    if (onControl(event) || !(event.ctrlKey || event.metaKey)) return;
    event.stopPropagation();
    void ui.actions.jump(project.path, child);
  }
</script>

<ul class={{ nested: level > 1 }}>
  {#each node.children as child (ui.uid(project, child))}
    {const task = $derived(child.task.parsed)}
    {const uid = $derived(ui.uid(project, child))}
    {const subProject = $derived(project.subProjects.get(child.task.line))}
    {const label = $derived(`${id}-${uid}`)}
    <li>
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="row"
        onclick={(event) => onRow(event, child)}
        ondblclick={(event) => {
          event.stopPropagation();
          if (!onControl(event)) ui.actions.edit(project.path, child);
        }}
        oncontextmenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          ui.menu(event, project, child, root);
        }}
      >
        <StatusBox node={child} labelledby={label} onclick={() => ui.toggle(project, child)} />
        <span class={["text", { closed: isClosed(task.status) }]} id={label}>
          {#if task.title}<Inline text={task.title} path={project.path} {ui} />{:else}<em>{t("Untitled task")}</em>{/if}
        </span>
        {#if subProject}
          <button
            type="button"
            class="clickable-icon link"
            aria-label={t("Open sub-project note")}
            onclick={(event) => ui.openLink(event, subProject, project.path)}
            {@attach icon("folder-symlink")}
          ></button>
        {/if}
        {#if deepest && child.children.length}
          <button
            type="button"
            class="deeper"
            aria-expanded={ui.expanded.has(uid)}
            aria-label={ui.expanded.has(uid)
              ? t("Hide subtasks, {done} of {total} done", { done: child.rollup.childDone, total: child.rollup.childTotal })
              : t("Show subtasks, {done} of {total} done", { done: child.rollup.childDone, total: child.rollup.childTotal })}
            onclick={() => (ui.expanded.has(uid) ? ui.expanded.delete(uid) : ui.expanded.add(uid))}
          >
            {child.rollup.childDone}/{child.rollup.childTotal}
            <span class={["chevron", { open: ui.expanded.has(uid) }]} {@attach icon("chevron-down")}></span>
          </button>
        {/if}
      </div>
      {#if (child.children.length && (!deepest || ui.expanded.has(uid))) || ui.adding() === uid}
        <Checklist {ui} {project} node={child} {root} level={level + 1} />
      {/if}
    </li>
  {/each}
  {#if level === 1 || adding}
    <li>
      <input
        type="text"
        placeholder={t("Add subtask")}
        enterkeyhint="done"
        bind:this={input}
        bind:value={text}
        onkeydown={onKey}
        onblur={() => {
          if (adding && !text) ui.setAdding(null);
        }}
      />
    </li>
  {/if}
</ul>

<style>
  ul {
    margin: var(--size-4-2) 0 0;
    padding: var(--size-4-1) 0 0;
    border-top: 1px solid var(--background-modifier-border);
    list-style: none;
    cursor: default;
  }
  ul.nested {
    margin: 0;
    padding: 0;
    padding-inline-start: var(--size-4-5);
    border: none;
  }
  li {
    margin: 0;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--size-4-2);
    padding: 3px 0;
    line-height: var(--line-height-tight);
  }
  .text {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .text.closed {
    color: var(--text-faint);
    text-decoration: line-through;
  }
  .link {
    flex: none;
    height: auto;
    padding: 1px;
  }
  .deeper {
    flex: none;
    gap: var(--size-2-1);
    height: auto;
    padding: 0 var(--size-2-2);
    background: none;
    box-shadow: none;
    font-size: var(--font-ui-smaller);
    color: var(--text-muted);
  }
  .chevron {
    display: inline-flex;
  }
  .chevron.open {
    transform: rotate(180deg);
  }
  input {
    width: 100%;
    height: 26px;
    padding: 0 var(--size-2-2);
    border-color: transparent;
    background: none;
    font-size: inherit;
  }
  input:hover {
    background: var(--background-modifier-hover);
  }
  input:focus {
    border-color: var(--background-modifier-border-focus);
    background: var(--background-modifier-form-field);
  }
  :global(.board.touch) .row {
    padding: var(--size-4-2) 0;
  }
  :global(.board.touch) input {
    height: 40px;
  }
</style>
