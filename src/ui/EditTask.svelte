<script lang="ts">
  import { Notice, setIcon } from "obsidian";
  import { onMount, tick, untrack } from "svelte";
  import { t } from "../lib/i18n";
  import type { DateField, FieldKey, Intent, Priority, Status, TaskNode } from "../lib/types";
  import {
    candidates,
    countOpen,
    draftOf,
    linkKey,
    linkTo,
    planEdit,
    rebase,
    splitNames,
    type TaskLink,
    type TaskSession,
  } from "./EditTaskModal";
  import { unreadable as unreadableIn } from "../lib/parser";
  import { completes } from "../writer/apply";
  import { confirmChildren, DATE_LIMITS, pickOption } from "./prompts";

  interface Row {
    node: TaskNode;
    depth: number;
    /** Attached with a parent link instead of by nesting. */
    linked: boolean;
    first: boolean;
    last: boolean;
  }
  type Action = "tick" | "up" | "down" | "indent" | "outdent";

  const STATUSES: [Status, string][] = [
    ["todo", t("To do")],
    ["in-progress", t("In progress")],
    ["done", t("Done")],
    ["cancelled", t("Cancelled")],
  ];
  const statusName = (status: Status) => STATUSES.find(([key]) => key === status)?.[1] ?? status;
  const PRIORITIES: [Priority | "", string][] = [
    ["", t("None")],
    ["highest", t("Highest")],
    ["high", t("High")],
    ["medium", t("Medium")],
    ["low", t("Low")],
    ["lowest", t("Lowest")],
  ];
  const DATES = [
    ["start", t("Start")],
    ["end", t("End")],
    ["due", t("Due")],
    ["scheduled", t("Scheduled")],
  ] as const;
  const STAMPS: [DateField, string][] = [
    ["created", t("Created")],
    ["done", t("Done")],
    ["cancelled", t("Cancelled")],
  ];

  const { session, close }: { session: TaskSession; close: () => void } = $props();
  const uid = $props.id();

  let view = $state.raw(untrack(() => ({ node: session.node, project: session.project })));
  let base = $state.raw(untrack(() => draftOf(session.node)));
  let draft = $state(untrack(() => draftOf(session.node)));
  let tab = $state<"details" | "subtasks">("details");
  let busy = $state(false);
  let textError = $state("");
  let newSubtask = $state("");
  let current = $state(0);
  let root: HTMLElement;
  let form: HTMLFormElement;
  let textInput: HTMLTextAreaElement;
  let list = $state<HTMLUListElement>();
  let addInput = $state<HTMLInputElement>();
  let closed = false;

  const parsed = $derived(view.node.task.parsed);
  const rollup = $derived(view.node.rollup);
  const warnings = $derived(view.project.tree.warnings.filter((w) => w.line === view.node.task.line));
  const nestedIn = $derived(
    view.node.task.nestedUnder === null ? undefined : view.project.tree.byLine.get(view.node.task.nestedUnder),
  );
  const rows = $derived(listRows(view.node));
  /** A datalist replaces the whole value, so each option repeats the names typed before it. */
  const peopleOptions = $derived.by(() => {
    const typed = draft.people.split(",").slice(0, -1).join(",");
    const used = splitNames(typed);
    const names = new Set(view.project.note.tasks.flatMap((t) => t.parsed.fields.people ?? []));
    return [...names]
      .filter((name) => !used.includes(name))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => [...used, name].join(", "));
  });

  onMount(() => {
    const unsubscribe = session.api.store.subscribe((path) => {
      if (path === session.path) refresh();
    });
    return () => {
      closed = true;
      unsubscribe();
    };
  });

  function listRows(parent: TaskNode, depth = 0): Row[] {
    const isLinked = (node: TaskNode) => node.task.nestedUnder !== parent.task.line;
    const nested = parent.children.filter((node) => !isLinked(node));
    return parent.children.flatMap((node) => [
      { node, depth, linked: isLinked(node), first: node === nested[0], last: node === nested.at(-1) },
      ...listRows(node, depth + 1),
    ]);
  }

  function refresh(): void {
    if (closed) return;
    if (!session.refresh()) {
      closed = true;
      new Notice(t("This task is no longer in the note, so its window was closed."));
      close();
      return;
    }
    const next = draftOf(session.node);
    draft = rebase(base, $state.snapshot(draft), next, session.project, session.node.task.parsed.invalid);
    base = next;
    view = { node: session.node, project: session.project };
  }

  /** One edit at a time: everything is disabled until `work` is done. */
  async function run(work: () => Promise<void>): Promise<void> {
    if (busy || closed) return;
    busy = true;
    try {
      await work();
    } finally {
      busy = false;
      await tick();
    }
  }
  const send = (intent: Intent, step?: symbol): Promise<boolean> => session.send(intent, refresh, step);

  /** Undefined if cancelled, else whether open subtasks are completed too. */
  async function askChildren(node: TaskNode): Promise<boolean | undefined> {
    const open = countOpen(node);
    if (!open) return false;
    const answer = await confirmChildren(session.app, open);
    return answer === "cancel" ? undefined : answer === "all";
  }

  /* ---------- details ---------- */

  async function save(): Promise<void> {
    if (busy) return;
    textError = !draft.text.trim() && parsed.title ? t("Enter some text for the task.") : "";
    // Also catches half-typed dates, whose value reads as empty.
    if (textError || !form.checkValidity()) {
      tab = "details";
      await tick();
      if (textError) textInput.focus();
      else form.reportValidity();
      return;
    }
    await run(async () => {
      const step = Symbol("save");
      const plan = planEdit(base, $state.snapshot(draft));
      const known = new Set(base.dependsOn.map(linkKey));
      const chosen = [...draft.dependsOn.filter((link) => !known.has(linkKey(link))), draft.parent ?? []].flat();
      const gone = chosen.find((link) => linkKey(link) !== (base.parent && linkKey(base.parent)) && !session.find(link));
      if (gone) {
        new Notice(t("“{task}” is no longer in this note. Choose another task.", { task: gone.title || (gone.id ?? "") }));
        return;
      }
      if (plan.edit) {
        const done = plan.edit.status === "done" || (!plan.edit.status && completes(session.node.task.parsed, plan.edit.fields));
        const completeChildren = done ? await askChildren(session.node) : false;
        if (completeChildren === undefined || closed) return;
        const extra = completeChildren ? { completeChildren } : {};
        if (!(await send({ type: "edit", task: session.ref(), ...plan.edit, ...extra }, step))) return;
      }
      for (const link of plan.dependencies) {
        const on = session.find(link);
        if (closed || !on) return;
        if (!(await send({ type: "addDependency", task: session.ref(), on: session.ref(on) }, step))) return;
      }
      if (plan.parent) {
        const parent = session.find(plan.parent);
        if (closed || !parent) return;
        if (!(await send({ type: "setParent", task: session.ref(), parent: session.ref(parent) }, step))) return;
      }
      if (!closed) close();
    });
  }

  async function pick(as: "blocker" | "parent", placeholder: string): Promise<TaskLink | undefined> {
    const taken = new Set((as === "parent" ? [draft.parent ?? []].flat() : draft.dependsOn).map(linkKey));
    const items = candidates(session.project, session.node, as)
      .map((node) => ({ node, value: linkTo(node) }))
      .filter(({ value }) => !taken.has(linkKey(value)))
      .map(({ node, value }) => ({
        value,
        label: [value.title || t("Untitled task"), node.task.section, statusName(node.task.parsed.status)]
          .filter(Boolean)
          .join(" · "),
      }));
    return pickOption(session.app, items, placeholder);
  }
  async function pickParent(): Promise<void> {
    const link = await pick("parent", t("Search for a parent task"));
    if (link) draft.parent = link;
  }
  async function pickDependency(): Promise<void> {
    const link = await pick("blocker", t("Search for a task to wait for"));
    if (link && !draft.dependsOn.some((d) => linkKey(d) === linkKey(link))) draft.dependsOn.push(link);
  }
  function linkName(link: TaskLink): string {
    const node = link.id ? view.project.tree.byId.get(link.id) : undefined;
    if (link.id && !node) return t("{id} (not in this note)", { id: link.id });
    return (node?.task.parsed.title ?? link.title) || link.id || t("Untitled task");
  }

  function subtaskDates(start = "", end = ""): string {
    if (!start) return t("Dates from subtasks: no start to {end}", { end });
    return end ? t("Dates from subtasks: {start} to {end}", { start, end }) : t("Dates from subtasks: {start} to no end", { start });
  }

  /** What an unreadable field says in the note, or undefined if the field is fine. */
  const unreadable = (key: FieldKey): string | undefined => unreadableIn(parsed, key);

  /* ---------- subtasks ---------- */

  async function act(row: Row, action: Action, fromButton = false): Promise<void> {
    const { node, linked, first, last } = row;
    const allowed = { tick: true, up: !linked && !first, down: !linked && !last, indent: !linked && !first, outdent: true };
    if (!allowed[action]) return;
    const link = linkTo(node);
    await run(async () => {
      let completeChildren: boolean | undefined = false;
      const ticking = action === "tick" && node.task.parsed.status !== "done";
      if (ticking) completeChildren = await askChildren(node);
      const now = session.find(link);
      if (completeChildren === undefined || closed) return;
      if (!now) {
        new Notice(t("That subtask has changed in the note. Try again."));
        return;
      }
      const task = session.ref(now);
      if (action === "tick") {
        const extra = completeChildren ? { completeChildren } : {};
        await send({ type: "setStatus", task, status: ticking ? "done" : "todo", ...extra });
      } else if (action === "up" || action === "down") await send({ type: "reorder", task, direction: action });
      else if (action === "outdent" && linked) await send({ type: "setParent", task, parent: null });
      else await send({ type: action, task });
    });
    if (closed) return;
    // The edit moved or re-rendered the row and disabling the controls dropped focus, so give it back.
    let index = rows.findIndex((r) => r.node === session.find(link));
    if (index < 0) index = nearestTitled(link);
    focusRow(index < 0 ? Math.min(current, rows.length - 1) : index, fromButton ? action : undefined);
  }
  /** After an indent or outdent both the text and the line can differ, which leaves only the title. */
  function nearestTitled(link: TaskLink): number {
    const distance = (row: Row) => Math.abs(row.node.task.line - link.line);
    const same = rows.filter((r) => r.node.task.parsed.title === link.title).sort((a, b) => distance(a) - distance(b));
    return same[0] ? rows.indexOf(same[0]) : -1;
  }

  function focusRow(index: number, action?: Action): void {
    const row = list?.querySelectorAll<HTMLElement>("li")[index];
    if (!row) {
      if (index >= rows.length || !rows.length) addInput?.focus();
      else root.querySelector<HTMLElement>('[data-tab="subtasks"]')?.focus();
      return;
    }
    current = index;
    const button = action && row.querySelector<HTMLButtonElement>(`[data-action="${action}"]:not(:disabled)`);
    (button || row).focus();
  }

  function onRowKey(event: KeyboardEvent, row: Row, index: number): void {
    // Keys pressed on the buttons inside the row keep their normal meaning.
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey) return;
    const up = event.key === "ArrowUp";
    if (event.key === "Tab" && !event.altKey) void act(row, event.shiftKey ? "outdent" : "indent");
    else if (up || event.key === "ArrowDown") {
      if (event.altKey) void act(row, up ? "up" : "down");
      else focusRow(index + (up ? -1 : 1));
    } else if (event.key === " ") void act(row, "tick");
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  async function addSubtask(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const text = newSubtask.trim();
    if (!text) return;
    await run(async () => {
      if (await send({ type: "addSubtask", parent: session.ref(), task: { text } })) newSubtask = "";
    });
    if (!closed) addInput?.focus();
  }

  const icon = (name: string) => (el: HTMLElement) => setIcon(el, name);
</script>

{#snippet hint(key: FieldKey, removable = true)}
  {const raw = $derived(unreadable(key))}
  {#if raw !== undefined}
    <p class="hint error">
      {#if draft.removed.includes(key)}
        {t("“{value}” will be removed when you save.", { value: raw })}
        <button type="button" onclick={() => (draft.removed = draft.removed.filter((k) => k !== key))}>{t("Keep")}</button>
      {:else}
        {t("The note says “{value}”, which can’t be read. It stays as it is unless you change this field.", { value: raw })}
        {#if removable}
          <button type="button" onclick={() => draft.removed.push(key)}>{t("Remove")}</button>
        {/if}
      {/if}
    </p>
  {/if}
{/snippet}

{#snippet chip(link: TaskLink, label: string, remove: () => void)}
  <span class="chip">
    <span class="chip-text">{linkName(link)}</span>
    <button type="button" class="clickable-icon" aria-label={label} onclick={remove} {@attach icon("x")}></button>
  </span>
{/snippet}

{#snippet control(row: Row, action: Action, name: string, label: string, disabled: boolean)}
  <button
    type="button"
    class="clickable-icon"
    data-action={action}
    aria-label={label}
    {disabled}
    onclick={() => act(row, action, true)}
    {@attach icon(name)}
  ></button>
{/snippet}

<div bind:this={root}>
  {#if warnings.length}
    <ul class="warnings" aria-label={t("Warnings")}>
      {#each warnings as warning, i (i)}<li>{warning.message}</li>{/each}
    </ul>
  {/if}

  <div class="tabs" role="tablist">
    {#each [["details", t("Details")], ["subtasks", t("Subtasks ({done}/{total})", { done: rollup.childDone, total: rollup.childTotal })]] as const as [key, name] (key)}
      <button
        type="button"
        role="tab"
        id={`${uid}-tab-${key}`}
        aria-selected={tab === key}
        aria-controls={`${uid}-${key}`}
        class={{ active: tab === key }}
        data-tab={key}
        onclick={() => (tab = key)}>{name}</button
      >
    {/each}
  </div>

  <div id={`${uid}-details`} role="tabpanel" aria-labelledby={`${uid}-tab-details`} hidden={tab !== "details"}>
    <form
      novalidate
      bind:this={form}
      id={`${uid}-form`}
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={busy}>
        <div class="field">
          <label for={`${uid}-text`}>{t("Text")}</label>
          <textarea
            id={`${uid}-text`}
            rows="2"
            bind:this={textInput}
            bind:value={draft.text}
            aria-invalid={!!textError}
            onkeydown={(event) => {
              // A task is one line, so Enter saves instead of breaking it.
              if (event.key !== "Enter" || event.isComposing) return;
              event.preventDefault();
              void save();
            }}
          ></textarea>
          {#if textError}<p class="hint error" role="alert">{textError}</p>{/if}
        </div>

        <div class="grid">
          <div class="field">
            <label for={`${uid}-status`}>{t("Status")}</label>
            <select id={`${uid}-status`} class="dropdown" bind:value={draft.status}>
              {#each STATUSES as [value, name] (value)}<option {value}>{name}</option>{/each}
            </select>
          </div>
          <div class="field">
            <label for={`${uid}-priority`}>{t("Priority")}</label>
            <select id={`${uid}-priority`} class="dropdown" bind:value={draft.priority}>
              {#each PRIORITIES as [value, name] (value)}<option {value}>{name}</option>{/each}
            </select>
            {@render hint("priority")}
          </div>
          {#each DATES as [key, name] (key)}
            <div class="field">
              <label for={`${uid}-${key}`}>{name}</label>
              <input id={`${uid}-${key}`} type="date" {...DATE_LIMITS} class={{ unreadable: unreadable(key) !== undefined && !draft[key] }} bind:value={draft[key]} />
              {@render hint(key)}
            </div>
          {/each}
        </div>
        {#if draft.start && draft.end && draft.end < draft.start}
          <p class="hint warning">{t("The end date is before the start date.")}</p>
        {/if}
        {#if rollup.datesRolledUp}
          <p class="hint">{subtaskDates(rollup.start, rollup.end)}</p>
        {/if}

        <div class="field">
          <label for={`${uid}-progress`}>{t("Progress")}</label>
          <div class="line">
            <input
              id={`${uid}-progress`}
              type="range"
              class={["slider", { unset: draft.progress === null }]}
              style:--filled={`${draft.progress ?? 0}%`}
              min="0"
              max="100"
              step="1"
              value={draft.progress ?? 0}
              aria-valuetext={draft.progress === null ? t("Not set") : `${draft.progress}%`}
              oninput={(event) => (draft.progress = event.currentTarget.valueAsNumber)}
            />
            <span class="value">{draft.progress === null ? t("Not set") : `${draft.progress}%`}</span>
            <button type="button" onclick={() => (draft.progress = draft.progress === null ? 0 : null)}>
              {draft.progress === null ? t("Set") : t("Clear")}
            </button>
          </div>
          {#if draft.progress === 100 && draft.status !== "done" && base.progress !== 100}
            <p class="hint">{t("Saving marks the task as done.")}</p>
          {/if}
          {#if rollup.progressRolledUp && rollup.progress !== undefined}
            <p class="hint">{t("Rolled up from subtasks: {percent}%", { percent: Math.round(rollup.progress) })}</p>
          {/if}
          {@render hint("progress")}
        </div>

        <div class="field">
          <label for={`${uid}-people`}>{t("People")}</label>
          <input
            id={`${uid}-people`}
            type="text"
            placeholder={t("Ravi, Ana")}
            autocomplete="off"
            list={`${uid}-names`}
            bind:value={draft.people}
          />
          <datalist id={`${uid}-names`}>
            {#each peopleOptions as value (value)}<option {value}></option>{/each}
          </datalist>
          {@render hint("people")}
        </div>

        <div class="grid">
          <div class="field">
            <label for={`${uid}-hours`}>{t("Hours")}</label>
            <input id={`${uid}-hours`} type="number" inputmode="decimal" min="0" step="any" bind:value={draft.hours} />
            {@render hint("hours")}
          </div>
          <div class="field">
            <label for={`${uid}-hours-per-day`}>{t("Hours per day")}</label>
            <input
              id={`${uid}-hours-per-day`}
              type="number"
              inputmode="decimal"
              min="0"
              step="any"
              bind:value={draft.hoursPerDay}
            />
            {@render hint("hoursPerDay")}
          </div>
        </div>

        <div class="field">
          <label class="line check"><input type="checkbox" bind:checked={draft.starred} /> {t("Starred")}</label>
          {@render hint("starred")}
        </div>

        <div class="field" role="group" aria-labelledby={`${uid}-parent`}>
          <span class="name" id={`${uid}-parent`}>{t("Parent")}</span>
          {#if nestedIn}
            <p class="hint">
              {t("Nested under “{task}”. Outdent the task to change its parent.", { task: nestedIn.task.parsed.title })}
            </p>
          {/if}
          <div class="line wrap">
            {#if draft.parent}
              {@render chip(draft.parent, t("Remove parent link"), () => (draft.parent = null))}
            {/if}
            {#if !nestedIn}
              <button type="button" onclick={pickParent}>{draft.parent ? t("Change parent") : t("Choose parent")}</button>
            {/if}
          </div>
          {@render hint("parent")}
        </div>

        <div class="field" role="group" aria-labelledby={`${uid}-depends`}>
          <span class="name" id={`${uid}-depends`}>{t("Depends on")}</span>
          <div class="line wrap">
            {#each draft.dependsOn as link (linkKey(link))}
              {@render chip(link, t("Remove dependency: {task}", { task: linkName(link) }), () => {
                draft.dependsOn = draft.dependsOn.filter((d) => linkKey(d) !== linkKey(link));
              })}
            {/each}
            <button type="button" onclick={pickDependency}>{t("Add dependency")}</button>
          </div>
          {@render hint("dependsOn")}
        </div>

        <dl>
          <div><dt>{t("ID")}</dt><dd>{parsed.fields.id ?? t("None yet")}</dd></div>
          {#each STAMPS as [key, name] (key)}
            {#if parsed.fields[key]}<div><dt>{name}</dt><dd>{parsed.fields[key]}</dd></div>{/if}
          {/each}
        </dl>
        {@render hint("id", false)}
        {#each STAMPS as [key] (key)}{@render hint(key, false)}{/each}
      </fieldset>
    </form>
  </div>

  <div
    id={`${uid}-subtasks`}
    role="tabpanel"
    aria-labelledby={`${uid}-tab-subtasks`}
    hidden={tab !== "subtasks"}
  >
    <fieldset disabled={busy}>
      {#if rows.length}
        <ul class="rows" bind:this={list}>
          {#each rows as row, index (row.node.task.line)}
            {const task = $derived(row.node.task.parsed)}
            <!-- Rows take focus so that Tab can indent them; the buttons do the same by pointer. -->
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
            <li
              tabindex={index === Math.min(current, rows.length - 1) ? 0 : -1}
              style:padding-inline-start={`calc(${Math.min(row.depth, 6)} * var(--size-4-5))`}
              onfocusin={() => (current = index)}
              onkeydown={(event) => onRowKey(event, row, index)}
            >
              <input
                type="checkbox"
                class="task-list-item-checkbox"
                data-task={task.statusChar}
                aria-label={t("Done: {task}", { task: task.title })}
                checked={task.status === "done"}
                onclick={(event) => {
                  // The box follows the note, not the click: the edit may be refused or cancelled.
                  event.preventDefault();
                  void act(row, "tick");
                }}
              />
              <span class={["title", { closed: task.status === "done" || task.status === "cancelled" }]}>
                {task.title || t("Untitled task")}
                {#if row.linked}<span class="hint">{t("linked")}</span>{/if}
              </span>
              <span class="controls">
                {@render control(row, "up", "arrow-up", t("Move up: {task}", { task: task.title }), row.linked || row.first)}
                {@render control(row, "down", "arrow-down", t("Move down: {task}", { task: task.title }), row.linked || row.last)}
                {@render control(
                  row,
                  "outdent",
                  "arrow-left",
                  row.linked ? t("Remove parent link: {task}", { task: task.title }) : t("Outdent: {task}", { task: task.title }),
                  false,
                )}
                {@render control(row, "indent", "arrow-right", t("Indent: {task}", { task: task.title }), row.linked || row.first)}
              </span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="hint">{t("No subtasks yet.")}</p>
      {/if}
      <form class="line" onsubmit={addSubtask}>
        <input
          type="text"
          aria-label={t("New subtask")}
          placeholder={t("New subtask")}
          bind:this={addInput}
          bind:value={newSubtask}
        />
        <button type="submit" disabled={!newSubtask.trim()}>{t("Add")}</button>
      </form>
      <p class="hint">
        {t("Subtask changes are written straight away.")}
        {#if rows.length}
          {t("On a selected row, Tab and Shift+Tab indent and outdent, Alt+arrows move it, Space ticks it, and the arrow keys go to other rows.")}
        {/if}
      </p>
    </fieldset>
  </div>

  <div class="footer">
    <button type="button" onclick={close}>{t("Cancel")}</button>
    <button type="submit" form={`${uid}-form`} class="mod-cta" disabled={busy}>{t("Save")}</button>
  </div>
</div>

<style>
  [hidden] {
    display: none;
  }
  fieldset {
    border: none;
    margin: 0;
    padding: 0;
    min-width: 0;
  }
  .tabs {
    display: flex;
    gap: var(--size-4-1);
    margin-bottom: var(--size-4-3);
    border-bottom: 1px solid var(--background-modifier-border);
  }
  .tabs button {
    background: none;
    box-shadow: none;
    border-radius: 0;
    border-bottom: 2px solid transparent;
    color: var(--text-muted);
  }
  .tabs button.active {
    border-bottom-color: var(--interactive-accent);
    color: var(--text-normal);
  }
  .field {
    margin-bottom: var(--size-4-3);
    min-width: 0;
  }
  .field > label:not(.check),
  .name {
    display: block;
    margin-bottom: var(--size-4-1);
    font-size: var(--font-ui-small);
    color: var(--text-muted);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 11em), 1fr));
    column-gap: var(--size-4-3);
  }
  textarea,
  select,
  input:not([type="checkbox"], [type="range"]) {
    box-sizing: border-box;
    width: 100%;
    min-height: var(--input-height);
  }
  textarea {
    resize: vertical;
  }
  .line {
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
  }
  .wrap {
    flex-wrap: wrap;
  }
  .slider {
    flex: 1;
    min-width: 0;
  }
  .unreadable {
    border-color: var(--text-error);
  }
  .slider::-webkit-slider-runnable-track {
    background: linear-gradient(to right, var(--interactive-accent) var(--filled), var(--background-modifier-border) var(--filled));
  }
  .slider.unset {
    opacity: 0.5;
  }
  .value {
    min-width: 4em;
    text-align: end;
  }
  .hint {
    margin: var(--size-4-1) 0;
    font-size: var(--font-ui-smaller);
    color: var(--text-muted);
  }
  .hint.warning {
    color: var(--text-warning);
  }
  .hint.error {
    color: var(--text-error);
  }
  .warnings {
    margin: 0 0 var(--size-4-3);
    padding: var(--size-4-2) var(--size-4-2) var(--size-4-2) var(--size-4-6);
    border-radius: var(--radius-s);
    background: var(--background-secondary);
    font-size: var(--font-ui-small);
    color: var(--text-warning);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    padding-inline-start: var(--size-4-2);
    border-radius: var(--radius-s);
    background: var(--background-secondary);
  }
  .chip-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  dl {
    display: flex;
    flex-wrap: wrap;
    gap: var(--size-4-1) var(--size-4-4);
    margin: 0;
    font-size: var(--font-ui-small);
  }
  dl div {
    display: flex;
    gap: var(--size-4-1);
  }
  dt {
    color: var(--text-muted);
  }
  dd {
    margin: 0;
  }
  .rows {
    list-style: none;
    margin: 0 0 var(--size-4-2);
    padding: 0;
  }
  .rows li {
    display: flex;
    align-items: center;
    gap: var(--size-4-2);
    margin: 0;
    border-radius: var(--radius-s);
  }
  .rows li:hover {
    background: var(--background-modifier-hover);
  }
  .rows li:focus-visible {
    outline: 2px solid var(--background-modifier-border-focus);
    outline-offset: -2px;
  }
  .rows input {
    flex: none;
    margin: 0;
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .title.closed {
    color: var(--text-faint);
    text-decoration: line-through;
  }
  .controls {
    display: flex;
    flex: none;
  }
  button:disabled {
    opacity: 0.4;
  }
  .footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--size-4-2);
    margin-top: var(--size-4-4);
  }
  @media (pointer: coarse) {
    textarea,
    select,
    button,
    input:not([type="checkbox"], [type="range"]) {
      min-height: 44px;
    }
    .controls button,
    .chip button {
      min-width: 36px;
    }
  }
</style>
