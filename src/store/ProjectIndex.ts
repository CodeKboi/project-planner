import { parseNote, parseProjectMeta } from "../lib/parser";
import { buildTree } from "../lib/tree";
import type { ListItemRef, Project, Status, Task, TaskStore } from "../lib/types";

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

/** Every project note, parsed. Knows nothing about Obsidian or files. */
export class ProjectIndex implements TaskStore {
  /** Includes notes that share an ID, which the public methods leave out. */
  private readonly notes = new Map<string, Project>();
  private readonly listeners = new Set<(path: string) => void>();

  constructor(private readonly statusChars: () => Record<Status, string>) {}

  /** Re-reads one note. Drops it if it is no longer a project. */
  update(path: string, text: string, items?: ListItemRef[]): void {
    const meta = parseProjectMeta(text);
    if (!meta) return this.remove(path);
    const note = parseNote(text, items, this.statusChars());
    const previous = this.notes.get(path)?.meta.id;
    this.notes.set(path, { path, meta, name: meta.name ?? fileName(path), note, tree: buildTree(note.tasks), subProjects: new Map() });
    this.notify(path, previous === meta.id ? [] : [previous, meta.id]);
  }

  remove(path: string): void {
    const id = this.notes.get(path)?.meta.id;
    if (this.notes.delete(path)) this.notify(path, [id]);
  }

  rename(oldPath: string, path: string): void {
    const project = this.notes.get(oldPath);
    if (!project) return;
    this.notes.delete(oldPath);
    this.notes.set(path, { ...project, path, name: project.meta.name ?? fileName(path) });
    this.notify(oldPath, []);
    this.notify(path, []);
  }

  getProject(path: string): Project | undefined {
    const project = this.notes.get(path);
    return project && this.pathsOf(project.meta.id).length === 1 ? project : undefined;
  }

  projects(): Project[] {
    return [...this.notes.keys()].flatMap((path) => this.getProject(path) ?? []);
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
