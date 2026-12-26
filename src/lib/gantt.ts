import { unreadable } from "./parser";
import { daysBetween, isWorkingDay, shiftDate } from "./dates";
import type { Bar, GanttChart, GanttEngine, GanttLink, GanttOptions, GanttRow, GanttWarning, GroupRow, Suggested } from "./ganttTypes";
import { t } from "./i18n";
import { effectiveBlockers, subtree } from "./tree";
import type { IsoDate, Project, Status, TaskNode } from "./types";

const STATUSES: [Status, string][] = [["todo", t("To do")], ["in-progress", t("In progress")], ["done", t("Done")], ["cancelled", t("Cancelled")]];
const DEFAULT_HOURS_PER_DAY = 8;
/** Longest suggested length in days, so that a typo in the hours can't stretch the chart without end. */
const MAX_LENGTH = 3650;

/** What is known about one project's tasks, whether they show or not. */
interface Plan {
  project: Project;
  /** Every task, parents before their children. */
  nodes: TaskNode[];
  shown: Set<TaskNode>;
  /** Row keys without the group. */
  keys: Map<TaskNode, string>;
  uids: Map<TaskNode, string>;
  bars: Map<TaskNode, Bar>;
  /** Latest end among the open tasks of each subtree, without suggestions. */
  knownEnds: Map<TaskNode, IsoDate>;
  suggestions: Suggested[];
}

/** A row's contents. Sections are the only groups inside a group. */
interface GroupContent {
  row: Omit<GroupRow, "collapsed" | "count">;
  roots: { plan: Plan; node: TaskNode }[];
  sections: GroupContent[];
}

export const buildGantt: GanttEngine["buildGantt"] = (projects, options) => {
  const plans = projects.map((project) => planProject(project, options));
  const groups = options.groupBy === "project" ? plans.map(projectGroup) : valueGroups(plans, options.groupBy);
  const { rows, rowOf, opened } = layOutRows(groups, plans, options);
  const all = [...plans, ...opened];
  return {
    rows,
    links: all.flatMap((plan) => linksOf(plan, rowOf)),
    range: rangeOf(plans, opened, options),
    suggestions: all.flatMap((plan) => plan.suggestions),
  };
};

/* ---------- tasks ---------- */

const statusOf = (node: TaskNode) => node.task.parsed.status;
const isOpen = (node: TaskNode) => statusOf(node) === "todo" || statusOf(node) === "in-progress";
/** Cancelled subtasks don't count for their parent, as in the roll-ups. */
const countedChildren = (node: TaskNode) => node.children.filter((child) => statusOf(child) !== "cancelled");
const later = (a: IsoDate | undefined, b: IsoDate | undefined) => (a === undefined || (b !== undefined && b > a) ? b : a);

function isWithin(node: TaskNode, ancestor: TaskNode): boolean {
  for (let next: TaskNode | null = node; next; next = next.parent) if (next === ancestor) return true;
  return false;
}

/** Waiting on one's own parent or subtask is a circle, which says nothing about dates. */
const canWaitOn = (node: TaskNode, blocker: TaskNode) => !isWithin(node, blocker) && !isWithin(blocker, node);

function planProject(project: Project, options: GanttOptions): Plan {
  const nodes = project.tree.roots.flatMap(subtree);
  const bottomUp = [...nodes].reverse();
  const bars = new Map<TaskNode, Bar>();
  const knownEnds = new Map<TaskNode, IsoDate>();
  for (const node of bottomUp) {
    const bar = datedBar(node, bars, options);
    if (bar) bars.set(node, bar);
    let end = isOpen(node) ? bar?.end : undefined;
    for (const child of node.children) end = later(end, knownEnds.get(child));
    if (end !== undefined) knownEnds.set(node, end);
  }
  const suggestions = suggestDates(project, nodes, bars, options);
  spanSuggestions(bottomUp, bars);

  const uids = new Map<TaskNode, string>();
  const keys = new Map<TaskNode, string>();
  const used = new Set<string>();
  for (const node of project.tree.byLine.values()) {
    const uid = options.uidOf(project, node);
    let key = `${project.path}:${uid}`;
    // Two identical lines may share their uid.
    for (let i = 2; used.has(key); i++) key = `${project.path}:${uid}~${i}`;
    used.add(key);
    uids.set(node, uid);
    keys.set(node, key);
  }
  return { project, nodes, shown: findShown(bottomUp, options), keys, uids, bars, knownEnds, suggestions };
}

function passes(node: TaskNode, { showDone, showCancelled }: GanttOptions): boolean {
  const status = statusOf(node);
  return status === "done" ? showDone : status === "cancelled" ? showCancelled : true;
}

/** Tasks the filters let through. A finished parent stays while anything below it shows. */
function findShown(bottomUp: TaskNode[], options: GanttOptions): Set<TaskNode> {
  const shown = new Set<TaskNode>();
  for (const node of bottomUp) {
    if (passes(node, options) || node.children.some((child) => shown.has(child))) shown.add(node);
  }
  return shown;
}

/* ---------- bars ---------- */

/** Moves a date, except near the ends of the calendar, where dates can't be calculated with. */
function move(date: IsoDate, days: number, working: boolean): IsoDate {
  return date < "0100" || date > "9900" ? date : shiftDate(date, days, working);
}

/** Suggested length in days, from the hours. */
function lengthOf(node: TaskNode): number {
  const { hours = 0, hoursPerDay = 0 } = node.task.parsed.fields;
  // The margin keeps 4.8 h at 1.6 h a day from becoming four days.
  const days = Math.ceil(hours / (hoursPerDay > 0 ? hoursPerDay : DEFAULT_HOURS_PER_DAY) - 1e-9);
  return Math.min(Math.max(days, 1), MAX_LENGTH);
}

function makeBar(node: TaskNode, kind: Bar["kind"], from: IsoDate, to: IsoDate, guessed: Bar["guessed"] = null): Bar {
  const [start, end] = from <= to ? [from, to] : [to, from];
  const { due } = node.task.parsed.fields;
  const progress = Math.min(Math.max(node.rollup.progress ?? 0, 0), 100);
  return { kind, start, end, guessed, progress, late: isOpen(node) && due !== undefined && end > due };
}

/** The bar of a task that has dates, its own or from its subtasks. Needs the bars of its children. */
function datedBar(node: TaskNode, bars: Map<TaskNode, Bar>, { workingDays }: GanttOptions): Bar | null {
  const { start, end, datesRolledUp } = node.rollup;
  if (start === undefined && end === undefined) return null;
  const guessed = start === undefined ? "start" : end === undefined ? "end" : null;
  if (datesRolledUp) {
    // From the children's bars instead of the roll-up, so that it also covers the sides that were guessed.
    const span = spanOf(countedChildren(node).map((child) => bars.get(child)));
    if (span) return makeBar(node, "rollup", span.start, span.end, guessed);
  }
  const steps = lengthOf(node) - 1;
  const from = start ?? move(end ?? "", -steps, workingDays);
  const to = end ?? move(from, steps, workingDays);
  return makeBar(node, datesRolledUp ? "rollup" : "own", from, to, guessed);
}

interface Span {
  start: IsoDate;
  end: IsoDate;
}
function spanOf(spans: (Span | undefined)[]): Span | undefined {
  let result: Span | undefined;
  for (const span of spans) {
    if (!span) continue;
    if (!result) result = { start: span.start, end: span.end };
    if (span.start < result.start) result.start = span.start;
    if (span.end > result.end) result.end = span.end;
  }
  return result;
}

/* ---------- suggestions ---------- */

/** Adds a bar for every open task without dates that has no subtasks to take them from. */
function suggestDates(project: Project, nodes: TaskNode[], bars: Map<TaskNode, Bar>, options: GanttOptions): Suggested[] {
  const { today, workingDays } = options;
  /** Tasks that get a suggestion, and the parents that can take their dates from one. */
  const covered = new Set<TaskNode>();
  const undated = new Set<TaskNode>();
  for (const node of [...nodes].reverse()) {
    const isParent = countedChildren(node).some((child) => covered.has(child));
    const wants = !isParent && isOpen(node) && !bars.has(node);
    if (wants) undated.add(node);
    if (isParent || wants) covered.add(node);
  }

  const blockersOf = (node: TaskNode) => effectiveBlockers(node).filter((blocker) => canWaitOn(node, blocker));
  /** Latest end among the open tasks of each subtree, suggestions included. */
  const ends = new Map<TaskNode, IsoDate | undefined>();
  const settle = (node: TaskNode, blockers: TaskNode[]) => {
    if (undated.has(node)) {
      let start = today;
      // A blocker without an end here is closed, or part of a circle.
      for (const blocker of blockers) {
        const end = ends.get(blocker);
        if (end !== undefined && end >= start) start = move(end, 1, false);
      }
      for (let next = node.parent; next; next = next.parent) {
        const { start: from } = next.task.parsed.fields;
        if (from !== undefined && from > start) start = from;
      }
      if (workingDays && !isWorkingDay(start)) start = move(start, 1, true);
      bars.set(node, makeBar(node, "suggested", start, move(start, lengthOf(node) - 1, workingDays)));
    }
    let end = isOpen(node) ? bars.get(node)?.end : undefined;
    for (const child of node.children) end = later(end, ends.get(child));
    ends.set(node, end);
  };

  // Blockers and subtasks first, with an explicit stack so that long chains are no problem.
  const entered = new Map<TaskNode, TaskNode[]>();
  for (const root of undated) {
    const stack = [root];
    for (let node = stack[0]; node; node = stack[stack.length - 1]) {
      const known = entered.get(node);
      if (known) {
        stack.pop();
        if (!ends.has(node)) settle(node, known);
        continue;
      }
      const blockers = undated.has(node) ? blockersOf(node) : [];
      entered.set(node, blockers);
      for (const next of [...node.children, ...blockers]) if (!entered.has(next)) stack.push(next);
    }
  }

  return nodes.flatMap((node) => {
    const bar = undated.has(node) && !hasLinkedTasks(node) ? bars.get(node) : undefined;
    return bar ? [{ project, node, start: bar.start, end: bar.end }] : [];
  });
}

/** The tasks of its sub-project note give this one its dates. Its own would hide those. */
const hasLinkedTasks = (node: TaskNode) => node.rollup.progressRolledUp && !countedChildren(node).length;

/** Undated parents span the suggestions below them. */
function spanSuggestions(bottomUp: TaskNode[], bars: Map<TaskNode, Bar>): void {
  const spans = new Map<TaskNode, Span>();
  for (const node of bottomUp) {
    const own = bars.get(node);
    const span = own ?? spanOf(countedChildren(node).map((child) => spans.get(child)));
    if (!span) continue;
    spans.set(node, span);
    if (!own && isOpen(node)) bars.set(node, makeBar(node, "suggested", span.start, span.end));
  }
}

/* ---------- warnings ---------- */

/** The end of the blocker that this task starts too early for. Undefined if there is no conflict. */
function overlap({ bars, knownEnds }: Plan, node: TaskNode, blocker: TaskNode): IsoDate | undefined {
  const bar = bars.get(node);
  const end = knownEnds.get(blocker);
  if (!bar || bar.kind === "suggested" || end === undefined || bar.start > end) return undefined;
  return isOpen(node) && canWaitOn(node, blocker) ? end : undefined;
}

function warningsOf(plan: Plan, node: TaskNode, options: GanttOptions): GanttWarning[] {
  const { today, stalledAfter } = options;
  const { fields, invalid } = node.task.parsed;
  const texts = invalid.map((key) => unreadable(node.task.parsed, key) || key);
  const warnings: GanttWarning[] = texts.length ? [{ kind: "unreadable", message: t("The note says “{text}”, which can’t be read.", { text: texts.join(", ") }) }] : [];
  const to = fields.end ?? fields.due;
  if (fields.start !== undefined && to !== undefined && fields.start > to) {
    const dates = { start: fields.start, end: to };
    const message = fields.end === undefined ? t("Starts on {start}, after its due date {end}", dates) : t("Starts on {start}, after its end {end}", dates);
    warnings.push({ kind: "dates-reversed", message });
  }
  if (!isOpen(node)) return warnings;

  if (fields.due !== undefined && fields.due < today) warnings.push({ kind: "overdue", message: t("Was due on {date}", { date: fields.due }) });
  const bar = plan.bars.get(node);
  if (bar?.late) warnings.push({ kind: "late", message: t("Ends on {end}, after its due date {due}", { end: bar.end, due: fields.due ?? "" }) });
  if (statusOf(node) === "in-progress" && !node.children.length && !plan.project.subProjects.has(node.task.line)) {
    const changed = options.changedOn(plan.project, node);
    if (changed !== undefined && daysBetween(changed, today, false) >= stalledAfter) {
      warnings.push({ kind: "stalled", message: t("In progress, but not changed since {date}", { date: changed }) });
    }
  }
  const start = plan.bars.get(node)?.start ?? "";
  for (const blocker of effectiveBlockers(node)) {
    const end = overlap(plan, node, blocker);
    if (end === undefined) continue;
    const title = blocker.task.parsed.title || t("Untitled task");
    warnings.push({ kind: "before-blocker", message: t("Starts on {start}, but waits on \"{task}\", which ends on {end}", { start, task: title, end }) });
  }
  return warnings;
}

/* ---------- groups ---------- */

function content(row: Pick<GroupRow, "key" | "label"> & Partial<GroupRow>): GroupContent {
  return { row: { level: 0, project: null, milestones: [], ...row, kind: "group" }, roots: [], sections: [] };
}
const shownRoots = (plan: Plan) =>
  plan.project.tree.roots.filter((node) => plan.shown.has(node)).map((node) => ({ plan, node }));

/** Tasks above the first heading go directly under the project. Headings with the same title count as one, as on the Board. */
function projectGroup(plan: Plan): GroupContent {
  const { project } = plan;
  const group = content({ key: project.path, label: project.name, project, milestones: project.meta.milestones ?? [] });
  const sections = new Map<string, GroupContent>();
  for (const root of shownRoots(plan)) {
    const title = root.node.task.section;
    if (title === null) {
      group.roots.push(root);
      continue;
    }
    let section = sections.get(title);
    if (!section) {
      const key = `${project.path}:section:${title}`;
      section = content({ key, label: title || t("Untitled heading"), level: 1, project, section: title });
      sections.set(title, section);
    }
    section.roots.push(root);
  }
  group.sections = [...sections.values()];
  return group;
}

/** Groups without tasks are left out. */
function valueGroups(plans: Plan[], by: "status" | "tag" | "person"): GroupContent[] {
  const roots = plans.flatMap(shownRoots);
  const none = content({ key: `${by}:`, label: by === "tag" ? t("No tag") : t("No person") });
  const groups = new Map<string, GroupContent>();
  const add = (value: string, label: string) => {
    if (!groups.has(value)) groups.set(value, content({ key: `${by}:${value}`, label }));
  };
  if (by === "status") {
    for (const [status, label] of STATUSES) add(status, label);
  } else {
    const found = roots.flatMap(({ node }) => valuesOf(node, by)).map((label) => [by === "tag" ? label.toLowerCase() : label, label] as const);
    const labels = new Map([...found].reverse());
    for (const [value, label] of [...labels].sort(([a], [b]) => a.localeCompare(b))) add(value, label);
  }

  for (const root of roots) {
    const values = by === "status" ? [statusOf(root.node)] : valuesOf(root.node, by);
    const wanted = new Set(by === "tag" ? values.flatMap(tagAndParents) : values);
    const targets = [...wanted].flatMap((value) => groups.get(value) ?? []);
    for (const target of targets.length ? targets : [none]) target.roots.push(root);
  }
  return [...groups.values(), none].filter((group) => group.roots.length);
}

function valuesOf({ task }: TaskNode, by: "tag" | "person"): string[] {
  return by === "tag" ? task.parsed.tags : (task.parsed.fields.people ?? []);
}

/** `#area/garden` also belongs to `#area`, if that is a group. */
function tagAndParents(tag: string): string[] {
  const parts = tag.toLowerCase().split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/* ---------- rows ---------- */

/** A task still to be given a row. */
interface Pending {
  plan: Plan;
  node: TaskNode;
  level: number;
  prefix: string;
  /** Notes open at this point: the group's and, below links, the sub-projects'. */
  open: string[];
}

interface Layout {
  rows: GanttRow[];
  /** Key of each task's first row. */
  rowOf: Map<TaskNode, string>;
  /** Expanded sub-projects that aren't among the chart's own projects. */
  opened: Plan[];
}

function layOutRows(groups: GroupContent[], plans: Plan[], options: GanttOptions): Layout {
  const rows: GanttRow[] = [];
  const rowOf = new Map<TaskNode, string>();
  const opened: Plan[] = [];
  const planOf = new Map(plans.map((plan) => [plan.project.path, plan]));
  const warnings = new Map<TaskNode, GanttWarning[]>();

  const planSub = (project: Project): Plan => {
    const known = planOf.get(project.path);
    if (known) return known;
    const plan = planProject(project, options);
    planOf.set(project.path, plan);
    opened.push(plan);
    return plan;
  };
  /** The sub-project to show below a task, unless it is empty or already open further up. */
  const subProjectOf = ({ plan, node, open }: Pending): Project | undefined => {
    const path = plan.project.subProjects.get(node.task.line);
    const project = path === undefined || open.includes(path) ? undefined : options.projectAt(path);
    return project && [...project.tree.byLine.values()].some((inner) => passes(inner, options)) ? project : undefined;
  };

  const addTask = (next: Pending): Pending[] => {
    const { plan, node, level, prefix, open } = next;
    const key = prefix + (plan.keys.get(node) ?? "");
    const children = node.children.filter((child) => plan.shown.has(child));
    const sub = subProjectOf(next);
    const expandable = children.length > 0 || sub !== undefined;
    const startsCollapsed = sub !== undefined || level >= options.visibleDepth - 1;
    const collapsed = expandable && startsCollapsed !== options.toggled.has(key);
    const found = warnings.get(node) ?? warningsOf(plan, node, options);
    warnings.set(node, found);
    if (!rowOf.has(node)) rowOf.set(node, key);
    rows.push({
      kind: "task",
      key,
      uid: plan.uids.get(node) ?? "",
      project: plan.project,
      node,
      level,
      expandable,
      collapsed,
      bar: plan.bars.get(node) ?? null,
      due: node.task.parsed.fields.due ?? null,
      warnings: found,
    });
    if (collapsed) return [];
    const below: Pending[] = children.map((child) => ({ ...next, node: child, level: level + 1 }));
    if (sub) {
      const inside = { level: level + 1, prefix: `${key}>`, open: [...open, sub.path] };
      for (const root of shownRoots(planSub(sub))) below.push({ ...root, ...inside });
    }
    return below;
  };
  const addTasks = (group: GroupContent) => {
    const prefix = options.groupBy === "project" ? "" : `${group.row.key}:`;
    for (const root of group.roots) {
      const stack: Pending[] = [{ ...root, level: 0, prefix, open: [root.plan.project.path] }];
      for (let next = stack.pop(); next; next = stack.pop()) stack.push(...addTask(next).reverse());
    }
  };
  const addGroup = (group: GroupContent) => {
    const collapsed = options.toggled.has(group.row.key);
    rows.push({ ...group.row, collapsed, count: countTasks(group) });
    if (collapsed) return;
    addTasks(group);
    group.sections.forEach(addGroup);
  };
  groups.forEach(addGroup);
  return { rows, rowOf, opened };
}

function countTasks({ roots, sections }: GroupContent): number {
  let count = 0;
  for (const { plan, node } of roots) count += subtree(node).filter((inner) => plan.shown.has(inner)).length;
  for (const section of sections) count += countTasks(section);
  return count;
}

/* ---------- links and range ---------- */

function linksOf(plan: Plan, rowOf: Map<TaskNode, string>): GanttLink[] {
  /** The task whose row stands for each shown one: itself, or the collapsed parent it is in. */
  const standIn = new Map<TaskNode, TaskNode>();
  for (const node of plan.nodes) {
    if (!plan.shown.has(node)) continue;
    const visible = rowOf.has(node) ? node : node.parent ? standIn.get(node.parent) : undefined;
    if (visible) standIn.set(node, visible);
  }

  const links = new Map<string, GanttLink>();
  for (const [waiting, to] of standIn) {
    for (const blocker of waiting.blockers) {
      const from = standIn.get(blocker);
      if (!from || !canWaitOn(to, from)) continue;
      const ends = { from: rowOf.get(from) ?? "", to: rowOf.get(to) ?? "" };
      const id = JSON.stringify([ends.from, ends.to]);
      const conflict = overlap(plan, waiting, blocker) !== undefined;
      const known = links.get(id);
      if (known) known.conflict ||= conflict;
      else links.set(id, { ...ends, conflict });
    }
  }
  return [...links.values()];
}

/** Milestones only have a place on the rows of the chart's own projects. */
function rangeOf(plans: Plan[], opened: Plan[], { groupBy }: GanttOptions): GanttChart["range"] {
  const spans: (Span | undefined)[] = [];
  const addDate = (date: IsoDate | undefined) => date !== undefined && spans.push({ start: date, end: date });
  for (const { shown, bars } of [...plans, ...opened]) {
    for (const node of shown) {
      spans.push(bars.get(node));
      addDate(node.task.parsed.fields.due);
    }
  }
  if (groupBy === "project") for (const { project } of plans) for (const { date } of project.meta.milestones ?? []) addDate(date);
  return spanOf(spans) ?? null;
}
