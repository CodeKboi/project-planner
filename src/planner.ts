import { type App, type CachedMetadata, MarkdownView, moment, Notice, type Plugin, TFile } from "obsidian";
import { parseLine } from "./lib/parser";
import { subtree } from "./lib/tree";
import type { EditResult, Intent, ListItemRef, PlannerApi, Status, Task, TaskRef } from "./lib/types";
import type { PlannerSettings } from "./settings/settings";
import { ProjectIndex, tickedTasks } from "./store/ProjectIndex";
import { confirmChildren } from "./ui/prompts";
import { Writer } from "./writer/Writer";

/** Obsidian types `moment` as a namespace, which hides that it can be called. */
const now = moment as unknown as typeof moment.default;
export const todayIso = (): string => now().format("YYYY-MM-DD");

/** Connects the index and the writer to the vault. */
export class Planner implements PlannerApi {
  readonly store: ProjectIndex;
  private readonly app: App;
  private readonly writer: Writer;
  /** Text of our last write per note, to tell our own changes from the user's. */
  private readonly written = new Map<string, string>();
  private knownConflicts = "";

  constructor(plugin: Plugin, private readonly settings: () => PlannerSettings) {
    this.app = plugin.app;
    this.store = new ProjectIndex(() => settings().syntax.statusChars);
    this.writer = new Writer(
      { process: (path, change) => this.process(path, change) },
      () => ({ syntax: settings().syntax, today: todayIso() }),
      (path, text) => this.written.set(path, text),
    );

    const { vault, metadataCache, workspace } = this.app;
    plugin.registerEvent(metadataCache.on("changed", (file, text, cache) => this.changed(file, text, cache)));
    plugin.registerEvent(vault.on("delete", (file) => this.store.remove(file.path)));
    plugin.registerEvent(
      vault.on("rename", (file, oldPath) => {
        this.store.rename(oldPath, file.path);
        this.writer.renamed(oldPath, file.path);
      }),
    );
    plugin.register(this.store.subscribe(() => this.reportConflicts()));
    workspace.onLayoutReady(() => void this.indexAll());
  }

  async dispatch(intent: Intent): Promise<EditResult> {
    const result = await this.writer.dispatch(intent);
    this.log("edit", intent, result);
    return this.finish(result);
  }

  async undo(): Promise<EditResult> {
    return this.finish(await this.writer.undo());
  }

  /** Shows our own write at once, instead of when Obsidian has indexed it. */
  private finish(result: EditResult): EditResult {
    if (!result.ok) new Notice(result.reason);
    else for (const [path, text] of this.written) if (this.store.getProject(path)) this.store.update(path, text);
    return result;
  }

  /** Brings the index in line with what is typed in the editor, before it is saved. */
  async refresh(path: string): Promise<void> {
    await this.saveEditors(path);
    const file = this.app.vault.getFileByPath(path);
    if (file) this.store.update(path, await this.app.vault.read(file));
  }

  async indexAll(): Promise<void> {
    const started = performance.now();
    await Promise.all(
      this.app.vault.getMarkdownFiles().map(async (file) => {
        this.store.update(file.path, await this.app.vault.cachedRead(file));
      }),
    );
    this.log(`indexed ${this.store.projects().length} projects in ${Math.round(performance.now() - started)} ms`);
  }

  private changed(file: TFile, text: string, cache: CachedMetadata): void {
    const ours = this.written.get(file.path) === text;
    this.written.delete(file.path);
    const before = this.store.getProject(file.path);
    this.store.update(file.path, text, listItems(cache));
    // Only for the note being worked in: a change synced from elsewhere was handled there.
    if (ours || this.app.workspace.getActiveFile() !== file) return;
    const ticked = tickedTasks(before, this.store.getProject(file.path));
    if (ticked.length) void this.reconcile(file.path, ticked);
  }

  /** Finishes what ticking boxes in the note began: dates, parents and, if wanted, open subtasks. */
  private async reconcile(path: string, ticked: { task: Task; was: Status }[]): Promise<void> {
    const tasks = ticked.map(({ task }) => ({ path, line: task.line, raw: task.parsed.raw, id: task.parsed.fields.id }));
    const [first] = ticked;
    const [ref] = tasks;
    let completeChildren = false;
    if (first && ref && ticked.length === 1 && first.task.parsed.status === "done") {
      const open = this.openBelow(path, first.task.line);
      const answer = open ? await confirmChildren(this.app, open) : "only";
      if (answer === "cancel") {
        await this.dispatch({ type: "setStatus", task: ref, status: first.was });
        return;
      }
      completeChildren = answer === "all";
    }
    await this.dispatch({ type: "reconcile", path, tasks, completeChildren });
  }

  /** How many open subtasks a task has, at any depth. */
  openBelow(path: string, line: number): number {
    const node = this.store.getProject(path)?.tree.byLine.get(line);
    const isOpen = (status: Status) => status === "todo" || status === "in-progress";
    return node ? subtree(node).filter((n) => n !== node && isOpen(n.task.parsed.status)).length : 0;
  }

  private async process(path: string, change: (text: string) => string): Promise<void> {
    await this.saveEditors(path);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`${path} does not exist`);
    await this.app.vault.process(file, change);
  }

  /** The editor saves up to two seconds after typing; an edit must start from what is on screen. */
  private async saveEditors(path: string): Promise<void> {
    for (const { view } of this.app.workspace.getLeavesOfType("markdown")) {
      if (view instanceof MarkdownView && view.file?.path === path) await view.save();
    }
  }

  private reportConflicts(): void {
    const conflicts = [...this.store.conflicts()];
    const key = JSON.stringify(conflicts);
    if (key === this.knownConflicts) return;
    this.knownConflicts = key;
    for (const [id, paths] of conflicts) {
      new Notice(`The project ID "${id}" is used by ${paths.join(" and ")}. Neither is available until one of them changes.`, 10_000);
    }
  }

  private log(...message: unknown[]): void {
    if (this.settings().debug) console.debug("Project Planner:", ...message);
  }
}

function listItems(cache: CachedMetadata): ListItemRef[] {
  return (cache.listItems ?? []).map((item) => ({ line: item.position.start.line, parent: item.parent, task: item.task }));
}

/** The task on a line of the editor, as it reads right now. */
export function taskRefAt(path: string, line: number, raw: string): TaskRef | null {
  const parsed = parseLine(raw);
  return parsed && { path, line, raw, id: parsed.fields.id };
}
