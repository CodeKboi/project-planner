import { type App, type Editor, normalizePath, Notice, type Plugin } from "obsidian";
import { type Actions, noteNameError } from "./actions";
import { makeProjectId } from "./lib/ids";
import { parseLine } from "./lib/parser";
import type { DateField, Status, TaskRef } from "./lib/types";
import { type Planner, taskRefAt } from "./planner";
import type { PlannerSettings } from "./settings/settings";
import { EditTaskModal } from "./ui/EditTaskModal";
import { pickOption, promptDate, promptText } from "./ui/prompts";
import { QuickAddModal } from "./ui/QuickAddModal";
import { BOARD_VIEW, BoardView } from "./views/board/BoardView";
import { GANTT_VIEW, GanttView } from "./views/gantt/GanttView";
import { GRAPH_VIEW, GraphView } from "./views/graph/GraphView";

const STATUS_LABELS: { label: string; value: Status }[] = [
  { label: "To do", value: "todo" },
  { label: "In progress", value: "in-progress" },
  { label: "Done", value: "done" },
  { label: "Cancelled", value: "cancelled" },
];

export function registerCommands(plugin: Plugin, actions: Actions, settings: () => PlannerSettings): void {
  const { app } = plugin;
  const { planner } = actions;

  /** A command that needs the cursor on a task of a project note. */
  const onTask = (id: string, name: string, run: (task: TaskRef) => Promise<unknown>) =>
    plugin.addCommand({
      id,
      name,
      editorCheckCallback: (checking: boolean, editor: Editor, { file }) => {
        const line = editor.getCursor().line;
        const task = file && planner.store.getProject(file.path) && taskRefAt(file.path, line, editor.getLine(line));
        if (!task) return false;
        if (!checking) void run(task);
        return true;
      },
    });

  plugin.addCommand({ id: "new-project", name: "New project", callback: () => void newProject(app, planner, settings()) });
  plugin.addCommand({
    id: "add-task",
    name: "Add task to project",
    callback: () => {
      if (!planner.store.projects().length) new Notice("There are no projects yet. Create one with the New project command.");
      else new QuickAddModal(app, planner, app.workspace.getActiveFile()?.path).open();
    },
  });
  plugin.addCommand({ id: "undo", name: "Undo last planner edit", callback: () => void planner.undo() });

  onTask("edit-task", "Edit task under cursor", async (task) => {
    await planner.refresh(task.path);
    new EditTaskModal(app, planner, task.path, task.line).open();
  });
  onTask("add-subtask", "Add subtask", async (parent) => {
    const text = await promptText(app, { title: "Add subtask", label: "Task", validate: (v) => (v.trim() ? null : "Enter some text") });
    if (text !== null) await planner.dispatch({ type: "addSubtask", parent, task: { text } });
  });
  onTask("indent-task", "Indent task", (task) => planner.dispatch({ type: "indent", task }));
  onTask("outdent-task", "Outdent task", (task) => planner.dispatch({ type: "outdent", task }));

  onTask("promote", "Promote to sub-project", async ({ path, line }) => {
    await planner.refresh(path);
    await actions.promote(path, line);
  });
  onTask("merge-back", "Merge sub-project back", async ({ path, line }) => {
    await planner.refresh(path);
    await actions.mergeBack(path, line);
  });

  onTask("set-status", "Set status", async (task) => {
    const status = await pickOption(app, STATUS_LABELS, "Choose a status");
    if (!status) return;
    await planner.refresh(task.path);
    const node = planner.store.getProject(task.path)?.tree.byLine.get(task.line);
    if (node) await actions.setStatus(task.path, node, status);
  });
  const dates: [DateField, string][] = [["due", "due date"], ["start", "start date"], ["end", "end date"]];
  for (const [field, label] of dates) {
    onTask(`set-${field}`, `Set ${label}`, async (task) => {
      const date = await promptDate(app, { title: `Set ${label}`, value: parseLine(task.raw)?.fields[field] });
      if (date !== undefined) await planner.dispatch({ type: "edit", task, fields: { [field]: date } });
    });
  }
  onTask("reschedule-dependents", "Reschedule dependents", async (task) => {
    await planner.refresh(task.path);
    const node = planner.store.getProject(task.path)?.tree.byLine.get(task.line);
    const oldEnd = planner.oldEnd(task);
    if (!node || oldEnd === undefined || node.rollup.end === undefined) {
      new Notice("This task's end date hasn't been changed by hand since Obsidian started, so there is nothing to apply.");
      return;
    }
    const result = await planner.rescheduleDependents(task.path, node, oldEnd);
    if (result.ok && !result.shifted?.count) new Notice("No open, dated tasks wait on this one.");
  });
  onTask("set-progress", "Set progress", async (task) => {
    const text = await promptText(app, {
      title: "Set progress",
      label: "Percent, or empty to remove it",
      value: String(parseLine(task.raw)?.fields.progress ?? ""),
      validate: (v) => (/^\s*(?:\d{1,2}|100)?\s*%?\s*$/.test(v) ? null : "Enter a number from 0 to 100"),
    });
    if (text === null) return;
    const number = text.replace(/[%\s]/g, "");
    await planner.dispatch({ type: "edit", task, fields: { progress: number ? Number(number) : null } });
  });
}

/** Opens a new board, on the current project if its note is active. */
export async function openBoard(app: App, planner: Planner): Promise<void> {
  const active = app.workspace.getActiveFile();
  const project = active && planner.store.getProject(active.path);
  const leaf = app.workspace.getLeaf("tab");
  await leaf.setViewState({ type: BOARD_VIEW, active: true });
  if (project && leaf.view instanceof BoardView) leaf.view.showProject(project.meta.id);
}

/** Opens a new graph, on the current project if its note is active. */
export async function openGraph(app: App, planner: Planner): Promise<void> {
  const active = app.workspace.getActiveFile();
  const project = active && planner.store.getProject(active.path);
  const leaf = app.workspace.getLeaf("tab");
  await leaf.setViewState({ type: GRAPH_VIEW, active: true });
  if (project && leaf.view instanceof GraphView) leaf.view.showProject(project.meta.id);
}

/** Opens a new Gantt chart, on the current project if its note is active. */
export async function openGantt(app: App, planner: Planner): Promise<void> {
  const active = app.workspace.getActiveFile();
  const project = active && planner.store.getProject(active.path);
  const leaf = app.workspace.getLeaf("tab");
  await leaf.setViewState({ type: GANTT_VIEW, active: true });
  if (project && leaf.view instanceof GanttView) leaf.view.showProject(project.meta.id);
}

async function newProject(app: App, planner: Planner, settings: PlannerSettings): Promise<void> {
  const folder = settings.newProjectFolder.trim() ? normalizePath(settings.newProjectFolder.trim()) : "";
  const pathFor = (name: string) => normalizePath(`${folder}/${name.trim()}.md`);
  const name = await promptText(app, {
    title: "New project",
    label: "Name",
    placeholder: "Garden shed",
    validate: (value) => {
      return noteNameError(value) ?? (app.vault.getAbstractFileByPath(pathFor(value)) ? "A note with this name already exists" : null);
    },
  });
  if (name === null) return;

  try {
    const templatePath = settings.newProjectTemplate.trim();
    const template = templatePath ? app.vault.getFileByPath(normalizePath(templatePath)) : null;
    if (templatePath && !template) new Notice(`The template ${templatePath} was not found.`);
    const body = template ? await app.vault.read(template) : "";
    const path = pathFor(name);
    await planner.create(path, `project:: ${makeProjectId(name, planner.store.ids())}\n\n${body}`);
    const file = app.vault.getFileByPath(path);
    if (file) await app.workspace.getLeaf(false).openFile(file);
  } catch (error) {
    console.error("Project Planner: could not create the project", error);
    new Notice("The project note could not be created.");
  }
}
