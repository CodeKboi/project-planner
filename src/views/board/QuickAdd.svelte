<!-- Adds tasks at the top of a column, with that column's value filled in. -->
<script lang="ts">
  import { newTaskIn } from "../../lib/board";
  import type { BoardContext, BoardFilter } from "../../lib/boardTypes";
  import { t } from "../../lib/i18n";
  import type { Project } from "../../lib/types";
  import type { Place } from "./drag";
  import type { BoardUi } from "./ui";

  interface Props {
    ui: BoardUi;
    place: Place;
    projects: Project[];
    filter: BoardFilter;
    context: BoardContext;
    label: string;
  }
  const { ui, place, projects, filter, context, label }: Props = $props();
  const id = $props.id();

  let text = $state("");
  let active = $state(false);
  let chosen = $state("");
  let form: HTMLElement;
  let input: HTMLInputElement;
  let select = $state<HTMLSelectElement>();

  const choices = $derived(
    filter.projects.length ? projects.filter(({ meta }) => filter.projects.includes(meta.id)) : projects,
  );
  const mustChoose = $derived(active && !newTaskIn("", place, projects, filter, context).destination.path);

  function onFocus(): void {
    if (active) return;
    active = true;
    // Another column may have changed it since.
    const last = ui.lastProject();
    chosen = choices.find(({ meta }) => meta.id === last)?.meta.id ?? "";
  }

  async function add(): Promise<void> {
    const value = text.trim();
    if (!value) return;
    const { task, destination } = newTaskIn(value, place, projects, filter, context);
    let path = destination.path;
    if (!path) {
      const project = choices.find(({ meta }) => meta.id === chosen);
      if (!project) {
        select?.focus();
        return;
      }
      path = project.path;
      // Asks the engine again, since a section only counts if the project has it.
      const known = newTaskIn(value, place, projects, { ...filter, projects: [project.meta.id] }, context).destination;
      if (known.section === undefined) delete destination.section;
    }
    text = "";
    input.focus();
    const added = await ui.actions.addTask({ ...destination, path }, task).catch(() => false);
    if (!added && !text) text = value;
  }
  function choose(): void {
    ui.rememberProject(chosen);
    if (text.trim()) void add();
    else input.focus();
  }

  function onKey(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === "Escape") {
      text = "";
      input.blur();
    } else if (event.key === "Enter" && !event.isComposing) void add();
    else return;
    event.preventDefault();
  }
</script>

<div
  class="quick-add"
  bind:this={form}
  onfocusin={onFocus}
  onfocusout={(event) => {
    if (!form.contains(event.relatedTarget as Node | null)) active = false;
  }}
>
  <span {id} hidden>{t("Add task to {column}", { column: label })}</span>
  <input
    type="text"
    aria-labelledby={id}
    placeholder={t("Add task")}
    enterkeyhint="done"
    bind:this={input}
    bind:value={text}
    onkeydown={onKey}
  />
  {#if mustChoose}
    <select class="dropdown" aria-label={t("Project for the new task")} bind:this={select} bind:value={chosen} onchange={choose}>
      <option value="" disabled>{t("Choose a project")}</option>
      {#each choices as { meta, name } (meta.id)}<option value={meta.id}>{name}</option>{/each}
    </select>
  {/if}
</div>

<style>
  .quick-add {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: var(--size-4-1);
  }
  input {
    width: 100%;
    height: 28px;
    padding: 0 var(--size-4-2);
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
  select {
    width: 100%;
    font-size: var(--font-ui-smaller);
  }
  :global(.board.touch) input,
  :global(.board.touch) select {
    height: 40px;
  }
</style>
