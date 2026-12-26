import { t } from "./i18n";
import { unreadable } from "./parser";
import type { IsoDate, Rollup, Task, TaskNode, TaskTree, TaskWarning, WarningKind } from "./types";

type Warn = (kind: WarningKind, node: TaskNode, message: string) => void;

/**
 * Builds the task tree, resolves IDs and computes roll-ups. Expects tasks in note order.
 * `linked` holds the roll-ups of sub-project notes, by the line of the task that links to them.
 */
export function buildTree(tasks: Task[], linked?: Map<number, Rollup>): TaskTree {
  const nodes = tasks.map(createNode);
  const byLine = new Map(nodes.map((node) => [node.task.line, node]));
  const byId = new Map<string, TaskNode>();
  const warnings: TaskWarning[] = [];
  const warn: Warn = (kind, node, message) => warnings.push({ kind, line: node.task.line, message });

  for (const node of nodes) {
    const { fields, invalid } = node.task.parsed;
    for (const key of new Set(invalid)) warn("invalid-field", node, t("The {field} value “{value}” can’t be read", { field: key, value: unreadable(node.task.parsed, key) ?? "" }));
    if (fields.id === undefined) continue;
    if (byId.has(fields.id)) warn("duplicate-id", node, t("ID \"{id}\" is already used in this note", { id: fields.id }));
    else byId.set(fields.id, node);
  }

  resolveParents(nodes, byLine, byId, warn);
  resolveDependencies(nodes, byId, warn);
  warnDependencyCycles(nodes, warn);

  const roots = nodes.filter((node) => !node.parent);
  const topDown = [...roots];
  // The array grows while it is walked, which makes this breadth-first.
  for (const node of topDown) {
    for (const child of node.children) {
      child.depth = node.depth + 1;
      topDown.push(child);
    }
  }
  for (const node of topDown.reverse()) {
    node.rollup = rollUp(node, linked?.get(node.task.line));
    warnChildDates(node, warn);
  }

  warnings.sort((a, b) => a.line - b.line);
  return { roots, byLine, byId, warnings };
}

/** A whole project as if it were one task. Undefined for a project without open or done tasks. */
export function projectRollup({ roots }: TaskTree): Rollup | undefined {
  const children = roots.filter((node) => node.task.parsed.status !== "cancelled");
  if (!children.length) return undefined;
  return { progress: averageProgress(children), progressRolledUp: true, ...spanOf(children), datesRolledUp: true, ...countDone(children) };
}

/** The node followed by all its descendants, parents before children. */
export function subtree(node: TaskNode): TaskNode[] {
  const result: TaskNode[] = [];
  const stack = [node];
  for (let next = stack.pop(); next; next = stack.pop()) {
    result.push(next);
    for (let i = next.children.length - 1; i >= 0; i--) {
      const child = next.children[i];
      if (child) stack.push(child);
    }
  }
  return result;
}

/** The node's own blockers, then those inherited from its ancestors. */
export function effectiveBlockers(node: TaskNode): TaskNode[] {
  const blockers = new Set<TaskNode>();
  for (let next: TaskNode | null = node; next; next = next.parent) {
    for (const blocker of next.blockers) blockers.add(blocker);
  }
  return [...blockers];
}

/** True while any effective blocker, or anything in its subtree, is still open. */
export function isBlocked(node: TaskNode): boolean {
  return effectiveBlockers(node).some((blocker) => subtree(blocker).some(isOpen));
}

function isOpen({ task }: TaskNode): boolean {
  return task.parsed.status === "todo" || task.parsed.status === "in-progress";
}

function createNode(task: Task): TaskNode {
  const rollup: Rollup = { progressRolledUp: false, datesRolledUp: false, childDone: 0, childTotal: 0 };
  return { task, parent: null, children: [], depth: 0, blockers: [], dependents: [], rollup };
}

/* ---------- hierarchy ---------- */

function resolveParents(
  nodes: TaskNode[],
  byLine: Map<number, TaskNode>,
  byId: Map<string, TaskNode>,
  warn: Warn,
): void {
  const linked = new Set<TaskNode>();
  for (const node of nodes) {
    const { nestedUnder, parsed } = node.task;
    const nested = nestedUnder === null ? undefined : byLine.get(nestedUnder);
    const id = parsed.fields.parent;
    const target = id === undefined ? undefined : byId.get(id);
    if (id !== undefined && !target) warn("broken-parent", node, t("No task with ID \"{id}\" in this note", { id }));
    if (nested && target && nested !== target) {
      warn("parent-conflict", node, t("Nested under another task than its parent link \"{id}\"; nesting is used", { id: id ?? "" }));
    }
    node.parent = nested ?? target ?? null;
    if (!nested && target) linked.add(node);
  }

  cutParentCycles(nodes, linked, warn);

  for (const node of nodes) if (!linked.has(node)) node.parent?.children.push(node);
  for (const node of linked) node.parent?.children.push(node);
}

/** Drops the last link of each cycle. Nodes have one parent, so cycles never share a node. */
function cutParentCycles(nodes: TaskNode[], linked: Set<TaskNode>, warn: Warn): void {
  const visitedFrom = new Map<TaskNode, TaskNode>();
  for (const origin of nodes) {
    let node: TaskNode | null = origin;
    while (node && !visitedFrom.has(node)) {
      visitedFrom.set(node, origin);
      node = node.parent;
    }
    if (!node || visitedFrom.get(node) !== origin) continue;

    let last = node;
    for (let next = node.parent; next && next !== node; next = next.parent) {
      if (linked.has(next) && (!linked.has(last) || next.task.line > last.task.line)) last = next;
    }
    last.parent = null;
    warn("parent-cycle", last, t("This parent link would make the task its own ancestor, so it is ignored"));
  }
}

/* ---------- dependencies ---------- */

function resolveDependencies(nodes: TaskNode[], byId: Map<string, TaskNode>, warn: Warn): void {
  for (const node of nodes) {
    for (const id of new Set(node.task.parsed.fields.dependsOn)) {
      const blocker = byId.get(id);
      if (blocker) {
        node.blockers.push(blocker);
        blocker.dependents.push(node);
      } else {
        warn("broken-dependency", node, t("No task with ID \"{id}\" in this note", { id }));
      }
    }
  }
}

interface Vertex {
  waitsOn: Vertex[];
  next: number;
  index: number;
  low: number;
  component: Vertex | null;
}

/**
 * Warns on each task with a dependency that can never be satisfied. Every task is
 * split into a start and a finish, because the hierarchy adds waits of its own: a
 * parent finishes after its children, and a child starts no sooner than its parent.
 */
function warnDependencyCycles(nodes: TaskNode[], warn: Warn): void {
  const vertex = (): Vertex => ({ waitsOn: [], next: 0, index: -1, low: -1, component: null });
  const start = new Map(nodes.map((node) => [node, vertex()]));
  const finish = new Map(nodes.map((node) => [node, vertex()]));
  const link = (from: Vertex | undefined, to: Vertex | undefined) => {
    if (from && to) from.waitsOn.push(to);
  };
  for (const node of nodes) {
    link(finish.get(node), start.get(node));
    for (const blocker of node.blockers) link(start.get(node), finish.get(blocker));
    if (node.parent) {
      link(finish.get(node.parent), finish.get(node));
      link(start.get(node), start.get(node.parent));
    }
  }

  markComponents([...start.values(), ...finish.values()]);

  for (const node of nodes) {
    const component = start.get(node)?.component;
    const blocker = node.blockers.find((other) => finish.get(other)?.component === component);
    if (blocker) {
      warn("dependency-cycle", node, t("Waits on \"{task}\", which in turn waits on this task", { task: blocker.task.parsed.title }));
    }
  }
}

/** Tarjan's strongly connected components, with an explicit stack so depth is no limit. */
function markComponents(vertices: Vertex[]): void {
  let count = 0;
  const pending: Vertex[] = [];
  for (const root of vertices) {
    if (root.index >= 0) continue;
    const path = [root];
    for (let v = path[0]; v; v = path[path.length - 1]) {
      if (v.index < 0) {
        v.index = v.low = count++;
        pending.push(v);
      }
      const target = v.waitsOn[v.next++];
      if (target) {
        if (target.index < 0) path.push(target);
        else if (!target.component) v.low = Math.min(v.low, target.index);
        continue;
      }
      path.pop();
      const previous = path[path.length - 1];
      if (previous) previous.low = Math.min(previous.low, v.low);
      if (v.low === v.index) {
        while (!v.component) {
          const member = pending.pop();
          if (member) member.component = v;
        }
      }
    }
  }
}

/* ---------- roll-ups ---------- */

function countedChildren(node: TaskNode): TaskNode[] {
  return node.children.filter((child) => child.task.parsed.status !== "cancelled");
}

/** Needs the children's roll-ups to be in place. */
function rollUp(node: TaskNode, linked?: Rollup): Rollup {
  const { fields, status } = node.task.parsed;
  const children = countedChildren(node);
  const isParent = children.length > 0;

  const own = { start: fields.start, end: fields.end ?? fields.due };
  // Subtasks in this note come first; promoting a task moves all of them to the linked one.
  const fromLink = isParent ? undefined : linked;
  const span = fromLink ? { start: fromLink.start, end: fromLink.end } : spanOf(children);
  const datesRolledUp = !fields.start && !fields.end && Boolean(span.start ?? span.end);

  return {
    progress: isParent ? averageProgress(children) : fromLink ? fromLink.progress : status === "done" ? 100 : fields.progress,
    progressRolledUp: isParent || fromLink !== undefined,
    ...(datesRolledUp ? span : own),
    datesRolledUp,
    ...(fromLink ? { childDone: fromLink.childDone, childTotal: fromLink.childTotal } : countDone(children)),
  };
}

function spanOf(nodes: TaskNode[]): { start: IsoDate | undefined; end: IsoDate | undefined } {
  return {
    start: extreme(nodes.map((node) => node.rollup.start), (a, b) => a < b),
    end: extreme(nodes.map((node) => node.rollup.end), (a, b) => a > b),
  };
}
const countDone = (nodes: TaskNode[]) => ({
  childDone: nodes.filter((node) => node.task.parsed.status === "done").length,
  childTotal: nodes.length,
});

function averageProgress(children: TaskNode[]): number {
  const hours = children.map((child) => child.task.parsed.fields.hours ?? 0);
  const weighted = hours.every((value) => value > 0);
  let sum = 0;
  let total = 0;
  children.forEach((child, i) => {
    const weight = weighted ? (hours[i] ?? 0) : 1;
    sum += weight * (child.rollup.progress ?? 0);
    total += weight;
  });
  return sum / total;
}

function extreme(dates: (IsoDate | undefined)[], wins: (a: IsoDate, b: IsoDate) => boolean): IsoDate | undefined {
  return dates.reduce((best, date) => (date && (!best || wins(date, best)) ? date : best), undefined);
}

function warnChildDates(parent: TaskNode, warn: Warn): void {
  const own = parent.task.parsed.fields;
  const hasOwnDates = Boolean(own.start ?? own.end);
  const { start: from, end: to } = parent.rollup;

  for (const child of countedChildren(parent)) {
    const { due, end } = child.task.parsed.fields;
    const { rollup } = child;
    const dueLate = Boolean(due && own.due && due > own.due);
    if (dueLate) {
      warn("child-due-after-parent", child, t("Due {due}, after its parent's due date {parentDue}", { due: due ?? "", parentDue: own.due ?? "" }));
    }
    if (!hasOwnDates) continue;

    // With both ends borrowed from due, a late end is the warning above again.
    const repeatsDue = dueLate && !own.end && !end && rollup.end === due;
    const outside = [rollup.start, repeatsDue ? undefined : rollup.end].some(
      (date) => date && ((from && date < from) || (to && date > to)),
    );
    if (outside) {
      warn("child-outside-parent-dates", child, t("Falls outside its parent's dates ({from} to {to})", { from: from ?? "…", to: to ?? "…" }));
    }
  }
}
