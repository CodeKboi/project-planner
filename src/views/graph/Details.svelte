<!-- One task beside the graph. Every change is written at once; typed text when the field is left or on Enter. -->
<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { t } from "../../lib/i18n";
  import { effectiveBlockers } from "../../lib/tree";
  import type { FieldEdits, FieldKey, Priority, Project, Status, TaskNode } from "../../lib/types";
  import { splitNames } from "../../ui/EditTaskModal";
  import { unreadable as unreadableIn } from "../../lib/parser";
  import { DATE_LIMITS } from "../../ui/prompts";
  import StatusBox from "../board/StatusBox.svelte";
  import { icon, isClosed, PRIORITIES, STATUSES } from "../board/ui";
  import { plainTitle } from "./label";
  import Mark from "./Mark.svelte";
  import type { GraphUi } from "./ui";

  interface Props {
    ui: GraphUi;
    project: Project;
    node: TaskNode;
    /** uid of the task. The panel is drawn anew for another one. */
    id: string;
    close: () => void;
  }
  const { ui, project, node, id, close }: Props = $props();
  const { actions, run } = untrack(() => ui);
  /** Kept, because what was typed is still saved after another project was chosen. */
  const task = untrack(() => ({ path: project.path, id }));
  const uid = $props.id();

  const DATES = [
    ["start", t("Start")],
    ["end", t("End")],
    ["due", t("Due")],
    ["scheduled", t("Scheduled")],
  ] as const;
  type Field = "title" | (typeof DATES)[number][0] | "progress" | "people" | "hours";

  const parsed = $derived(node.task.parsed);
  const fields = $derived(parsed.fields);
  const rollup = $derived(node.rollup);
  const warnings = $derived(project.tree.warnings.filter(({ line }) => line === node.task.line));
  const subProject = $derived(project.subProjects.get(node.task.line));
  const subProjectId = $derived(subProject === undefined ? undefined : actions.planner.store.getProject(subProject)?.meta.id);
  const inherited = $derived(effectiveBlockers(node).filter((other) => !node.blockers.includes(other)));
  const missing = $derived((fields.dependsOn ?? []).filter((other) => !project.tree.byId.has(other)));
  const names = $derived.by(() => {
    const typed = splitNames(shown("people").split(",").slice(0, -1).join(","));
    const all = new Set(project.note.tasks.flatMap((other) => other.parsed.fields.people ?? []));
    // The browser replaces the whole value, so each option repeats the names typed before it.
    return [...all].filter((name) => !typed.includes(name)).map((name) => [...typed, name].join(", "));
  });

  /* ---------- typing ---------- */

  interface Draft {
    text: string;
    /** What the note said when the typing started. */
    was: string;
    problem: string;
  }
  let drafts = $state<Partial<Record<Field, Draft>>>({});
  /** Dates that are being typed, which pass through other valid dates on the way. */
  let typing = false;
  let root: HTMLElement;
  let titleInput = $state<HTMLTextAreaElement>();
  let subtask = $state("");
  let subtaskInput: HTMLInputElement;

  const inNote = $derived<Record<Field, string>>({
    title: parsed.title,
    start: fields.start ?? "",
    end: fields.end ?? "",
    due: fields.due ?? "",
    scheduled: fields.scheduled ?? "",
    progress: fields.progress?.toString() ?? "",
    people: (fields.people ?? []).join(", "),
    hours: fields.hours?.toString() ?? "",
  });
  /** Same, for when a field is left because the panel goes away, and nothing can be derived any more. */
  let noted = untrack(() => inNote);
  $effect.pre(() => {
    noted = inNote;
  });
  const shown = (key: Field): string => drafts[key]?.text ?? inNote[key];

  function type(key: Field, text: string, problem = ""): void {
    drafts[key] = { text, was: drafts[key]?.was ?? noted[key], problem };
  }
  const discard = (key: Field) => delete drafts[key];

  function save(key: Field, text: string): Promise<boolean> {
    if (key === "title") return run(task.path, task.id, (now) => actions.setText(task.path, now, text));
    if (key === "people") {
      const people = splitNames(text);
      return setFields({ people: people.length ? people : null });
    }
    const value = key === "progress" || key === "hours" ? Number(text) : text;
    return setFields({ [key]: text ? value : null });
  }

  const tidy = (key: Field, text: string) => (key === "title" ? text.replace(/\s+/g, " ") : text).trim();
  async function commit(key: Field): Promise<void> {
    const draft = drafts[key];
    if (!draft || (draft.problem && draft.problem !== UNSAVED)) return;
    const text = tidy(key, draft.text);
    if (text === draft.was || text === noted[key]) return void discard(key);
    if (key === "title" && !text) {
      draft.problem = t("Enter some text for the task.");
      return;
    }
    const saved = await save(key, text);
    // Typing may have gone on in the meantime.
    const after = drafts[key];
    if (after?.text !== draft.text) {
      if (after && saved) after.was = text;
    } else if (saved || normal(key, text) === normal(key, noted[key])) discard(key);
    else after.problem = UNSAVED;
  }
  const UNSAVED = t("Not saved. Press Enter to try again, or Escape to go back to what the note says.");
  const normal = (key: Field, text: string) => (key === "people" ? splitNames(text).join() : text);

  function onFieldKey(event: KeyboardEvent, key: Field): void {
    typing = true;
    const input = event.currentTarget as HTMLInputElement;
    if (event.key === "Enter" || event.key === "Escape") checkDate(input, key);
    if (event.key === "Enter" && !event.isComposing) void commit(key);
    else if (event.key === "Escape" && drafts[key]) {
      discard(key);
      // A half-typed date reads as empty, so it wouldn't be replaced by itself.
      input.value = noted[key];
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  /** A date with only some of its parts filled in reads as empty, and typing it isn't reported. A year is out of range until all of it is typed. */
  function checkDate({ value, validity }: HTMLInputElement, key: Field, whole = true): void {
    if (key === "hours") return;
    if (validity.badInput) type(key, value, t("This date isn’t complete, so it isn’t saved."));
    else if (whole && drafts[key] && (validity.rangeUnderflow || validity.rangeOverflow)) type(key, value, t("The year isn’t between 1900 and 9999, so the date isn’t saved."));
  }
  function onDate(event: Event & { currentTarget: HTMLInputElement }, key: (typeof DATES)[number][0]): void {
    type(key, event.currentTarget.value);
    checkDate(event.currentTarget, key, false);
    if (!typing) void commit(key);
  }
  function onHours(event: Event & { currentTarget: HTMLInputElement }): void {
    const { value, validity } = event.currentTarget;
    type("hours", value, validity.valid ? "" : t("Enter a number of 0 or more."));
  }

  /* The arrow keys report every step as a change, so those wait until the keys have rested. */
  let sliding = 0;
  function saveProgress(): void {
    window.clearTimeout(sliding);
    void commit("progress");
  }
  function onSlider(): void {
    window.clearTimeout(sliding);
    if (typing) sliding = window.setTimeout(saveProgress, 700);
    else saveProgress();
  }

  onDestroy(() => {
    window.clearTimeout(sliding);
    for (const [key, { text, was, problem }] of Object.entries(drafts) as [Field, Draft][]) {
      const value = tidy(key, text);
      if (!problem && value !== was && (value || key !== "title")) void save(key, value);
    }
    drafts = {};
  });

  $effect(() => {
    void shown("title");
    if (!titleInput) return;
    titleInput.setCssProps({ height: "0" });
    titleInput.setCssProps({ height: `${titleInput.scrollHeight + 2}px` });
  });

  /* ---------- the rest ---------- */

  const tickOf = (other: TaskNode): Status => (isClosed(other.task.parsed.status) ? "todo" : "done");
  const setStatus = (other: string, next: (now: TaskNode) => Status) =>
    run(task.path, other, (now) => actions.setStatus(task.path, now, next(now)));
  const setFields = (edits: FieldEdits) => run(task.path, task.id, (now) => actions.setFields(task.path, now, edits));

  /** Puts a menu back to what the note says if the edit was refused. */
  async function choose(select: HTMLSelectElement, work: () => Promise<boolean>, value: () => string): Promise<void> {
    await work();
    await tick();
    select.value = value();
  }

  async function removeBlocker(other: string): Promise<void> {
    await run(task.path, task.id, (now) => actions.removeDependency(task.path, now, other));
    await tick();
    // The button that was pressed is gone.
    if (root.isConnected && root.doc.activeElement === root.doc.body) addBlocker.focus();
  }
  let addBlocker: HTMLButtonElement;

  async function addSubtask(): Promise<void> {
    const text = subtask.trim();
    if (!text) return;
    subtask = "";
    const added = await run(task.path, task.id, (now) => actions.addSubtask(task.path, now, text));
    if (!added && !subtask) subtask = text;
  }

  const unreadable = (key: FieldKey): string | undefined => unreadableIn(parsed, key);

  export function focus(): void {
    root.focus();
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }
</script>

{#snippet hint(key: FieldKey)}
  {const raw = $derived(unreadable(key))}
  {#if raw !== undefined}
    <p class="hint error">{t("The note says “{text}”, which can’t be read. It stays as it is unless you change this field.", { text: raw })}</p>
  {/if}
{/snippet}
{#snippet problem(key: Field)}
  {#if drafts[key]?.problem}<p class="hint error" role="alert">{drafts[key]?.problem}</p>{/if}
{/snippet}
{#snippet link(other: TaskNode)}
  {const { status, title } = $derived(other.task.parsed)}
  <button type="button" class="link" onclick={() => ui.show(other)}>
    <Mark state={ui.stateOf(other)} inProgress={status === "in-progress"} />
    <span class={["name", { closed: isClosed(status) }]}>{plainTitle(title)}</span>
  </button>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="details" aria-label={t("Details of {task}", { task: plainTitle(parsed.title) })} tabindex="-1" bind:this={root} onkeydown={onKey}>
  <header>
    <span class="title-box"><StatusBox {node} labelledby={`${uid}-title`} onclick={() => void setStatus(id, tickOf)} /></span>
    <textarea
      id={`${uid}-title`}
      class="title"
      rows="1"
      aria-label={t("Title")}
      value={shown("title")}
      bind:this={titleInput}
      oninput={(event) => type("title", event.currentTarget.value)}
      onkeydown={(event) => {
        if (event.key === "Enter" && !drafts.title) event.preventDefault();
        else onFieldKey(event, "title");
      }}
      onblur={() => void commit("title")}
    ></textarea>
    <button
      type="button"
      class={["clickable-icon", "star", { on: fields.starred }]}
      aria-label={t("Starred")}
      aria-pressed={fields.starred ?? false}
      onclick={() => void run(task.path, id, (now) => actions.setFields(task.path, now, { starred: now.task.parsed.fields.starred ? null : true }))}
      {@attach icon("star")}
    ></button>
    <button type="button" class="clickable-icon" aria-label={t("Close details")} onclick={close} {@attach icon("x")}></button>
  </header>
  {@render problem("title")}
  {#if !parsed.title}<p class="hint">{t("This task has no text yet.")}</p>{/if}

  {#if warnings.length}
    <ul class="warnings" aria-label={t("Warnings")}>
      {#each warnings as warning, i (i)}<li>{warning.message}</li>{/each}
    </ul>
  {/if}

  <div class="grid">
    <div>
      <label for={`${uid}-status`}>{t("Status")}</label>
      <select
        id={`${uid}-status`}
        class="dropdown"
        value={parsed.status}
        onchange={({ currentTarget }) => {
          const next = currentTarget.value as Status;
          void choose(currentTarget, () => setStatus(id, () => next), () => parsed.status);
        }}
      >
        {#each STATUSES as [value, name] (value)}<option {value}>{name}</option>{/each}
      </select>
    </div>
    <div>
      <label for={`${uid}-priority`}>{t("Priority")}</label>
      <select
        id={`${uid}-priority`}
        class="dropdown"
        value={fields.priority ?? ""}
        onchange={({ currentTarget }) => {
          const priority = (currentTarget.value || null) as Priority | null;
          void choose(currentTarget, () => setFields({ priority }), () => fields.priority ?? "");
        }}
      >
        <option value="">{t("None")}</option>
        {#each Object.entries(PRIORITIES) as [value, { label }] (value)}<option {value}>{label}</option>{/each}
      </select>
      {@render hint("priority")}
    </div>
    {#each DATES as [key, name] (key)}
      <div>
        <label for={`${uid}-${key}`}>{name}</label>
        <input
          id={`${uid}-${key}`}
          type="date"
          {...DATE_LIMITS}
          value={shown(key)}
          onfocus={() => (typing = false)}
          onpointerdown={() => (typing = false)}
          onkeydown={(event) => onFieldKey(event, key)}
          oninput={(event) => onDate(event, key)}
          onblur={(event) => {
            checkDate(event.currentTarget, key);
            void commit(key);
          }}
        />
        {@render problem(key)}
        {@render hint(key)}
      </div>
    {/each}
  </div>
  {#if inNote.start && inNote.end && inNote.end < inNote.start}
    <p class="hint warning">{t("The end date is before the start date.")}</p>
  {/if}
  {#if rollup.datesRolledUp}
    {const { start = "", end = "" } = $derived(rollup)}
    <p class="hint">
      {#if !end}{t("Dates from subtasks: {start} to no end", { start })}
      {:else if !start}{t("Dates from subtasks: no start to {end}", { end })}
      {:else}{t("Dates from subtasks: {start} to {end}", { start, end })}{/if}
    </p>
  {/if}

  <div class="field">
    <label for={`${uid}-progress`}>{t("Progress")}</label>
    <div class="row">
      <input
        id={`${uid}-progress`}
        type="range"
        class={["slider", { unset: !shown("progress") }]}
        style:--filled={`${shown("progress") || 0}%`}
        min="0"
        max="100"
        step="1"
        value={shown("progress") || "0"}
        aria-valuetext={shown("progress") ? `${shown("progress")}%` : t("Not set")}
        onpointerdown={() => (typing = false)}
        onkeydown={(event) => onFieldKey(event, "progress")}
        oninput={(event) => type("progress", event.currentTarget.value)}
        onchange={onSlider}
        onblur={saveProgress}
      />
      <span class="value">{shown("progress") ? `${shown("progress")}%` : t("Not set")}</span>
      {#if inNote.progress}
        <button type="button" class="clickable-icon" aria-label={t("Clear progress")} onclick={() => void setFields({ progress: null })} {@attach icon("x")}></button>
      {/if}
    </div>
    {#if rollup.progressRolledUp && rollup.progress !== undefined}
      <p class="hint">{t("Rolled up from subtasks: {percent}%", { percent: Math.round(rollup.progress) })}</p>
    {/if}
    {@render problem("progress")}
    {@render hint("progress")}
  </div>

  <div class="grid people">
    <div>
      <label for={`${uid}-people`}>{t("People")}</label>
      <input
        id={`${uid}-people`}
        type="text"
        placeholder={t("Ravi, Ana")}
        autocomplete="off"
        list={`${uid}-names`}
        value={shown("people")}
        onkeydown={(event) => onFieldKey(event, "people")}
        oninput={(event) => type("people", event.currentTarget.value)}
        onblur={() => void commit("people")}
      />
      <datalist id={`${uid}-names`}>{#each names as value (value)}<option {value}></option>{/each}</datalist>
      {@render problem("people")}
      {@render hint("people")}
    </div>
    <div>
      <label for={`${uid}-hours`}>{t("Hours")}</label>
      <input
        id={`${uid}-hours`}
        type="number"
        inputmode="decimal"
        min="0"
        step="any"
        value={shown("hours")}
        onkeydown={(event) => onFieldKey(event, "hours")}
        oninput={onHours}
        onblur={() => void commit("hours")}
      />
      {@render problem("hours")}
      {@render hint("hours")}
    </div>
  </div>

  <div class="field" role="group" aria-labelledby={`${uid}-blockers`}>
    <h4 id={`${uid}-blockers`}>{t("Waits on")}</h4>
    <ul>
      {#each node.blockers as other (ui.uid(other))}
        {const blocker = $derived(other.task.parsed.fields.id)}
        <li>
          {@render link(other)}
          {#if blocker !== undefined}
            <button
              type="button"
              class="clickable-icon"
              aria-label={t("Stop waiting on {task}", { task: plainTitle(other.task.parsed.title) })}
              onclick={() => void removeBlocker(blocker)}
              {@attach icon("x")}
            ></button>
          {/if}
        </li>
      {/each}
      {#each missing as other (other)}
        <li>
          <span class="name missing">{t("{id} (not in this note)", { id: other })}</span>
          <button type="button" class="clickable-icon" aria-label={t("Stop waiting on {task}", { task: other })} onclick={() => void removeBlocker(other)} {@attach icon("x")}></button>
        </li>
      {/each}
      {#each inherited as other (ui.uid(other))}
        <li>{@render link(other)}<span class="hint">{t("through parent")}</span></li>
      {/each}
    </ul>
    {@render hint("dependsOn")}
    <button type="button" class="add" bind:this={addBlocker} onclick={() => void run(task.path, id, (now) => actions.pickDependency(task.path, now))}>
      <span class="icon" {@attach icon("plus")}></span>{t("Add a task to wait for")}
    </button>
  </div>

  {#if node.dependents.length}
    <div class="field" role="group" aria-labelledby={`${uid}-dependents`}>
      <h4 id={`${uid}-dependents`}>{t("Waiting on this")}</h4>
      <ul>
        {#each node.dependents as other (ui.uid(other))}<li>{@render link(other)}</li>{/each}
      </ul>
    </div>
  {/if}

  <div class="field" role="group" aria-labelledby={`${uid}-subtasks`}>
    <h4 id={`${uid}-subtasks`}>{t("Subtasks")}{#if rollup.childTotal}<span class="hint">{rollup.childDone}/{rollup.childTotal}</span>{/if}</h4>
    <ul>
      {#each node.children as child (ui.uid(child))}
        {const childId = $derived(ui.uid(child))}
        {const { title, status } = $derived(child.task.parsed)}
        <li>
          <StatusBox node={child} labelledby={`${uid}-${childId}`} onclick={() => void setStatus(childId, tickOf)} />
          <button type="button" class="link" id={`${uid}-${childId}`} onclick={() => ui.show(child)}>
            <span class={["name", { closed: isClosed(status) }]}>{plainTitle(title)}</span>
          </button>
          {#if child.children.length}<span class="hint">{child.rollup.childDone}/{child.rollup.childTotal}</span>{/if}
        </li>
      {/each}
    </ul>
    <input
      type="text"
      placeholder={t("Add subtask")}
      aria-label={t("Add subtask")}
      enterkeyhint="done"
      bind:this={subtaskInput}
      bind:value={subtask}
      onkeydown={(event) => {
        if (event.key === "Enter" && !event.isComposing) void addSubtask();
        else if (event.key === "Escape" && subtask) subtask = "";
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  </div>

  <footer>
    <button type="button" onclick={() => void run(task.path, id, async (now) => (actions.edit(task.path, now), true))}>{t("Edit all fields")}</button>
    <button type="button" onclick={() => void run(task.path, id, async (now) => (await actions.jump(task.path, now), true))}>{t("Show in note")}</button>
    <button type="button" onclick={() => void run(task.path, id, async (now) => (await actions.companion(task.path, now), true))}>
      {actions.companionOf(project.path, node) ? t("Open companion note") : t("Create companion note")}
    </button>
    {#if subProjectId !== undefined}
      <button type="button" onclick={() => ui.showProject(subProjectId)}>{t("Open sub-project graph")}</button>
    {/if}
  </footer>
</section>

<style>
  .details {
    flex: none;
    box-sizing: border-box;
    width: 320px;
    max-width: 50%;
    overflow: hidden auto;
    padding: var(--size-4-3);
    border-inline-start: 1px solid var(--background-modifier-border);
    background: var(--background-secondary);
    outline: none;
    overscroll-behavior: contain;
  }
  :global(.is-phone) .details {
    padding-bottom: calc(var(--size-4-3) + var(--navbar-height, 0px) + var(--navbar-bottom-offset, 0px));
  }
  .details:focus-visible {
    box-shadow: inset 0 0 0 2px var(--background-modifier-border-focus);
  }
  header {
    display: flex;
    align-items: flex-start;
    gap: var(--size-2-2);
    margin-bottom: var(--size-4-2);
  }
  .title-box {
    display: flex;
    padding-top: 6px;
  }
  .title {
    flex: 1;
    min-width: 0;
    min-height: 0;
    padding: 3px var(--size-2-2);
    border-color: transparent;
    background: none;
    font-size: var(--font-ui-medium);
    font-weight: var(--font-semibold);
    line-height: var(--line-height-tight);
    overflow: hidden;
    resize: none;
  }
  .title:hover {
    background: var(--background-modifier-hover);
  }
  .title:focus {
    border-color: var(--background-modifier-border-focus);
    background: var(--background-modifier-form-field);
  }
  .star.on {
    color: var(--color-yellow);
  }
  .star.on :global(svg) {
    fill: currentColor;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--size-4-2) var(--size-4-3);
    margin-bottom: var(--size-4-2);
  }
  .grid.people {
    grid-template-columns: 2fr 1fr;
  }
  .grid > div {
    min-width: 0;
  }
  label,
  h4 {
    display: block;
    margin: 0 0 var(--size-2-1);
    color: var(--text-muted);
    font-size: var(--font-ui-smaller);
    font-weight: var(--font-medium);
  }
  h4 .hint {
    margin-inline-start: var(--size-4-1);
  }
  select,
  input:is([type="text"], [type="number"], [type="date"]) {
    box-sizing: border-box;
    width: 100%;
    font-size: inherit;
  }
  .field {
    margin-bottom: var(--size-4-3);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
    min-height: 26px;
  }
  .slider::-webkit-slider-runnable-track {
    background: linear-gradient(to right, var(--interactive-accent) var(--filled), var(--background-modifier-border) var(--filled));
  }
  .slider {
    flex: 1;
    min-width: 0;
  }
  .slider.unset {
    opacity: 0.5;
  }
  .value {
    min-width: 3.5em;
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  ul {
    margin: 0 0 var(--size-2-2);
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--size-2-2);
    margin: 0;
  }
  .link {
    flex: 1;
    justify-content: flex-start;
    gap: var(--size-4-2);
    min-width: 0;
    height: auto;
    min-height: 26px;
    padding: 3px var(--size-2-2);
    background: none;
    box-shadow: none;
    font-size: inherit;
    line-height: var(--line-height-tight);
    text-align: start;
    white-space: normal;
  }
  .link:hover {
    background: var(--background-modifier-hover);
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .closed,
  .missing {
    color: var(--text-faint);
  }
  .closed {
    text-decoration: line-through;
  }
  .add {
    gap: var(--size-4-1);
    padding: 0 var(--size-2-2);
    background: none;
    box-shadow: none;
    color: var(--text-muted);
    font-size: inherit;
  }
  .add:hover {
    background: var(--background-modifier-hover);
    color: var(--text-normal);
  }
  .icon {
    display: flex;
    --icon-size: 14px;
  }
  .hint {
    flex: none;
    margin: var(--size-2-1) 0 var(--size-4-2);
    color: var(--text-faint);
    font-size: var(--font-ui-smaller);
    font-weight: var(--font-normal);
  }
  li .hint,
  h4 .hint {
    margin-block: 0;
  }
  .hint.warning {
    color: var(--text-warning);
  }
  .hint.error {
    color: var(--text-error);
  }
  .warnings {
    margin-bottom: var(--size-4-3);
    padding: var(--size-4-2);
    border-radius: var(--radius-s);
    background: rgba(var(--color-orange-rgb), 0.12);
    font-size: var(--font-ui-smaller);
  }
  footer {
    display: flex;
    flex-wrap: wrap;
    gap: var(--size-4-2);
  }
  footer button {
    font-size: inherit;
  }
  @container (max-width: 600px) {
    .details {
      width: auto;
      max-width: none;
      height: 48%;
      border-inline-start: none;
      border-top: 1px solid var(--background-modifier-border);
    }
  }
  :global(.graph.touch) .details :is(select, input:not([type="checkbox"], [type="range"]), .link, .add, .clickable-icon, footer button) {
    min-height: 40px;
  }
</style>
