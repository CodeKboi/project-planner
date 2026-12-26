import type { Project, TaskNode } from "../../lib/types";

interface Known {
  uid: string;
  line: number;
  raw: string;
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
    // A renamed note comes with another path, but what was read from it is the same object.
    const previous = this.byPath.get(project.path) ?? [...this.byPath.values()].find((old) => old.project.note === project.note);
    if (previous?.project === project) return previous.uids;

    const left = new Set(previous?.known);
    const uids = new Map<number, string>();
    let open = project.note.tasks.map(({ line, parsed }) => ({ line, raw: parsed.raw, title: parsed.title, id: parsed.fields.id }));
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
      // Most edits touch one place, so what reads the same up to there and from there on is the same.
      const before = previous?.known ?? [];
      const keep = (old: Known, now: Now) => {
        left.delete(old);
        uids.set(now.line, old.uid);
      };
      let start = 0;
      for (let old = before[0], now = open[0]; old && now && old.raw === now.raw; old = before[++start], now = open[start]) keep(old, now);
      let end = 0;
      for (;;) {
        const [old, now] = [before[before.length - 1 - end], open[open.length - 1 - end]];
        if (!old || !now || old.raw !== now.raw || !left.has(old) || uids.has(now.line)) break;
        keep(old, now);
        end++;
      }
      open = open.slice(start, open.length - end);
      match((old, now) => old.raw === now.raw && old.line === now.line);
      match((old, now) => old.raw === now.raw);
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
      raw: parsed.raw,
      title: parsed.title,
      id: parsed.fields.id,
    }));
    this.byPath.set(project.path, { project, uids, known });
    return uids;
  }
}
