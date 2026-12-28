import { type App, type CachedMetadata, debounce, MarkdownView, moment, normalizePath, Notice, type Plugin, TFile } from "obsidian";
import { plural, t } from "./lib/i18n";
import { parseLine, parseProjectMeta } from "./lib/parser";
import { subtree } from "./lib/tree";
import { changedOn, trackActivity } from "./store/activity";
import type { EditResult, Intent, IsoDate, ListItemRef, PlannerApi, Project, Shift, Status, Task, TaskNode, TaskRef } from "./lib/types";
import type { PlannerSettings } from "./settings/settings";
import { filledTasks, ProjectIndex, tickedTasks } from "./store/ProjectIndex";
import { confirm, confirmChildren } from "./ui/prompts";
import { pathsOf } from "./writer/transfer";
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
  private readonly written = new Map<string, string | null>();
  /** Projects as last saved, while the store shows what is being typed. */
  private readonly saved = new Map<string, Project>();
  private queue: Promise<unknown> = Promise.resolve();
  /** Resolves when every note has been read once, so that a project that is still missing doesn't exist. */
  readonly ready: Promise<void>;
  private knownConflicts = "";
  /** The text each project note was last read with. */
  private readonly texts = new Map<string, string>();
  /** The note being worked in, and when others were left: Obsidian reports a change up to 2 seconds later. */
  private activePath: string | undefined;
  private readonly leftAt = new Map<string, number>();
  /** Goes up with every edit and undo. */
  private edits = 0;
  /** The last edit that others can still join. */
  private lastStep: { step: symbol; edits: number } | undefined;

  /** End dates before they were changed by hand, by note and task, for "Reschedule dependents". */
  private readonly oldEnds = new Map<string, IsoDate>();
  /** Notes in which a picked date has already shifted the dependents. */
  private readonly shiftedInEditor = new Set<string>();
  private readonly saveSoon: () => void;

  constructor(plugin: Plugin, private readonly settings: () => PlannerSettings, save: () => Promise<void>) {
    this.app = plugin.app;
    this.store = new ProjectIndex(
      () => settings().syntax.statusChars,
      (link, from) => this.app.metadataCache.getFirstLinkpathDest(link, from)?.path,
    );
    this.writer = new Writer(
      {
        read: (path) => this.read(path),
        process: (path, change) => this.process(path, change),
        create: (path, text) => this.create(path, text),
        trash: async (path) => {
          await this.app.fileManager.trashFile(this.file(path));
        },
      },
      () => ({ syntax: settings().syntax, today: todayIso(), writeRollups: settings().subtasks.writeRollups, workingDays: settings().gantt.workingDays }),
      (path, text) => this.written.set(path, text),
    );

    const { vault, metadataCache, workspace } = this.app;
    plugin.registerEvent(metadataCache.on("changed", (file, text, cache) => void this.changed(file, text, cache)));
    // Obsidian saves a note 2 seconds after typing, which is long to wait beside an open view.
    const preview = debounce((path: string, text: string) => this.preview(path, text), 300, true);
    plugin.register(() => preview.cancel());
    plugin.registerEvent(
      workspace.on("editor-change", (editor, { file }) => {
        if (file && this.store.getProject(file.path)) preview(file.path, editor.getValue());
      }),
    );
    const follow = () => this.followActive();
    plugin.registerEvent(workspace.on("file-open", follow));
    plugin.registerEvent(workspace.on("active-leaf-change", follow));
    plugin.registerEvent(
      vault.on("delete", (file) => {
        this.texts.delete(file.path);
        this.saved.delete(file.path);
        this.store.remove(file.path);
      }),
    );
    plugin.registerEvent(
      vault.on("rename", (file, oldPath) => {
        const { activity } = settings();
        const log = activity[oldPath];
        if (log) {
          activity[file.path] = log;
          delete activity[oldPath];
        }
        this.saved.delete(oldPath);
        this.store.rename(oldPath, file.path);
        this.writer.renamed(oldPath, file.path);
      }),
    );
    plugin.register(this.store.subscribe(() => this.reportConflicts()));
    this.saveSoon = debounce(() => void save(), 2000);
    plugin.register(this.store.subscribe((path) => this.track(path)));
    this.ready = new Promise((resolve) => {
      workspace.onLayoutReady(() => void this.indexAll().finally(resolve));
    });
  }

  dispatch(intent: Intent, { step }: { step?: symbol } = {}): Promise<EditResult> {
    return this.enqueue(async () => {
      await this.catchUp([intent]);
      const { edits } = this;
      const joined = step !== undefined && this.lastStep?.step === step && this.lastStep.edits === edits;
      const result = await this.run(intent, joined);
      // To the notice about the first part it is still the same edit.
      if (joined) this.edits = edits;
      else if (result.ok && result.changed) this.lastStep = step && { step, edits: this.edits };
      if (result.ok && result.shifted?.count) this.reportShift(result.shifted);
      return result;
    });
  }

  /** Several edits as one step to undo. Stops at the first that fails. */
  dispatchAll(intents: Intent[]): Promise<EditResult> {
    return this.enqueue(async () => {
      await this.catchUp(intents);
      let changed = false;
      for (const intent of intents) {
        const result = await this.run(intent, changed);
        if (!result.ok) return result;
        changed ||= result.changed;
      }
      return { ok: true, changed };
    });
  }

  /** What was typed just before an edit has its own consequences, which come first. */
  private async catchUp(intents: Intent[]): Promise<void> {
    for (const path of new Set(intents.flatMap(pathsOf))) await this.refresh(path, true);
  }

  private describeShift({ count, days }: Shift): string {
    const [size, sign] = [Math.abs(days), days > 0 ? "+" : "−"];
    const amount = this.settings().gantt.workingDays
      ? plural(size, "{sign}{n} working day", "{sign}{n} working days", { sign })
      : plural(size, "{sign}{n} day", "{sign}{n} days", { sign });
    return plural(count, "Moved {n} dependent task by {amount}.", "Moved {n} dependent tasks by {amount}.", { amount });
  }

  private reportShift(shift: Shift): void {
    const content = createFragment((el) => {
      el.createSpan({ text: `${this.describeShift(shift)} ` });
      const button = el.createEl("button", { text: t("Undo") });
      const edit = this.edits;
      button.addEventListener("click", () => {
        notice.hide();
        // The button is about this edit, not about whatever came after it.
        if (this.edits === edit) void this.undo();
        else new Notice(t("There were other edits since. Use Undo in a view to go back step by step."));
      });
    });
    const notice = new Notice(content, 8000);
  }

  /** The end date a task had before it was changed by hand, if that wasn't applied to its dependents yet. */
  oldEnd(task: TaskRef): IsoDate | undefined {
    return this.oldEnds.get(endKey(task.path, task.id, parseLine(task.raw)?.title));
  }

  /** Shifts what is downstream of a task whose end was changed by hand. */
  async rescheduleDependents(path: string, node: TaskNode, oldEnd: IsoDate): Promise<EditResult> {
    const { line, parsed } = node.task;
    const result = await this.dispatch({ type: "rescheduleDependents", task: { path, line, raw: parsed.raw, id: parsed.fields.id }, oldEnd });
    // What waits on its parents has shifted as well.
    if (result.ok) for (let next: TaskNode | null = node; next; next = next.parent) this.oldEnds.delete(endKeyOf(path, next));
    return result;
  }

  /** For dates picked in the editor, which shift tasks there. */
  readonly typedEnds = {
    before: (path: string, raw: string): IsoDate | undefined => {
      const task = parseLine(raw);
      if (!task) return undefined;
      const key = endKey(path, task.fields.id, task.title);
      // The store may still have the note from before the old date was deleted.
      const stored = [...(this.store.getProject(path)?.tree.byLine.values() ?? [])].find((node) => endKeyOf(path, node) === key);
      return this.oldEnds.get(key) ?? stored?.rollup.end;
    },
    shifted: (path: string, shift: Shift): void => {
      this.shiftedInEditor.add(path);
      new Notice(`${this.describeShift(shift)} ${t("Undo in the editor takes it back.")}`);
    },
  };

  /** Remembers end dates that are changed or removed by hand. */
  private watchEnds(before: Project | undefined, after: Project | undefined): void {
    if (!before || !after) return;
    const key = (node: TaskNode) => endKeyOf(after.path, node);
    const applied = this.shiftedInEditor.delete(after.path);
    const old = new Map([...before.tree.byLine.values()].map((node) => [key(node), node.rollup.end]));
    for (const node of after.tree.byLine.values()) {
      const was = this.oldEnds.get(key(node)) ?? old.get(key(node));
      const { end } = node.rollup;
      if (was === undefined || was === end || (applied && end !== old.get(key(node)))) this.oldEnds.delete(key(node));
      else this.oldEnds.set(key(node), was);
    }
  }

  private track(path: string): void {
    if (trackActivity(this.settings().activity, path, this.store.getProject(path), todayIso())) this.saveSoon();
  }
  changedOn(path: string, node: TaskNode): IsoDate | undefined {
    return changedOn(this.settings().activity, path, node);
  }

  undo(): Promise<EditResult> {
    return this.enqueue(async () => {
      this.edits++;
      return this.finish(await this.writer.undo());
    });
  }

  /** One at a time, so that what follows from an edit joins that edit in the undo history. */
  private enqueue(work: () => Promise<EditResult>): Promise<EditResult> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** `before` is given when a box was ticked by hand, so the store already has the new state. */
  private async run(intent: Intent, join: boolean, before?: Project): Promise<EditResult> {
    const wasDone = new Map(pathsOf(intent).map((path) => [path, isComplete(before?.path === path ? before : this.store.getProject(path))]));
    const adopted = this.adoptedBy(intent);
    const result = this.finish(await this.writer.dispatch(intent, { join }));
    this.log("edit", intent, result);
    if (!result.ok) return result;
    if (result.changed) this.edits++;
    if (intent.type === "convertProject") return result;

    let joined = join || result.changed;
    for (const { path, id } of adopted) {
      this.finish(await this.writer.dispatch({ type: "setParentProject", path, id }, { join: joined }));
      joined = true;
    }
    // A sub-project is one task in its parent, which opens and closes with it.
    for (const [path, was] of wasDone) {
      const parent = this.store.parentTask(path);
      const done = isComplete(this.store.getProject(path));
      if (!parent || done === was) continue;
      const { line, parsed } = parent.node.task;
      if (done === undefined || (parsed.status === "done") === done || parsed.status === "cancelled") continue;
      const task = { path: parent.path, line, raw: parsed.raw, id: parsed.fields.id };
      await this.run({ type: "setStatus", task, status: done ? "done" : "todo" }, joined);
      joined = true;
    }
    return result;
  }

  /** Sub-projects whose linking task ends up in another project. */
  private adoptedBy(intent: Intent): { path: string; id: string }[] {
    if (intent.type === "mergeBack") {
      const [parent, sub] = [this.store.getProject(intent.task.path), this.store.getProject(intent.subPath)];
      return parent && sub ? this.store.childrenOf(sub.meta.id).map((path) => ({ path, id: parent.meta.id })) : [];
    }
    if (intent.type !== "moveTask" && intent.type !== "promote") return [];
    const project = this.store.getProject(intent.task.path);
    const id = intent.type === "promote" ? intent.projectId : this.store.getProject(intent.to.path)?.meta.id;
    const node = project?.tree.byLine.get(intent.task.line);
    if (!project || !node || id === undefined || id === project.meta.id) return [];
    return subtree(node)
      .filter((moved) => intent.type !== "promote" || moved !== node)
      .flatMap((moved) => project.subProjects.get(moved.task.line) ?? [])
      .map((path) => ({ path, id }));
  }

  /** Shows our own write at once, instead of when Obsidian has indexed it. */
  private finish(result: EditResult): EditResult {
    if (!result.ok) new Notice(result.reason);
    for (const [path, text] of this.written) {
      if (text === null) {
        this.store.remove(path);
        this.written.delete(path);
      } else if (result.ok) this.index(path, text);
    }
    return result;
  }

  /** Brings the index in line with what is typed in the editor, before it is saved. */
  async refresh(path: string, queued = false): Promise<void> {
    await this.saveEditors(path);
    const file = this.app.vault.getFileByPath(path);
    if (!file) return;
    const text = await this.app.vault.read(file);
    if (this.texts.get(path) === text && !this.saved.has(path)) return;
    const before = this.lastSaved(path);
    this.index(path, text);
    if (this.isWorkedIn(path)) await this.editedByHand(before, this.store.getProject(path), queued);
  }

  /** Shows typed text in the views before it is saved. What follows from it, such as ticking a parent, waits for that. */
  private preview(path: string, text: string): void {
    const current = this.store.getProject(path);
    if (!current || (this.texts.get(path) === text && !this.saved.has(path))) return;
    // A half-typed project ID could be that of another project.
    const meta = parseProjectMeta(text);
    if (meta?.id !== current.meta.id || meta.parentProject !== current.meta.parentProject) return;
    if (!this.saved.has(path)) this.saved.set(path, current);
    this.store.update(path, text);
  }
  private lastSaved(path: string): Project | undefined {
    return this.saved.get(path) ?? this.store.getProject(path);
  }

  private index(path: string, text: string, items?: ListItemRef[]): void {
    this.saved.delete(path);
    this.store.update(path, text, items);
    if (this.store.getProject(path)) this.texts.set(path, text);
    else this.texts.delete(path);
  }

  private followActive(): void {
    const path = this.app.workspace.getActiveFile()?.path;
    if (this.activePath !== undefined && path !== this.activePath) this.leftAt.set(this.activePath, Date.now());
    this.activePath = path;
  }
  private isWorkedIn(path: string): boolean {
    return this.app.workspace.getActiveFile()?.path === path || Date.now() - (this.leftAt.get(path) ?? 0) < 5000;
  }

  async indexAll(): Promise<void> {
    const started = performance.now();
    await Promise.all(
      this.app.vault.getMarkdownFiles().map(async (file) => {
        this.index(file.path, await this.app.vault.cachedRead(file));
      }),
    );
    this.log(`indexed ${this.store.projects().length} projects in ${Math.round(performance.now() - started)} ms`);
  }

  private async changed(file: TFile, text: string, cache: CachedMetadata): Promise<void> {
    const { path } = file;
    const written = this.written.get(path);
    // After two quick changes, the first can be reported when the second is already written.
    if (written !== undefined && written !== text && (await this.app.vault.read(file)) !== text) return;
    this.written.delete(path);
    const before = this.lastSaved(path);
    this.index(path, text, listItems(cache));
    // Only for the note being worked in: a change synced from elsewhere was handled there.
    if (written !== text && this.isWorkedIn(path)) await this.editedByHand(before, this.store.getProject(path));
  }

  /** What a change typed or clicked in a note brings about. `queued` if it is already this edit's turn. */
  private async editedByHand(before: Project | undefined, after: Project | undefined, queued = false): Promise<void> {
    this.watchEnds(before, after);
    if (before && after && before.meta.id !== after.meta.id) void this.followNewId(before.meta.id, after.meta.id);
    const ticked = tickedTasks(before, after);
    if (before && ticked.length) await this.reconcile(before, ticked, queued);
    if (after) for (const task of filledTasks(before, after)) await this.completeFilled(after.path, task, queued);
  }

  /** Ticks a task whose progress was set to 100 by hand. */
  private async completeFilled(path: string, { line, parsed }: Task, queued: boolean): Promise<void> {
    const open = this.openBelow(path, line);
    const answer = open ? await confirmChildren(this.app, open) : "only";
    if (answer === "cancel") return;
    const intent: Intent = { type: "setStatus", task: { path, line, raw: parsed.raw, id: parsed.fields.id }, status: "done", completeChildren: answer === "all" };
    await (queued ? this.run(intent, false) : this.enqueue(() => this.run(intent, false)));
  }

  /** Sub-projects name their parent by its ID, so a changed one would leave them behind. */
  private async followNewId(oldId: string, id: string): Promise<void> {
    const children = this.store.childrenOf(oldId);
    if (!children.length || this.store.ids().has(oldId)) return;
    const agreed = await confirm(this.app, {
      title: t("Update sub-projects?"),
      text: t("The project ID changed from \"{old}\" to \"{id}\". These sub-projects still point to the old one:", { old: oldId, id }),
      items: children,
      confirmText: t("Update them"),
    });
    if (!agreed) return;
    await this.enqueue(async () => {
      let result: EditResult = { ok: true, changed: false };
      for (const [i, path] of children.entries()) {
        result = this.finish(await this.writer.dispatch({ type: "setParentProject", path, id }, { join: i > 0 }));
        if (!result.ok) break;
      }
      return result;
    });
  }

  /** Finishes what ticking boxes in the note began: dates, parents and, if wanted, open subtasks. */
  private async reconcile(before: Project, ticked: { task: Task; was: Status }[], queued: boolean): Promise<void> {
    const { path } = before;
    const inTurn = (work: () => Promise<EditResult>) => (queued ? work() : this.enqueue(work));
    const tasks = ticked.map(({ task }) => ({ path, line: task.line, raw: task.parsed.raw, id: task.parsed.fields.id }));
    const asked = ticked.map(({ task, was }, i) => ({ ref: tasks[i], was, open: task.parsed.status === "done" ? this.openBelow(path, task.line) : 0 })).filter(({ open }) => open);
    let completeChildren = false;
    if (asked.length) {
      const answer = await confirmChildren(this.app, asked.reduce((sum, { open }) => sum + open, 0));
      if (answer === "cancel") {
        for (const { ref, was } of asked) if (ref) await inTurn(() => this.run({ type: "setStatus", task: ref, status: was }, false));
        if (asked.length === ticked.length) return;
      }
      completeChildren = answer === "all";
    }
    await inTurn(() => this.run({ type: "reconcile", path, tasks, completeChildren }, false, before));
  }

  /** How many open subtasks a task has, at any depth. */
  openBelow(path: string, line: number): number {
    const node = this.store.getProject(path)?.tree.byLine.get(line);
    const isOpen = (status: Status) => status === "todo" || status === "in-progress";
    return node ? subtree(node).filter((n) => n !== node && isOpen(n.task.parsed.status)).length : 0;
  }

  private async process(path: string, change: (text: string) => string): Promise<void> {
    await this.saveEditors(path);
    await this.app.vault.process(this.file(path), change);
  }

  private async read(path: string): Promise<string> {
    await this.saveEditors(path);
    return this.app.vault.read(this.file(path));
  }

  async create(path: string, text: string): Promise<void> {
    const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    if (folder && !this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(normalizePath(folder));
    await this.app.vault.create(path, text);
  }

  private file(path: string): TFile {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`${path} does not exist`);
    return file;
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
      new Notice(t("The project ID \"{id}\" is used by {notes}. Neither is available until one of them changes.", { id, notes: paths.join(", ") }), 10_000);
    }
  }

  private log(...message: unknown[]): void {
    if (this.settings().debug) console.debug("Markdown Project Planner:", ...message);
  }
}

const endKey = (path: string, id: string | undefined, title = "") => JSON.stringify([path, id === undefined ? title : { id }]);

const endKeyOf = (path: string, { task }: TaskNode) => endKey(path, task.parsed.fields.id, task.parsed.title);

/** Whether every task that counts is done. Undefined if there are none, or no project. */
function isComplete(project: Project | undefined): boolean | undefined {
  const counted = project?.tree.roots.filter((node) => node.task.parsed.status !== "cancelled") ?? [];
  return counted.length ? counted.every((node) => node.task.parsed.status === "done") : undefined;
}

function listItems(cache: CachedMetadata): ListItemRef[] {
  return (cache.listItems ?? []).map((item) => ({ line: item.position.start.line, parent: item.parent, task: item.task }));
}

/** The task on a line of the editor, as it reads right now. */
export function taskRefAt(path: string, line: number, raw: string): TaskRef | null {
  const parsed = parseLine(raw);
  return parsed && { path, line, raw, id: parsed.fields.id };
}
