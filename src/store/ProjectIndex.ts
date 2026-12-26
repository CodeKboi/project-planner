import { completes } from "../writer/apply";
import { parseNote, parseProjectMeta } from "../lib/parser";
import { buildTree, projectRollup } from "../lib/tree";
import type { ListItemRef, Project, Rollup, Status, Task, TaskNode, TaskStore } from "../lib/types";

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

/** Every project note, parsed. Knows nothing about Obsidian or files. */
export class ProjectIndex implements TaskStore {
  /** Includes notes that share an ID, which the public methods leave out. */
  private readonly notes = new Map<string, Project>();
  private readonly listeners = new Set<(path: string) => void>();

  constructor(
    private readonly statusChars: () => Record<Status, string>,
    /** The note a wikilink leads to. */
    private readonly resolveLink: (link: string, from: string) => string | undefined = () => undefined,
  ) {}

  /** Re-reads one note. Drops it if it is no longer a project. */
  update(path: string, text: string, items?: ListItemRef[]): void {
    const meta = parseProjectMeta(text);
    if (!meta) return this.remove(path);
    const note = parseNote(text, items, this.statusChars());
    const previous = this.notes.get(path)?.meta;
    this.notes.set(path, this.derive({ path, meta, name: meta.name ?? fileName(path), note }));
    this.notify(path, previous?.id === meta.id ? [] : [previous?.id, meta.id]);
    this.refreshParents([previous?.parentProject, meta.parentProject], new Set([path]));
  }

  remove(path: string): void {
    const meta = this.notes.get(path)?.meta;
    if (!this.notes.delete(path)) return;
    this.notify(path, [meta?.id]);
    this.refreshParents([meta?.parentProject], new Set([path]));
  }

  rename(oldPath: string, path: string): void {
    const project = this.notes.get(oldPath);
    if (!project) return;
    this.notes.delete(oldPath);
    this.notes.set(path, { ...project, path, name: project.meta.name ?? fileName(path) });
    this.notify(oldPath, []);
    this.notify(path, []);
    this.refreshParents([project.meta.parentProject], new Set([path]));
  }

  /** The task in the parent project that links to this sub-project. */
  parentTask(path: string): { path: string; node: TaskNode } | undefined {
    const parentId = this.getProject(path)?.meta.parentProject;
    const parent = this.projects().find((project) => project.meta.id === parentId);
    const line = parent && [...parent.subProjects].find(([, sub]) => sub === path)?.[0];
    const node = line === undefined ? undefined : parent?.tree.byLine.get(line);
    return parent && node && { path: parent.path, node };
  }

  /** The notes whose `parent_project` is this ID. */
  childrenOf(id: string): string[] {
    return [...this.notes.values()].filter((project) => project.meta.parentProject === id).map((project) => project.path);
  }

  /** Adds the tree, with the roll-ups of the sub-projects its tasks link to. */
  private derive(base: Pick<Project, "path" | "meta" | "name" | "note">): Project {
    const subProjects = new Map<number, string>();
    const rollups = new Map<number, Rollup>();
    for (const { line, parsed } of base.note.tasks) {
      for (const link of parsed.links) {
        const path = this.resolveLink(link, base.path);
        const sub = path === undefined || path === base.path ? undefined : this.notes.get(path);
        if (!sub || sub.meta.parentProject !== base.meta.id) continue;
        subProjects.set(line, sub.path);
        const rollup = projectRollup(sub.tree);
        if (rollup) rollups.set(line, rollup);
        break;
      }
    }
    return { ...base, subProjects, tree: buildTree(base.note.tasks, rollups) };
  }

  /** A sub-project shows in its parent, and that one in its own. `seen` stops at a loop. */
  private refreshParents(ids: (string | undefined)[], seen: Set<string>): void {
    for (const project of [...this.notes.values()]) {
      if (!ids.includes(project.meta.id) || seen.has(project.path)) continue;
      seen.add(project.path);
      this.notes.set(project.path, this.derive(project));
      this.notify(project.path, []);
      this.refreshParents([project.meta.parentProject], seen);
    }
  }

  getProject(path: string): Project | undefined {
    const project = this.notes.get(path);
    return project && this.pathsOf(project.meta.id).length === 1 ? project : undefined;
  }

  /** By name, so that views don't depend on the order notes were read in. */
  projects(): Project[] {
    const shared = this.conflicts();
    return [...this.notes.values()]
      .filter((project) => !shared.has(project.meta.id))
      .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  }

  conflicts(): Map<string, string[]> {
    const paths = new Map<string, string[]>();
    for (const { path, meta } of this.notes.values()) paths.set(meta.id, [...(paths.get(meta.id) ?? []), path]);
    return new Map([...paths].filter(([, list]) => list.length > 1));
  }

  /** IDs in use, including conflicting ones. */
  ids(): Set<string> {
    return new Set([...this.notes.values()].map((project) => project.meta.id));
  }

  subscribe(listener: (path: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private pathsOf(id: string | undefined): string[] {
    return [...this.notes.values()].filter((project) => project.meta.id === id).map((project) => project.path);
  }

  /** A changed ID can create or settle a conflict, which also affects the other notes with that ID. */
  private notify(path: string, ids: (string | undefined)[]): void {
    for (const changed of new Set([path, ...ids.flatMap((id) => this.pathsOf(id))])) {
      for (const listener of [...this.listeners]) listener(changed);
    }
  }
}

/** Tasks whose box was changed by hand between two versions of a note. Empty if tasks were also added, removed or replaced. */
export function tickedTasks(before: Project | undefined, after: Project | undefined): { task: Task; was: Status }[] {
  const [old, now] = [before?.note.tasks, after?.note.tasks];
  if (!old || !now || old.length !== now.length) return [];
  const changed = now.flatMap((task, i) => {
    const previous = old[i];
    return previous && previous.parsed.status !== task.parsed.status ? [{ task, was: previous.parsed.status, title: previous.parsed.title }] : [];
  });
  return changed.every(({ task, title }) => task.parsed.title === title) ? changed.map(({ task, was }) => ({ task, was })) : [];
}

/** Open tasks whose progress was raised to 100 by hand. Not if lines were added or removed. */
export function filledTasks(before: Project | undefined, after: Project | undefined): Task[] {
  const [old, now] = [before?.note.tasks, after?.note.tasks];
  if (!old || !now || old.length !== now.length) return [];
  return now.filter((task, i) => {
    const previous = old[i]?.parsed;
    return previous?.title === task.parsed.title && previous.status === task.parsed.status && completes(previous, { progress: task.parsed.fields.progress });
  });
}
