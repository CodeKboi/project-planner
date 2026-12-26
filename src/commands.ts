import { type App, type Editor, normalizePath, Notice, type Plugin } from "obsidian";
import { parseLine } from "./lib/parser";
import { subtree } from "./lib/tree";
import type { DateField, Status, TaskRef } from "./lib/types";
import { type Planner, taskRefAt } from "./planner";
import type { PlannerSettings } from "./settings/settings";
import { EditTaskModal } from "./ui/EditTaskModal";
import { confirmChildren, pickOption, promptDate, promptText } from "./ui/prompts";
import { QuickAddModal } from "./ui/QuickAddModal";

const STATUS_LABELS: { label: string; value: Status }[] = [
  { label: "To do", value: "todo" },
  { label: "In progress", value: "in-progress" },
  { label: "Done", value: "done" },
  { label: "Cancelled", value: "cancelled" },
];

export function registerCommands(plugin: Plugin, planner: Planner, settings: () => PlannerSettings): void {
  const { app } = plugin;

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

  onTask("set-status", "Set status", async (task) => {
    const status = await pickOption(app, STATUS_LABELS, "Choose a status");
    if (status) await setStatus(app, planner, task, status);
  });
  const dates: [DateField, string][] = [["due", "due date"], ["start", "start date"], ["end", "end date"]];
  for (const [field, label] of dates) {
    onTask(`set-${field}`, `Set ${label}`, async (task) => {
      const date = await promptDate(app, { title: `Set ${label}`, value: parseLine(task.raw)?.fields[field] });
      if (date !== undefined) await planner.dispatch({ type: "edit", task, fields: { [field]: date } });
    });
  }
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

async function setStatus(app: App, planner: Planner, task: TaskRef, status: Status): Promise<void> {
  let completeChildren = false;
  if (status === "done") {
    await planner.refresh(task.path);
    const node = planner.store.getProject(task.path)?.tree.byLine.get(task.line);
    const open = node ? subtree(node).filter((n) => n !== node && ["todo", "in-progress"].includes(n.task.parsed.status)).length : 0;
    if (open) {
      const answer = await confirmChildren(app, open);
      if (answer === "cancel") return;
      completeChildren = answer === "all";
    }
  }
  await planner.dispatch({ type: "setStatus", task, status, completeChildren });
}

async function newProject(app: App, planner: Planner, settings: PlannerSettings): Promise<void> {
  const folder = settings.newProjectFolder.trim() ? normalizePath(settings.newProjectFolder.trim()) : "";
  const pathFor = (name: string) => normalizePath(`${folder}/${name.trim()}.md`);
  const name = await promptText(app, {
    title: "New project",
    label: "Name",
    placeholder: "Garden shed",
    validate: (value) => {
      if (!value.trim()) return "Enter a name";
      if (/[\\/:*?"<>|#^[\]]/.test(value) || value.trim().startsWith(".")) return "A note name can't contain \\ / : * ? \" < > | # ^ [ ]";
      return app.vault.getAbstractFileByPath(pathFor(value)) ? "A note with this name already exists" : null;
    },
  });
  if (name === null) return;

  try {
    const templatePath = settings.newProjectTemplate.trim();
    const template = templatePath ? app.vault.getFileByPath(normalizePath(templatePath)) : null;
    if (templatePath && !template) new Notice(`The template ${templatePath} was not found.`);
    const body = template ? await app.vault.read(template) : "";
    if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
    const file = await app.vault.create(pathFor(name), `project:: ${projectId(name, planner.store.ids())}\n\n${body}`);
    await app.workspace.getLeaf(false).openFile(file);
  } catch (error) {
    console.error("Project Planner: could not create the project", error);
    new Notice("The project note could not be created.");
  }
}

/** The whole name as an ID, numbered if it is taken. */
function projectId(name: string, taken: Set<string>): string {
  const base = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}
