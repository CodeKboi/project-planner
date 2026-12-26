import { type App, MarkdownView, normalizePath, Notice, type TFile } from "obsidian";
import type { Drop } from "./lib/boardTypes";
import { byteLength, companionName, DEFAULT_COMPANION, fillTemplate } from "./lib/companion";
import { plural, t } from "./lib/i18n";
import { makeProjectId } from "./lib/ids";
import type { Destination, FieldEdits, Intent, IsoDate, Milestone, NewTask, Status, TaskChange, TaskNode, TaskRef } from "./lib/types";
import { type Planner, todayIso } from "./planner";
import type { PlannerSettings } from "./settings/settings";
import { candidates, EditTaskModal } from "./ui/EditTaskModal";
import { confirm, confirmChildren, pickOption, promptText } from "./ui/prompts";
import { completes } from "./writer/apply";
import { linksCutByMove, textLostByMerge } from "./writer/transfer";

/**
 * What views do to tasks. Each asks the user first where the spec says so, makes one
 * undoable edit, and shows its own notice on failure. They resolve to whether anything was written.
 */
export class Actions {
  constructor(
    readonly app: App,
    readonly planner: Planner,
    /** Resolves to whether a new build was found and is being loaded. */
    private readonly reloadIfReplaced: () => Promise<boolean>,
    private readonly settings: () => PlannerSettings,
  ) {}

  /** The freshest reference to a task from the store. */
  ref(path: string, node: TaskNode): TaskRef {
    const { line, parsed } = node.task;
    return { path, line, raw: parsed.raw, id: parsed.fields.id };
  }

  private async send(intent: Intent): Promise<boolean> {
    const result = await this.planner.dispatch(intent);
    return result.ok && result.changed;
  }

  /** Asks about open subtasks when completing a parent. */
  async setStatus(path: string, node: TaskNode, status: Status): Promise<boolean> {
    const change = await this.askChildren(path, node, { status });
    return change ? this.send({ type: "edit", task: this.ref(path, node), ...change }) : false;
  }

  setText(path: string, node: TaskNode, text: string): Promise<boolean> {
    return this.send({ type: "edit", task: this.ref(path, node), text });
  }

  /** Asks about open subtasks if this completes the task. */
  async setFields(path: string, node: TaskNode, fields: FieldEdits): Promise<boolean> {
    const change = await this.askChildren(path, node, completes(node.task.parsed, fields) ? { fields, status: "done" } : { fields });
    return change ? this.send({ type: "edit", task: this.ref(path, node), ...change }) : false;
  }

  /** Lets the user choose a parent for a task that isn't nested. */
  async pickParent(path: string, node: TaskNode): Promise<boolean> {
    const project = this.planner.store.getProject(path);
    if (!project) return false;
    const options = candidates(project, node, "parent")
      .filter((other) => other !== node.parent)
      .map((other) => ({ value: other, label: [other.task.parsed.title || t("Untitled task"), other.task.section].filter(Boolean).join(" · ") }));
    if (!options.length) {
      new Notice(t("There is no other task it could be part of."));
      return false;
    }
    const parent = await pickOption(this.app, options, t("Search for a parent task"));
    return parent ? this.send({ type: "setParent", task: this.ref(path, node), parent: this.ref(path, parent) }) : false;
  }
  /** Takes a task out of its parent, whether it is nested or linked. */
  leaveParent(path: string, node: TaskNode): Promise<boolean> {
    const task = this.ref(path, node);
    return this.send(node.task.nestedUnder === null ? { type: "setParent", task, parent: null } : { type: "outdent", task });
  }
  async askSubtask(path: string, node: TaskNode): Promise<boolean> {
    const text = await promptText(this.app, {
      title: t("Add subtask to “{task}”", { task: node.task.parsed.title }),
      label: t("Task"),
      validate: (value) => (value ? null : t("Enter some text for the task.")),
    });
    return text === null ? false : this.addSubtask(path, node, text);
  }

  /** Lets the user choose a task for `node` to wait on, leaving out those that would make a circle. */
  async pickDependency(path: string, node: TaskNode): Promise<boolean> {
    const project = this.planner.store.getProject(path);
    if (!project) return false;
    const options = candidates(project, node, "blocker")
      .filter((other) => !node.blockers.includes(other))
      .map((other) => ({ value: other, label: [other.task.parsed.title || t("Untitled task"), other.task.section].filter(Boolean).join(" · ") }));
    if (!options.length) {
      new Notice(t("There is no other task it could wait on."));
      return false;
    }
    const on = await pickOption(this.app, options, t("Search for a task to wait for"));
    return on ? this.send({ type: "addDependency", task: this.ref(path, node), on: this.ref(path, on) }) : false;
  }

  removeDependency(path: string, node: TaskNode, id: string): Promise<boolean> {
    return this.send({ type: "removeDependency", task: this.ref(path, node), id });
  }

  /** Makes `node` wait on `on`, from the same note. */
  link(path: string, node: TaskNode, on: TaskNode): Promise<boolean> {
    return this.send({ type: "addDependency", task: this.ref(path, node), on: this.ref(path, on) });
  }

  /** Moves a task with its open subtasks and what waits on them. Counts working days if that setting is on. */
  shift(path: string, node: TaskNode, days: number): Promise<boolean> {
    return this.send({ type: "shiftTask", task: this.ref(path, node), days });
  }

  /** Writes suggested dates to the notes, as one step to undo. */
  async acceptDates(items: { path: string; node: TaskNode; start: IsoDate; end: IsoDate }[]): Promise<boolean> {
    const intents = [...new Set(items.map(({ path }) => path))].map((path): Intent => {
      const dates = items.filter((item) => item.path === path).map(({ node, start, end }) => ({ task: this.ref(path, node), start, end }));
      return { type: "acceptDates", path, dates };
    });
    const result = await this.planner.dispatchAll(intents);
    return result.ok && result.changed;
  }

  moveMilestone(path: string, milestone: Milestone, date: IsoDate): Promise<boolean> {
    return this.send({ type: "moveMilestone", path, milestone, date });
  }

  /** When a task in progress last changed. */
  changedOn(path: string, node: TaskNode): IsoDate | undefined {
    return this.planner.changedOn(path, node);
  }

  /** Reads every note again, or loads the plugin anew if its files were replaced since it started. */
  async refresh(): Promise<void> {
    if (await this.reloadIfReplaced()) return;
    await this.planner.indexAll();
    const count = this.planner.store.projects().length;
    new Notice(plural(count, "Read {n} project again.", "Read {n} projects again."));
  }

  /** Applies a drop. Asks about open subtasks, and lists the dependencies a move to another project cuts. */
  async drop(path: string, node: TaskNode, { change, move }: Drop): Promise<boolean> {
    const full = change && (await this.askChildren(path, node, change));
    if (full === null) return false;
    const task = this.ref(path, node);
    if (!move) return full ? this.send({ type: "edit", task, ...full }) : false;
    if (move.path !== path && !(await this.confirmCut(node, true, t("Move to another project?"), t("Move")))) return false;
    return this.send({ type: "moveTask", task, to: move, change: full });
  }

  /** Null if the user cancels. */
  private async askChildren(path: string, node: TaskNode, change: TaskChange): Promise<TaskChange | null> {
    const open = change.status === "done" ? this.planner.openBelow(path, node.task.line) : 0;
    const answer = open ? await confirmChildren(this.app, open) : "only";
    if (answer === "cancel") return null;
    return answer === "all" ? { ...change, completeChildren: true } : change;
  }

  /** Dependencies can't cross notes, so the user has to agree to losing them. */
  private async confirmCut(node: TaskNode, withNode: boolean, title: string, confirmText: string): Promise<boolean> {
    const links = linksCutByMove(node, withNode);
    if (!links.length) return true;
    return confirm(this.app, {
      title,
      text: t("Dependencies only work within one note, so these will be removed:"),
      items: links.map(({ task, on }) => t("“{task}” waits on “{other}”", { task: task.task.parsed.title, other: on.task.parsed.title })),
      confirmText,
    });
  }

  place(path: string, node: TaskNode, beside: TaskNode, position: "before" | "after"): Promise<boolean> {
    return this.send({ type: "placeTask", task: this.ref(path, node), beside: this.ref(path, beside), position });
  }

  addTask(to: Destination, task: NewTask): Promise<boolean> {
    return this.send({ type: "addTask", ...to, task });
  }

  addSubtask(path: string, parent: TaskNode, text: string): Promise<boolean> {
    return this.send({ type: "addSubtask", parent: this.ref(path, parent), task: { text } });
  }

  async undo(): Promise<boolean> {
    return (await this.planner.undo()).ok;
  }

  /** Opens the edit modal. */
  edit(path: string, node: TaskNode): void {
    new EditTaskModal(this.app, this.planner, path, node.task.line).open();
  }

  /** Shows the task's line in the note. */
  async jump(path: string, node: TaskNode): Promise<void> {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return;
    const { workspace } = this.app;
    const open = workspace.getLeavesOfType("markdown").find(({ view }) => view instanceof MarkdownView && view.file?.path === path);
    const leaf = open ?? workspace.getLeaf("tab");
    const { line, parsed } = node.task;
    await leaf.openFile(file, { active: true, eState: { line } });
    await workspace.revealLeaf(leaf);
    if (leaf.view instanceof MarkdownView && leaf.view.getMode() === "source") leaf.view.editor.setCursor({ line, ch: parsed.raw.length });
  }

  /** The note about a task, if its line links to one: it has the name of the task, links back, or is in the folder for such notes. */
  companionOf(path: string, node: TaskNode): TFile | null {
    const { links, title } = node.task.parsed;
    const folder = this.settings().companion.folder.trim();
    for (const link of links) {
      const file = this.app.metadataCache.getFirstLinkpathDest(link.replace(/#.*$/, ""), path);
      if (!file || file.extension !== "md" || file.path === path || this.planner.store.getProject(file.path)) continue;
      const inFolder = folder !== "" && file.parent?.path === normalizePath(folder);
      const linksBack = path in (this.app.metadataCache.resolvedLinks[file.path] ?? {});
      if (inFolder || linksBack || file.basename === companionName(title)) return file;
    }
    return null;
  }

  /** Opens the note about a task, after creating and linking it if there is none yet. */
  async companion(path: string, node: TaskNode): Promise<void> {
    const existing = this.companionOf(path, node);
    if (existing) {
      await this.app.workspace.getLeaf("tab").openFile(existing);
      return;
    }
    const project = this.planner.store.getProject(path);
    if (!project) return;
    const { vault, metadataCache } = this.app;
    const name = await promptText(this.app, {
      title: t("Create companion note"),
      label: t("Name of the new note"),
      value: companionName(node.task.parsed.title),
      // The link in the task uses the name alone, so it has to be unique in the vault.
      validate: (value) => noteNameError(value) ?? (metadataCache.getFirstLinkpathDest(value.trim(), "") ? t("A note with this name already exists") : null),
    });
    if (name === null) return;

    const { folder, template } = this.settings().companion;
    const source = template.trim() ? vault.getFileByPath(normalizePath(template.trim())) : null;
    if (template.trim() && !source) new Notice(t("The template {path} was not found.", { path: template.trim() }));
    const content = fillTemplate(source ? await vault.read(source) : DEFAULT_COMPANION, {
      title: name.trim(),
      project: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, ""),
      date: todayIso(),
    });
    const parent = folder.trim() || path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const newPath = normalizePath(`${parent}/${name.trim()}.md`);
    if (!(await this.send({ type: "addCompanion", task: this.ref(path, node), newPath, content }))) return;
    const file = vault.getFileByPath(newPath);
    if (file) await this.app.workspace.getLeaf("tab").openFile(file);
  }

  /** Turns a subtree into a project note of its own. */
  async promote(path: string, line: number): Promise<void> {
    const project = this.planner.store.getProject(path);
    const node = project?.tree.byLine.get(line);
    if (!project || !node) return;
    if (project.subProjects.has(line)) {
      new Notice(t("This task already links to a sub-project."));
      return;
    }
    const plain = node.task.parsed.title.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/(^|\s)#\S+/g, "");
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    const { metadataCache } = this.app;
    const name = await promptText(this.app, {
      title: t("Promote to sub-project"),
      label: t("Name of the new note"),
      value: `${project.name} – ${plain}`.replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim(),
      // The link in the note uses the name alone, so it has to be unique in the vault.
      validate: (value) => noteNameError(value) ?? (metadataCache.getFirstLinkpathDest(value, "") ? t("A note with this name already exists") : null),
    });
    if (name === null || !(await this.confirmCut(node, false, t("Remove dependencies?"), t("Promote")))) return;
    const current = this.planner.store.getProject(path)?.tree.byLine.get(line);
    if (current?.task.parsed.raw !== node.task.parsed.raw) {
      new Notice(t("The task changed in the note, so nothing was written. Try again."));
      return;
    }
    const projectId = makeProjectId(name, this.planner.store.ids());
    await this.send({ type: "promote", task: this.ref(path, node), newPath: `${folder}${name}.md`, projectId, parentId: project.meta.id });
  }

  /** Brings a sub-project's tasks back into the parent note. */
  async mergeBack(path: string, line: number): Promise<void> {
    const project = this.planner.store.getProject(path);
    const node = project?.tree.byLine.get(line);
    const subPath = project?.subProjects.get(line);
    const file = subPath === undefined ? null : this.app.vault.getFileByPath(subPath);
    if (!node || !file) {
      new Notice(t("This task doesn't link to a sub-project."));
      return;
    }
    const lost = textLostByMerge(await this.app.vault.read(file));
    const agreed = await confirm(this.app, {
      title: t("Merge the sub-project back?"),
      text: lost.length
        ? t("The tasks of “{note}” move under this task, and the note goes to the trash. Headings and text outside tasks stay behind in that note:", { note: file.basename })
        : t("The tasks of “{note}” move under this task, and the note goes to the trash.", { note: file.basename }),
      items: lost,
      confirmText: t("Merge back"),
    });
    if (agreed) await this.send({ type: "mergeBack", task: this.ref(path, node), subPath: file.path });
  }
}

/** What is wrong with a note name, or null. */
export function noteNameError(value: string): string | null {
  if (!value.trim()) return t("Enter a name");
  if (/[\\/:*?"<>|#^[\]]/.test(value) || value.trim().startsWith(".")) return t("A note name can't contain {characters}", { characters: "\\ / : * ? \" < > | # ^ [ ]" });
  if (byteLength(`${value.trim()}.md`) > 255) return t("This name is too long");
  return null;
}
