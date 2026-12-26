import { type App, type Editor, normalizePath, Notice, type Plugin } from "obsidian";
import { type Actions, noteNameError } from "./actions";
import { t } from "./lib/i18n";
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
  { label: t("To do"), value: "todo" },
  { label: t("In progress"), value: "in-progress" },
  { label: t("Done"), value: "done" },
  { label: t("Cancelled"), value: "cancelled" },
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

  plugin.addCommand({ id: "new-project", name: t("New project"), callback: () => void newProject(app, planner, settings()) });
  plugin.addCommand({
    id: "add-task",
    name: t("Add task to project"),
    callback: () => {
      if (!planner.store.projects().length) new Notice(t("There are no projects yet. Create one with the New project command."));
      else new QuickAddModal(app, planner, app.workspace.getActiveFile()?.path).open();
    },
  });
  plugin.addCommand({ id: "undo", name: t("Undo last planner edit"), callback: () => void planner.undo() });

  onTask("edit-task", t("Edit task under cursor"), async (task) => {
    await planner.refresh(task.path);
    new EditTaskModal(app, planner, task.path, task.line).open();
  });
  onTask("add-subtask", t("Add subtask"), async (parent) => {
    const text = await promptText(app, { title: t("Add subtask"), label: t("Task"), validate: (v) => (v.trim() ? null : t("Enter some text")) });
    if (text !== null) await planner.dispatch({ type: "addSubtask", parent, task: { text } });
  });
  onTask("indent-task", t("Indent task"), (task) => planner.dispatch({ type: "indent", task }));
  onTask("outdent-task", t("Outdent task"), (task) => planner.dispatch({ type: "outdent", task }));

  onTask("promote", t("Promote to sub-project"), async ({ path, line }) => {
    await planner.refresh(path);
    await actions.promote(path, line);
  });
  onTask("merge-back", t("Merge sub-project back"), async ({ path, line }) => {
    await planner.refresh(path);
    await actions.mergeBack(path, line);
  });

  onTask("set-status", t("Set status"), async (task) => {
    const status = await pickOption(app, STATUS_LABELS, t("Choose a status"));
    if (!status) return;
    await planner.refresh(task.path);
    const node = planner.store.getProject(task.path)?.tree.byLine.get(task.line);
    if (node) await actions.setStatus(task.path, node, status);
  });
  onTask("companion", t("Create or open companion note"), async ({ path, line }) => {
    await planner.refresh(path);
    const node = planner.store.getProject(path)?.tree.byLine.get(line);
    if (node) await actions.companion(path, node);
  });
  plugin.addCommand({
    id: "insert-graph",
    name: t("Insert project graph"),
    editorCallback: (editor, { file }) => void insertGraph(app, planner, editor, file?.path ?? ""),
  });

  const dates: [DateField, string][] = [["due", t("Set due date")], ["start", t("Set start date")], ["end", t("Set end date")]];
  for (const [field, label] of dates) {
    onTask(`set-${field}`, label, async (task) => {
      const date = await promptDate(app, { title: label, value: parseLine(task.raw)?.fields[field] });
      if (date !== undefined) await planner.dispatch({ type: "edit", task, fields: { [field]: date } });
    });
  }
  onTask("reschedule-dependents", t("Reschedule dependents"), async (task) => {
    await planner.refresh(task.path);
    const node = planner.store.getProject(task.path)?.tree.byLine.get(task.line);
    const oldEnd = planner.oldEnd(task);
    if (!node || oldEnd === undefined || node.rollup.end === undefined) {
      new Notice(t("This task's end date hasn't been changed by hand since Obsidian started, so there is nothing to apply."));
      return;
    }
    const result = await planner.rescheduleDependents(task.path, node, oldEnd);
    if (result.ok && !result.shifted?.count) new Notice(t("No open, dated tasks wait on this one."));
  });
  onTask("set-progress", t("Set progress"), async (task) => {
    const text = await promptText(app, {
      title: t("Set progress"),
      label: t("Percent, or empty to remove it"),
      value: String(parseLine(task.raw)?.fields.progress ?? ""),
      validate: (v) => (/^\s*(?:\d{1,2}|100)?\s*%?\s*$/.test(v) ? null : t("Enter a number from 0 to 100")),
    });
    if (text === null) return;
    const number = text.replace(/[%\s]/g, "");
    await planner.dispatch({ type: "edit", task, fields: { progress: number ? Number(number) : null } });
  });
}

/** Writes a code block that shows a project's graph: that of the note itself, or one to choose. */
async function insertGraph(app: App, planner: Planner, editor: Editor, path: string): Promise<void> {
  const projects = planner.store.projects();
  if (!projects.length) {
    new Notice(t("There are no projects yet. Create one with the New project command."));
    return;
  }
  const own = planner.store.getProject(path);
  const project = own ?? (await pickOption(app, projects.map((value) => ({ value, label: value.name })), t("Choose a project")));
  if (!project) return;
  let { line } = editor.getCursor("to");
  // Below the whole paragraph or list, so that no task is cut off from its subtasks.
  const isText = editor.getLine(line).trim() !== "";
  while (isText && line < editor.lastLine() && editor.getLine(line + 1).trim()) line++;
  const end = { line, ch: editor.getLine(line).length };
  const after = isText && line < editor.lastLine() ? "" : "\n";
  editor.replaceRange(`${isText ? "\n\n" : ""}\`\`\`project-planner\n${project.meta.id}\n\`\`\`${after}`, isText ? end : { line, ch: 0 }, end);
  editor.setCursor({ line: line + (isText ? 5 : 3), ch: 0 });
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
    title: t("New project"),
    label: t("Name"),
    placeholder: t("Garden shed"),
    validate: (value) => {
      return noteNameError(value) ?? (app.vault.getAbstractFileByPath(pathFor(value)) ? t("A note with this name already exists") : null);
    },
  });
  if (name === null) return;

  try {
    const templatePath = settings.newProjectTemplate.trim();
    const template = templatePath ? app.vault.getFileByPath(normalizePath(templatePath)) : null;
    if (templatePath && !template) new Notice(t("The template {path} was not found.", { path: templatePath }));
    const body = template ? await app.vault.read(template) : "";
    const path = pathFor(name);
    const id = makeProjectId(name, planner.store.ids());
    // Properties only count at the top of a note, so in a template with properties the ID is one of them.
    const properties = /^---\r?\n(?=[\s\S]*?^---\s*$)/m.exec(body)?.index === 0;
    const content = properties ? body.replace(/^project:.*\r?\n/m, "").replace(/^---\r?\n/, `---\nproject: ${id}\n`) : `project:: ${id}\n\n${body}`;
    await planner.create(path, content);
    const file = app.vault.getFileByPath(path);
    if (file) await app.workspace.getLeaf(false).openFile(file);
  } catch (error) {
    console.error("Project Planner: could not create the project", error);
    new Notice(t("The project note could not be created."));
  }
}
