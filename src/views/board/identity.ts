import type { Project, TaskNode } from "../../lib/types";

interface Known {
  uid: string;
  line: number;
  title: string;
  id: string | undefined;
}

/**
 * Follows tasks from one version of a note to the next. A line number changes when something is added
 * above, and what is being typed in a card or unfolded under it must stay with its task.
 */
export class TaskIds {
  private readonly byPath = new Map<string, { project: Project; uids: Map<number, string>; known: Known[] }>();
  private last = 0;

  of(project: Project, node: TaskNode): string {
    return this.read(project).get(node.task.line) ?? "";
  }

  private read(project: Project): Map<number, string> {
    const previous = this.byPath.get(project.path);
    if (previous?.project === project) return previous.uids;

    const left = new Set(previous?.known);
    const uids = new Map<number, string>();
    let open = project.note.tasks.map(({ line, parsed }) => ({ line, title: parsed.title, id: parsed.fields.id }));
    type Now = (typeof open)[number];
    const match = (same: (old: Known, now: Now) => boolean) => {
      open = open.filter((now) => {
        const old = [...left].find((candidate) => same(candidate, now));
        if (!old) return true;
        left.delete(old);
        uids.set(now.line, old.uid);
        return false;
      });
    };
    if (left.size) {
      const unchanged = new Map([...left].map((old) => [`${old.line} ${old.title}`, old]));
      open = open.filter((now) => {
        const old = unchanged.get(`${now.line} ${now.title}`);
        if (!old || old.id !== now.id) return true;
        left.delete(old);
        uids.set(now.line, old.uid);
        return false;
      });
      match((old, now) => now.id !== undefined && old.id === now.id);
      match((old, now) => old.title === now.title);
      // Only its text was changed.
      if (left.size === open.length) match(() => true);
      else match((old, now) => old.line === now.line);
    }
    for (const now of open) uids.set(now.line, `t${++this.last}`);

    const known = project.note.tasks.map(({ line, parsed }) => ({
      uid: uids.get(line) ?? "",
      line,
      title: parsed.title,
      id: parsed.fields.id,
    }));
    this.byPath.set(project.path, { project, uids, known });
    return uids;
  }
}
