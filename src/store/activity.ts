import type { IsoDate, Project, TaskNode } from "../lib/types";

/** By project note, then by hash of the line. Only hashes, so that no task text ends up in the plugin's data. */
export type ActivityLog = Record<string, Record<string, IsoDate>>;

/** FNV-1a. A clash would only make a task seem to have changed earlier. */
export function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  return (value >>> 0).toString(36);
}
const keyOf = ({ task }: TaskNode) => hash(task.parsed.raw.trim());

/** Notes the day on which the line of each task in progress was first seen as it is now. Returns whether anything changed. */
export function trackActivity(log: ActivityLog, path: string, project: Project | undefined, today: IsoDate): boolean {
  const old = log[path] ?? {};
  const now: Record<string, IsoDate> = {};
  for (const node of project?.tree.byLine.values() ?? []) {
    if (node.task.parsed.status === "in-progress") now[keyOf(node)] = old[keyOf(node)] ?? today;
  }
  const keys = Object.keys(now);
  if (keys.length === Object.keys(old).length && keys.every((key) => key in old)) return false;
  if (keys.length) log[path] = now;
  else delete log[path];
  return true;
}

export const changedOn = (log: ActivityLog, path: string, node: TaskNode): IsoDate | undefined => log[path]?.[keyOf(node)];
