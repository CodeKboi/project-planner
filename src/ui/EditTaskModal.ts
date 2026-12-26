import { type App, Modal, Notice } from "obsidian";
import { mount, unmount } from "svelte";
import { t } from "../lib/i18n";
import { subtree } from "../lib/tree";
import type {
  FieldEdits,
  FieldKey,
  Intent,
  PlannerApi,
  Priority,
  Project,
  Status,
  TaskNode,
  TaskRef,
} from "../lib/types";
import EditTask from "./EditTask.svelte";

/** A task as it was last seen. Links read from an ID alone have line -1 and no text. */
export interface TaskLink {
  id?: string;
  line: number;
  raw: string;
  title: string;
}

/** Form state of the Details tab. Unreadable fields are left empty, so they count as untouched. */
export interface Draft {
  text: string;
  status: Status;
  start: string;
  end: string;
  due: string;
  scheduled: string;
  progress: number | null;
  priority: Priority | "";
  starred: boolean;
  people: string;
  hours: number | null;
  hoursPerDay: number | null;
  parent: TaskLink | null;
  dependsOn: TaskLink[];
  /** Unreadable fields the user chose to remove. */
  removed: FieldKey[];
}

export interface EditPlan {
  /** Null when nothing changed that the edit intent can carry. */
  edit: { text?: string; status?: Status; fields?: FieldEdits } | null;
  /** Chosen tasks that have no ID yet, so they need their own intents. */
  dependencies: TaskLink[];
  parent: TaskLink | null;
}

const byId = (id: string): TaskLink => ({ id, line: -1, raw: "", title: "" });
export const linkKey = (link: TaskLink): string => link.id ?? `${link.line}:${link.raw}`;
export const linkTo = ({ task }: TaskNode): TaskLink => ({
  id: task.parsed.fields.id,
  line: task.line,
  raw: task.parsed.raw,
  title: task.parsed.title,
});

export function splitNames(text: string): string[] {
  return [...new Set(text.split(",").map((name) => name.trim()).filter(Boolean))];
}

export function draftOf(node: TaskNode): Draft {
  const { title, status, fields } = node.task.parsed;
  return {
    text: title,
    status,
    start: fields.start ?? "",
    end: fields.end ?? "",
    due: fields.due ?? "",
    scheduled: fields.scheduled ?? "",
    progress: fields.progress ?? null,
    priority: fields.priority ?? "",
    starred: fields.starred ?? false,
    people: (fields.people ?? []).join(", "),
    hours: fields.hours ?? null,
    hoursPerDay: fields.hoursPerDay ?? null,
    parent: fields.parent ? byId(fields.parent) : null,
    dependsOn: (fields.dependsOn ?? []).map(byId),
    removed: [],
  };
}

/** A form value in the shape it is compared in and written as. */
function clean(draft: Draft, key: keyof Draft): unknown {
  switch (key) {
    case "text":
      return draft.text.replace(/\s+/g, " ").trim();
    case "people":
      return splitNames(draft.people);
    case "parent":
      return draft.parent && linkKey(draft.parent);
    case "dependsOn":
      return draft.dependsOn.map(linkKey);
    default:
      return draft[key];
  }
}
const differs = (a: Draft, b: Draft, key: keyof Draft): boolean =>
  JSON.stringify(clean(a, key)) !== JSON.stringify(clean(b, key));

/** Turns what differs between the note and the form into edits. */
export function planEdit(base: Draft, draft: Draft): EditPlan {
  const changed = (key: keyof Draft): boolean => differs(base, draft, key);
  const fields: FieldEdits = Object.fromEntries(draft.removed.map((key) => [key, null]));
  for (const key of ["start", "end", "due", "scheduled"] as const) if (changed(key)) fields[key] = draft[key] || null;
  for (const key of ["progress", "hours", "hoursPerDay"] as const) if (changed(key)) fields[key] = draft[key];
  if (changed("priority")) fields.priority = draft.priority || null;
  if (changed("starred")) fields.starred = draft.starred || null;
  const people = splitNames(draft.people);
  if (changed("people")) fields.people = people.length ? people : null;

  const ids = draft.dependsOn.flatMap((link) => link.id ?? []);
  if (ids.join() !== base.dependsOn.map((link) => link.id).join()) fields.dependsOn = ids.length ? ids : null;
  const parent = changed("parent") ? draft.parent : null;
  if (changed("parent") && (!parent || parent.id)) fields.parent = parent?.id ?? null;

  const edit: EditPlan["edit"] = {};
  if (changed("text")) edit.text = clean(draft, "text") as string;
  if (changed("status")) edit.status = draft.status;
  if (Object.keys(fields).length) edit.fields = fields;
  return {
    edit: Object.keys(edit).length ? edit : null,
    dependencies: draft.dependsOn.filter((link) => !link.id),
    parent: parent && !parent.id ? parent : null,
  };
}

/** Carries unsaved edits over to the task as it is now. Untouched fields take the new values. */
export function rebase(base: Draft, draft: Draft, next: Draft, project: Project, invalid: FieldKey[]): Draft {
  const result: Draft = { ...next };
  const keep = <K extends keyof Draft>(key: K): void => {
    if (differs(base, draft, key)) result[key] = draft[key];
  };
  for (const key of Object.keys(next) as (keyof Draft)[]) keep(key);
  const fresh = (link: TaskLink): TaskLink => {
    const node = link.id ? undefined : findTask(project, link);
    return node ? linkTo(node) : link;
  };
  if (result.parent) result.parent = fresh(result.parent);

  // Dependencies are carried over one by one, so an outside change is not undone.
  const keys = (links: TaskLink[]): Set<string> => new Set(links.map(linkKey));
  const [before, wanted, now] = [keys(base.dependsOn), keys(draft.dependsOn), keys(next.dependsOn)];
  result.dependsOn = [
    ...next.dependsOn.filter((link) => wanted.has(linkKey(link)) || !before.has(linkKey(link))),
    ...draft.dependsOn
      .filter((link) => !before.has(linkKey(link)))
      .map(fresh)
      .filter((link) => !now.has(linkKey(link))),
  ];
  result.removed = draft.removed.filter((key) => invalid.includes(key));
  return result;
}

/**
 * Finds a task again: by ID, by exact text nearest the old line, or on the same line with the
 * same title (its fields or status changed). `ownEdit` trusts the line even if the title changed.
 */
export function findTask(project: Project, link: TaskLink, ownEdit = false): TaskNode | undefined {
  const { tasks } = project.note;
  const nearest = (list: typeof tasks): (typeof tasks)[number] | undefined =>
    [...list].sort((a, b) => Math.abs(a.line - link.line) - Math.abs(b.line - link.line))[0];
  const exact = (list: typeof tasks): typeof tasks => list.filter((t) => t.parsed.raw === link.raw);
  const sameId = link.id ? tasks.filter((t) => t.parsed.fields.id === link.id) : [];
  const here = tasks.find((t) => t.line === link.line);
  const found =
    nearest(exact(sameId)) ??
    nearest(sameId) ??
    (ownEdit ? here : undefined) ??
    nearest(exact(tasks)) ??
    (here?.parsed.title === link.title ? here : undefined);
  return found && project.tree.byLine.get(found.line);
}

export const isOpen = ({ task }: TaskNode): boolean =>
  task.parsed.status === "todo" || task.parsed.status === "in-progress";
export const countOpen = (node: TaskNode): number => subtree(node).slice(1).filter(isOpen).length;

/** Everything `node` has to wait for, including itself: its subtree, and blockers of it and its ancestors. */
function waitsFor(node: TaskNode, seen = new Set<TaskNode>()): Set<TaskNode> {
  if (seen.has(node)) return seen;
  seen.add(node);
  for (const child of node.children) waitsFor(child, seen);
  for (let at: TaskNode | null = node; at; at = at.parent) for (const blocker of at.blockers) waitsFor(blocker, seen);
  return seen;
}

/** Tasks that can become a blocker or the parent of `node` without creating a cycle. */
export function candidates(project: Project, node: TaskNode, as: "blocker" | "parent"): TaskNode[] {
  const own = subtree(node);
  const inNoteOrder = project.note.tasks.flatMap((task) => project.tree.byLine.get(task.line) ?? []);
  return inNoteOrder.filter((other) => {
    if (as === "parent") return !own.includes(other) && !node.blockers.includes(other);
    const waits = waitsFor(other);
    return !own.some((task) => waits.has(task));
  });
}

/** The link between the form and the store: always knows the freshest version of the task. */
export class TaskSession {
  private constructor(
    readonly app: App,
    readonly api: PlannerApi,
    readonly path: string,
    public project: Project,
    public node: TaskNode,
  ) {}

  static start(app: App, api: PlannerApi, path: string, line: number): TaskSession | null {
    const project = api.store.getProject(path);
    const node = project?.tree.byLine.get(line);
    return project && node ? new TaskSession(app, api, path, project, node) : null;
  }

  private sending = false;

  /** Re-reads the task. False if it is gone. */
  refresh(): boolean {
    const project = this.api.store.getProject(this.path);
    const node = project && (this.sameTask(project) ?? findTask(project, linkTo(this.node), this.sending));
    if (!project || !node) return false;
    this.project = project;
    this.node = node;
    return true;
  }

  /** If its line is the only one that reads differently, it is still this task, whatever it says now. */
  private sameTask(project: Project): TaskNode | undefined {
    const [old, now] = [this.project.note.tasks, project.note.tasks];
    const at = old.findIndex(({ line }) => line === this.node.task.line);
    const rest = old.length === now.length && old.every(({ parsed }, i) => i === at || parsed.raw === now[i]?.parsed.raw);
    const task = rest ? now[at] : undefined;
    return task && project.tree.byLine.get(task.line);
  }

  ref({ task }: TaskNode = this.node): TaskRef {
    return { path: this.path, line: task.line, raw: task.parsed.raw, id: task.parsed.fields.id };
  }

  find(link: TaskLink): TaskNode | undefined {
    return (link.id && this.project.tree.byId.get(link.id)) || findTask(this.project, link);
  }

  /** Edits with the same `step` are undone together. `after` runs while the edit still counts as ours, so a changed line is recognised. */
  async send(intent: Intent, after: () => void, step?: symbol): Promise<boolean> {
    this.sending = true;
    try {
      return (await this.api.dispatch(intent, { step })).ok;
    } finally {
      after();
      this.sending = false;
    }
  }
}

export class EditTaskModal extends Modal {
  private view?: ReturnType<typeof mount>;

  constructor(
    app: App,
    private readonly api: PlannerApi,
    private readonly path: string,
    private readonly line: number,
  ) {
    super(app);
  }

  onOpen(): void {
    const session = TaskSession.start(this.app, this.api, this.path, this.line);
    if (!session) {
      new Notice(t("There is no project task on this line."));
      this.close();
      return;
    }
    this.setTitle(t("Edit task"));
    this.view = mount(EditTask, { target: this.contentEl, props: { session, close: () => this.close() } });
  }

  onClose(): void {
    if (this.view) void unmount(this.view);
    this.view = undefined;
    this.contentEl.empty();
  }
}
