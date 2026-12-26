import type { BoardCell, BoardContext, BoardEngine, BoardFilter, Card, Drop, Group, GroupBy, SortBy } from "./boardTypes";
import { addDays, weekday } from "./dates";
import { t } from "./i18n";
import { isBlocked, subtree } from "./tree";
import type { Destination, FieldEdits, IsoDate, NewTask, Priority, Project, Status, TaskChange, TaskNode } from "./types";

const STATUSES: [Status, string][] = [["todo", t("To do")], ["in-progress", t("In progress")], ["done", t("Done")], ["cancelled", t("Cancelled")]];
const PRIORITIES: [Priority, string][] = [["highest", t("Highest")], ["high", t("High")], ["medium", t("Medium")], ["low", t("Low")], ["lowest", t("Lowest")]];
const DUE = [
  ["overdue", t("Overdue")],
  ["today", t("Today")],
  ["this-week", t("This week")],
  ["next-week", t("Next week")],
  ["later", t("Later")],
] as const;
type DueBucket = (typeof DUE)[number][0] | typeof NONE;

/** Key of "No date", "Unassigned" and the like. Keys made from names have a prefix, so they never clash with it. */
const NONE = "none";
const SECTION = "section:";
const PERSON = "person:";
const TAG = "tag:";

/* ---------- board ---------- */

export const buildBoard: BoardEngine["buildBoard"] = (projects, filter, context) => {
  const shown = shownProjects(projects, filter);
  const laneBy = laneGrouping(filter);
  const columns = groupsOf(filter.groupBy, shown, filter);
  const lanes = laneBy ? groupsOf(laneBy, shown, filter) : [null];
  const columnKeys = columns.map((group) => group.key);
  const laneKeys = lanes.map((group) => group?.key ?? "");
  const cards = sortCards(shown.flatMap((project) => cardsOf(project, filter, context)), filter.sort);
  const copies = [filter.groupBy, laneBy].some((by) => by === "person" || by === "tag");

  const cells = new Map<string, Map<string, Card[]>>();
  for (const card of cards) {
    const inColumns = memberships(filter.groupBy, card, columnKeys, context);
    for (const lane of laneBy ? memberships(laneBy, card, laneKeys, context) : [""]) {
      const row = cells.get(lane) ?? new Map<string, Card[]>();
      cells.set(lane, row);
      for (const column of inColumns) {
        const copy = copies ? { ...card, key: `${card.key}:${column}:${lane}` } : card;
        const cell = row.get(column);
        if (cell) cell.push(copy);
        else row.set(column, [copy]);
      }
    }
  }

  const canReorder = filter.sort === "manual" && !copies;
  return {
    columns,
    lanes: lanes.map((group) => ({
      group,
      cells: columns.map((column): BoardCell => {
        const found = cells.get(group?.key ?? "")?.get(column.key) ?? [];
        return { column, cards: found, reorderable: canReorder && areSiblings(found) };
      }),
    })),
    total: cards.length,
  };
};

function shownProjects(projects: Project[], { projects: ids }: BoardFilter): Project[] {
  return ids.length ? projects.filter((project) => ids.includes(project.meta.id)) : projects;
}

/** The same grouping twice would only fill the diagonal, so it counts as no lanes. */
function laneGrouping({ groupBy, laneBy }: BoardFilter): GroupBy | null {
  return laneBy === groupBy ? null : laneBy;
}

function cardsOf(project: Project, filter: BoardFilter, { today }: BoardContext): Card[] {
  const words = fold(filter.search).split(/\s+/).filter(Boolean);
  const matches = ({ task }: TaskNode) => {
    const title = fold(task.parsed.title);
    return words.every((word) => title.includes(word));
  };
  const nodes = filter.allLevels ? [...project.tree.byLine.values()] : project.tree.roots;
  return nodes
    .filter((node) => {
      const { status, tags, fields } = node.task.parsed;
      if (status === "done" && !filter.showDone) return false;
      if (status === "cancelled" && !filter.showCancelled) return false;
      if (filter.starredOnly && !fields.starred) return false;
      const has = (wanted: string) => tags.some((tag) => tagMatches(tag, wanted));
      if (filter.tags.length && !filter.tags.some(has)) return false;
      if (filter.withoutTags.some(has)) return false;
      return !words.length || (filter.allLevels ? matches(node) : subtree(node).some(matches));
    })
    .map((node) => {
      const { status, fields } = node.task.parsed;
      const open = isOpen(status);
      return {
        key: `${project.path}:${node.task.line}`,
        project,
        node,
        breadcrumb: filter.allLevels ? ancestorTitles(node) : [],
        blocked: open && isBlocked(node),
        overdue: open && fields.due !== undefined && fields.due < today,
      };
    });
}

function ancestorTitles(node: TaskNode): string[] {
  const titles: string[] = [];
  for (let next = node.parent; next; next = next.parent) titles.unshift(next.task.parsed.title);
  return titles;
}

/** Sorting is stable, so equal cards stay in project and line order. */
function sortCards(cards: Card[], sort: SortBy): Card[] {
  if (sort === "manual") return cards;
  const value = ({ node }: Card): string => {
    const { fields } = node.task.parsed;
    if (sort === "due") return fields.due ?? "~";
    if (sort === "start") return fields.start ?? node.rollup.start ?? "~";
    const rank = PRIORITIES.findIndex(([priority]) => priority === fields.priority);
    return rank < 0 ? "~" : String(rank);
  };
  return cards
    .map((card) => ({ card, by: value(card) }))
    .sort((a, b) => (a.by < b.by ? -1 : a.by > b.by ? 1 : 0))
    .map(({ card }) => card);
}

/** Expects cards in line order. A heading between them means two sections, even if both have the same title. */
function areSiblings(cards: Card[]): boolean {
  const first = cards[0];
  const last = cards[cards.length - 1];
  if (!first || !last) return true;
  const { project, node } = first;
  if (cards.some((card) => card.project !== project || card.node.task.nestedUnder !== node.task.nestedUnder)) return false;
  return !project.note.sections.some(({ line }) => line > node.task.line && line < last.node.task.line);
}

/* ---------- groups ---------- */

const group = (key: string, label: string): Group => ({ key, label, droppable: true });

/** Persons, tags and sections come from every task in the projects, so filtering cards doesn't make columns vanish. */
function groupsOf(by: GroupBy, projects: Project[], filter: BoardFilter): Group[] {
  const tasks = () => projects.flatMap((project) => project.note.tasks);
  switch (by) {
    case "status":
      return STATUSES.filter(
        ([status]) => (status !== "done" || filter.showDone) && (status !== "cancelled" || filter.showCancelled),
      ).map(([status, label]) => group(status, label));
    case "due":
      return [...DUE.map(([key, label]) => ({ key, label, droppable: key !== "overdue" })), group(NONE, t("No date"))];
    case "priority":
      return [...PRIORITIES.map(([priority, label]) => group(priority, label)), group(NONE, t("None"))];
    case "project":
      return projects.map(({ path, name, meta }) => ({ ...group(path, name), ...(meta.color ? { color: meta.color } : {}) }));
    case "section": {
      const titles = new Set(projects.flatMap((project) => project.note.sections.map((section) => section.title)));
      const none = projects.length === 1 || tasks().some((task) => task.section === null);
      return [
        ...(none ? [group(NONE, t("No section"))] : []),
        ...[...titles].map((title) => group(SECTION + title, title || t("Untitled heading"))),
      ];
    }
    case "person": {
      const names = new Set(tasks().flatMap((task) => task.parsed.fields.people ?? []));
      return [group(NONE, t("Unassigned")), ...[...names].sort(byName).map((name) => group(PERSON + name, name))];
    }
    case "tag": {
      const chosen = filter.tagColumns.length > 0;
      const labels = new Map<string, string>();
      for (const tag of chosen ? filter.tagColumns : tasks().flatMap((task) => task.parsed.tags)) {
        if (!labels.has(tag.toLowerCase())) labels.set(tag.toLowerCase(), tag);
      }
      const entries = [...labels];
      if (!chosen) entries.sort(([a], [b]) => byName(a, b));
      return [group(NONE, t("No tag")), ...entries.map(([tag, label]) => group(TAG + tag, label))];
    }
  }
}

/** Keys of the groups a card is in: always at least one, several only for persons and tags. */
function memberships(by: GroupBy, { project, node }: Card, keys: string[], context: BoardContext): string[] {
  const { parsed, section } = node.task;
  switch (by) {
    case "status":
      return [parsed.status];
    case "due":
      return [dueBucket(parsed.fields.due, parsed.status, context)];
    case "priority":
      return [parsed.fields.priority ?? NONE];
    case "project":
      return [project.path];
    case "section":
      return [sectionKey(section)];
    case "person":
      return orNone([...new Set(parsed.fields.people)].map((name) => PERSON + name));
    case "tag":
      return orNone(keys.filter((key) => key !== NONE && parsed.tags.some((tag) => tagMatches(tag, key.slice(TAG.length)))));
  }
}
const orNone = (keys: string[]) => (keys.length ? keys : [NONE]);
const sectionKey = (section: string | null) => (section === null ? NONE : SECTION + section);

/** Finished tasks are never overdue. Those with a past date are counted under today. */
function dueBucket(due: IsoDate | undefined, status: Status, { today, weekStart }: BoardContext): DueBucket {
  if (due === undefined) return NONE;
  if (due < today && isOpen(status)) return "overdue";
  if (due <= today) return "today";
  const weekEnd = endOfWeek(today, weekStart);
  if (due <= weekEnd) return "this-week";
  return due <= addDays(weekEnd, 7) ? "next-week" : "later";
}

/** The date a bucket writes. Undefined for Overdue, which has none. */
function bucketDate(bucket: string, { today, weekStart }: BoardContext): IsoDate | null | undefined {
  const weekEnd = endOfWeek(today, weekStart);
  switch (bucket) {
    case "today":
      return today;
    case "this-week":
      return weekEnd;
    case "next-week":
      return addDays(weekEnd, 7);
    case "later":
      return addDays(weekEnd, 14);
    case NONE:
      return null;
  }
  return undefined;
}

/* ---------- dropping ---------- */

export const dropOn: BoardEngine["dropOn"] = (card, from, to, projects, filter, context) => {
  const targets = targetsOf(to, projects, filter);
  if (!targets) return null;
  const { parsed, section } = card.node.task;
  const { fields: own, tags } = parsed;
  const fields: FieldEdits = {};
  const change: TaskChange = {};
  let status = parsed.status;
  let project = card.project;
  let wantedSection: string | undefined;

  // Statuses are first in both lists: whether a date counts as overdue depends on the new one.
  for (const { by, group, isLane } of targets) {
    const source = isLane ? from.lane : from.column;
    const moved = source !== group.key;
    if (moved && !group.droppable) return null;
    switch (by) {
      case "status":
        status = STATUSES.find(([key]) => key === group.key)?.[0] ?? status;
        if (status !== parsed.status) change.status = status;
        break;
      case "due": {
        const date = bucketDate(group.key, context);
        const lands = dueBucket(own.due, status, context) === group.key;
        if (date !== undefined && !lands && date !== (own.due ?? null)) fields.due = date;
        break;
      }
      case "priority": {
        const priority = priorityOf(group);
        if (priority !== (own.priority ?? null)) fields.priority = priority;
        break;
      }
      case "person":
        if (moved) {
          const people = swapPerson(own.people ?? [], source, group.key);
          if (people?.join() !== own.people?.join()) fields.people = people;
        }
        break;
      case "tag": {
        const swap = moved ? swapTag(tags, source, group) : null;
        if (swap) change.tag = swap;
        break;
      }
      case "project":
        project = projects.find(({ path }) => path === group.key) ?? project;
        break;
      case "section":
        wantedSection = group.key;
    }
  }

  if (Object.keys(fields).length) change.fields = fields;
  const move = moveTo(project, card.project, section, wantedSection);
  if (move === "impossible") return null;
  const drop: Drop = { ...(Object.keys(change).length ? { change } : {}), ...(move ? { move } : {}) };
  return drop.change || drop.move ? drop : null;
};

interface Target {
  by: GroupBy;
  group: Group;
  isLane: boolean;
}

/** Null if one of the groups isn't on the board. */
function targetsOf(to: { column: string; lane: string | null }, projects: Project[], filter: BoardFilter): Target[] | null {
  const shown = shownProjects(projects, filter);
  const laneBy = laneGrouping(filter);
  const targets: Target[] = [];
  const add = (by: GroupBy, key: string, isLane: boolean) => {
    const found = groupsOf(by, shown, filter).find((candidate) => candidate.key === key);
    if (found) targets.push({ by, group: found, isLane });
    return found !== undefined;
  };
  if (!add(filter.groupBy, to.column, false)) return null;
  if (laneBy && to.lane !== null && !add(laneBy, to.lane, true)) return null;
  return targets.sort((a, b) => Number(b.by === "status") - Number(a.by === "status"));
}

function moveTo(
  target: Project,
  current: Project,
  section: string | null,
  wanted: string | undefined,
): Destination | "impossible" | null {
  const changesProject = target.path !== current.path;
  const has = (title: string) => target.note.sections.some((candidate) => candidate.title === title);
  if (wanted === undefined) {
    if (!changesProject) return null;
    return { path: target.path, ...(section !== null && has(section) ? { section } : {}) };
  }
  if (!changesProject && wanted === sectionKey(section)) return null;
  const title = titleOf(wanted);
  return title === null || has(title) ? { path: target.path, section: title } : "impossible";
}
const titleOf = (key: string) => (key === NONE ? null : key.slice(SECTION.length));

/** Replaces only the person whose copy of the card was dragged. */
function swapPerson(people: string[], from: string | null, to: string): string[] | null {
  if (to === NONE) return null;
  const name = to.slice(PERSON.length);
  const swapped = people.map((person) => (PERSON + person === from ? name : person));
  return [...new Set(swapped.includes(name) ? swapped : [...swapped, name])];
}

function swapTag(tags: string[], from: string | null, to: Group): TaskChange["tag"] | null {
  const wanted = from?.startsWith(TAG) ? from.slice(TAG.length) : null;
  // `#area` itself goes before `#area/garden`, which is in the same column.
  const old =
    wanted === null
      ? undefined
      : (tags.find((tag) => tag.toLowerCase() === wanted) ?? tags.find((tag) => tagMatches(tag, wanted)));
  const kept = tags.filter((tag) => tag !== old);
  if (to.key === NONE || kept.some((tag) => tagMatches(tag, to.label))) return old === undefined ? null : { from: old };
  if (old?.toLowerCase() === to.label.toLowerCase()) return null;
  return { ...(old === undefined ? {} : { from: old }), to: to.label };
}

/* ---------- new tasks ---------- */

export const newTaskIn: BoardEngine["newTaskIn"] = (text, to, projects, filter, context) => {
  const shown = shownProjects(projects, filter);
  const fields: FieldEdits = {};
  const task: NewTask = { text };
  let project = shown.length === 1 ? shown[0] : undefined;
  let wantedSection: string | undefined;

  for (const { by, group } of targetsOf(to, projects, filter) ?? []) {
    switch (by) {
      case "status":
        task.status = STATUSES.find(([key]) => key === group.key)?.[0];
        break;
      case "due": {
        const date = bucketDate(group.key, context);
        if (date) fields.due = date;
        break;
      }
      case "priority": {
        const priority = priorityOf(group);
        if (priority) fields.priority = priority;
        break;
      }
      case "person":
        if (group.key !== NONE) fields.people = [group.key.slice(PERSON.length)];
        break;
      case "tag": {
        const typed = text.split(/\s+/).some((word) => tagMatches(word, group.label));
        if (group.key !== NONE && !typed) task.text = `${text.trimEnd()} ${group.label}`;
        break;
      }
      case "project":
        project = shown.find(({ path }) => path === group.key);
        break;
      case "section":
        wantedSection = group.key;
    }
  }

  if (Object.keys(fields).length) task.fields = fields;
  const destination: Partial<Destination> = project ? { path: project.path } : {};
  if (wantedSection !== undefined) {
    const title = titleOf(wantedSection);
    // A project without that heading still gets the task, at the end of the note.
    if (title === null || !project || project.note.sections.some((section) => section.title === title)) destination.section = title;
  }
  return { task, destination };
};

/* ---------- helpers ---------- */

const isOpen = (status: Status) => status === "todo" || status === "in-progress";
const priorityOf = ({ key }: Group) => PRIORITIES.find(([priority]) => priority === key)?.[0] ?? null;
const byName = (a: string, b: string) => a.localeCompare(b);
const endOfWeek = (today: IsoDate, weekStart: 0 | 1) => addDays(today, (weekStart + 6 - weekday(today)) % 7);

/** Lower case, without accents. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** `#area` matches `#Area` and `#area/garden`. */
function tagMatches(tag: string, wanted: string): boolean {
  const [a, b] = [tag.toLowerCase(), wanted.toLowerCase()];
  return a === b || a.startsWith(`${b}/`);
}
