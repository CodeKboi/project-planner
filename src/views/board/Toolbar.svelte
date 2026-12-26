<script lang="ts">
  import { Menu, Notice } from "obsidian";
  import type { BoardFilter, GroupBy, SortBy } from "../../lib/boardTypes";
  import { plural, t } from "../../lib/i18n";
  import type { Project } from "../../lib/types";
  import { pickOption, promptText } from "../../ui/prompts";
  import { countHidden, GROUPINGS, isFiltered, readFilter, SORTS, withoutFilters } from "./filter";
  import Popover from "./Popover.svelte";
  import TagPicker from "./TagPicker.svelte";
  import { type BoardUi, icon } from "./ui";

  interface Props {
    ui: BoardUi;
    filter: BoardFilter;
    projects: Project[];
    change: (change: Partial<BoardFilter>) => void;
  }
  const { ui, filter, projects, change }: Props = $props();
  const uid = $props.id();

  const tags = $derived.by(() => {
    const found = new Map<string, string>();
    for (const tag of projects.flatMap((project) => project.note.tasks.flatMap((task) => task.parsed.tags))) {
      if (!found.has(tag.toLowerCase())) found.set(tag.toLowerCase(), tag);
    }
    return [...found.values()].sort((a, b) => a.localeCompare(b));
  });
  /** Projects that are gone but still filtered on are listed too, so that they can be switched off. */
  const listed = $derived([
    ...projects.map(({ meta, name }) => ({ id: meta.id, name, color: meta.color })),
    ...filter.projects
      .filter((id) => !projects.some(({ meta }) => meta.id === id))
      .map((id) => ({ id, name: t("{id} (not found)", { id }), color: undefined })),
  ]);
  const projectLabel = $derived(
    filter.projects.length > 1
      ? plural(filter.projects.length, "{n} project", "{n} projects")
      : (listed.find(({ id }) => id === filter.projects[0])?.name ?? t("All projects")),
  );
  const byTag = $derived(filter.groupBy === "tag" || filter.laneBy === "tag");
  const layoutChanged = $derived((filter.laneBy !== null && filter.laneBy !== filter.groupBy) || filter.sort !== "manual");

  function toggleProject(id: string): void {
    const { projects: chosen } = filter;
    change({ projects: chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id] });
  }

  function showPresets(event: MouseEvent): void {
    const { presets, board } = ui.settings();
    const current = JSON.stringify(readFilter(filter, board));
    const menu = new Menu();
    for (const preset of presets) {
      const saved = readFilter(preset.filter, board);
      menu.addItem((item) =>
        item
          .setTitle(preset.name)
          .setChecked(JSON.stringify(saved) === current)
          .onClick(() => change(saved)),
      );
    }
    if (presets.length) menu.addSeparator();
    menu.addItem((item) => item.setTitle(t("Save this view as a preset")).setIcon("plus").onClick(() => void savePreset()));
    if (presets.length) {
      menu.addItem((item) => item.setTitle(t("Delete a preset")).setIcon("trash-2").onClick(() => void deletePreset()));
    }
    const button = event.currentTarget as HTMLElement;
    const box = button.getBoundingClientRect();
    menu.showAtPosition({ x: box.left, y: box.bottom + 4 }, button.doc);
  }
  async function savePreset(): Promise<void> {
    const { presets } = ui.settings();
    const name = await promptText(ui.app, {
      title: t("Save preset"),
      label: t("Name"),
      placeholder: t("This week by person"),
      validate(value) {
        if (!value) return t("Enter a name.");
        return presets.some((preset) => preset.name === value) ? t("There is already a preset with this name.") : null;
      },
    });
    if (!name) return;
    presets.push({ name, filter: structuredClone(filter) });
    await ui.saveSettings();
  }
  async function deletePreset(): Promise<void> {
    const { presets } = ui.settings();
    const items = presets.map((preset) => ({ label: preset.name, value: preset }));
    const chosen = await pickOption(ui.app, items, t("Choose a preset to delete"));
    if (!chosen) return;
    presets.splice(presets.indexOf(chosen), 1);
    await ui.saveSettings();
    new Notice(t("Deleted the preset “{name}”.", { name: chosen.name }));
  }
</script>

{#snippet toggle(label: string, checked: boolean, set: (on: boolean) => void)}
  <label class="check">
    <input type="checkbox" {checked} onchange={(event) => set(event.currentTarget.checked)} />
    {label}
  </label>
{/snippet}

<div class="toolbar">
  <span class="group">
    <label for={`${uid}-group`}>{t("Group by")}</label>
    <select
      id={`${uid}-group`}
      class="dropdown"
      value={filter.groupBy}
      onchange={(event) => change({ groupBy: event.currentTarget.value as GroupBy })}
    >
      {#each GROUPINGS as [value, name] (value)}<option {value}>{name}</option>{/each}
    </select>
  </span>

  <Popover label={projectLabel} iconName="folder" active={filter.projects.length > 0}>
    <ul>
      <li>
        <label class="check">
          <!-- Can only be ticked: unticking it would leave nothing. -->
          <input
            type="checkbox"
            checked={!filter.projects.length}
            onclick={(event) => {
              if (!filter.projects.length) event.preventDefault();
            }}
            onchange={() => change({ projects: [] })}
          />
          {t("All projects")}
        </label>
      </li>
      {#each listed as { id, name, color } (id)}
        <li>
          <label class="check">
            <input type="checkbox" checked={filter.projects.includes(id)} onchange={() => toggleProject(id)} />
            <span class="dot" style:background-color={color ?? "var(--text-faint)"}></span>
            <span class="name">{name}</span>
          </label>
        </li>
      {/each}
    </ul>
  </Popover>

  <Popover label={t("Filter")} iconName="filter" count={countHidden(filter)}>
    <TagPicker
      label={t("With any of these tags")}
      empty={t("Any tag")}
      value={filter.tags}
      options={tags}
      onchange={(next) => change({ tags: next })}
    />
    <TagPicker
      label={t("Without these tags")}
      empty={t("None left out")}
      value={filter.withoutTags}
      options={tags}
      onchange={(next) => change({ withoutTags: next })}
    />
    {@render toggle(t("Starred only"), filter.starredOnly, (starredOnly) => change({ starredOnly }))}
    {@render toggle(t("Show done"), filter.showDone, (showDone) => change({ showDone }))}
    {@render toggle(t("Show cancelled"), filter.showCancelled, (showCancelled) => change({ showCancelled }))}
  </Popover>

  <Popover label={t("Display")} iconName="sliders-horizontal" active={layoutChanged}>
    <div class="field">
      <label for={`${uid}-lanes`}>{t("Swimlanes")}</label>
      <select
        id={`${uid}-lanes`}
        class="dropdown"
        value={filter.laneBy ?? ""}
        onchange={(event) => change({ laneBy: (event.currentTarget.value || null) as GroupBy | null })}
      >
        <option value="">{t("None")}</option>
        {#each GROUPINGS as [value, name] (value)}
          <option {value} disabled={value === filter.groupBy}>{name}</option>
        {/each}
      </select>
    </div>
    <div class="field">
      <label for={`${uid}-sort`}>{t("Sort cards by")}</label>
      <select
        id={`${uid}-sort`}
        class="dropdown"
        value={filter.sort}
        onchange={(event) => change({ sort: event.currentTarget.value as SortBy })}
      >
        {#each SORTS as [value, name] (value)}<option {value}>{name}</option>{/each}
      </select>
    </div>
    {#if byTag}
      <TagPicker
        label={t("Tags to group by")}
        empty={t("Every tag")}
        value={filter.tagColumns}
        options={tags}
        onchange={(tagColumns) => change({ tagColumns })}
      />
    {/if}
    {@render toggle(t("Subtasks as cards"), filter.allLevels, (allLevels) => change({ allLevels }))}
  </Popover>

  <button type="button" class="plain" aria-haspopup="menu" onclick={showPresets}>
    <span class="icon" {@attach icon("bookmark")}></span>{t("Presets")}
  </button>

  <input
    type="search"
    placeholder={t("Search cards")}
    value={filter.search}
    oninput={(event) => change({ search: event.currentTarget.value })}
  />
  {#if isFiltered(filter)}
    <button type="button" class="plain" onclick={() => change(withoutFilters(filter))}>{t("Clear filters")}</button>
  {/if}
  <button
    type="button"
    class="clickable-icon refresh"
    aria-label={t("Refresh")}
    onclick={() => void ui.actions.refresh()}
    {@attach icon("refresh-cw")}
  ></button>
  <button
    type="button"
    class="clickable-icon undo"
    aria-label={t("Undo last planner edit")}
    onclick={() => void ui.actions.undo()}
    {@attach icon("undo-2")}
  ></button>
</div>

<style>
  .toolbar {
    position: relative;
    z-index: 3;
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--size-4-1);
    padding: var(--size-4-2) var(--size-4-3);
    border-bottom: 1px solid var(--background-modifier-border);
  }
  .group {
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
    margin-inline-end: var(--size-4-1);
  }
  .group label,
  .field label {
    color: var(--text-muted);
  }
  select,
  input[type="search"] {
    font-size: inherit;
  }
  input[type="search"] {
    flex: 0 1 180px;
    margin-inline-start: var(--size-4-1);
    min-width: 110px;
    height: var(--input-height);
  }
  .plain {
    gap: var(--size-4-1);
    background: none;
    box-shadow: none;
    color: var(--text-muted);
    font-size: inherit;
  }
  .plain:hover {
    background: var(--background-modifier-hover);
    color: var(--text-normal);
  }
  .icon {
    display: flex;
    --icon-size: 15px;
  }
  .refresh {
    margin-inline-start: auto;
  }
  .field {
    margin-bottom: var(--size-4-3);
  }
  .field label {
    display: block;
    margin-bottom: var(--size-4-1);
  }
  .field select {
    width: 100%;
  }
  .check {
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
    min-width: 0;
    padding: var(--size-4-1) 0;
  }
  .check input {
    flex: none;
    margin: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    margin: 0;
  }
  /* In a narrow pane only screen readers get the label: the value says enough. */
  @container (max-width: 500px) {
    .group label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    input[type="search"] {
      flex: 1 1 110px;
    }
  }
  :global(.board.touch) :is(select, input[type="search"], .plain, .undo, .refresh, .check) {
    min-height: 40px;
  }
</style>
