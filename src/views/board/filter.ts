import type { BoardFilter, GroupBy, SortBy } from "../../lib/boardTypes";
import { t } from "../../lib/i18n";
import type { PlannerSettings } from "../../settings/settings";

export const GROUPINGS: [GroupBy, string][] = [
  ["status", t("Status")],
  ["due", t("Due date")],
  ["project", t("Project")],
  ["section", t("Section")],
  ["priority", t("Priority")],
  ["person", t("Person")],
  ["tag", t("Tag")],
];
export const SORTS: [SortBy, string][] = [
  ["manual", t("Order in the note")],
  ["due", t("Due date")],
  ["priority", t("Priority")],
  ["start", t("Start date")],
];

const isGrouping = (value: unknown): value is GroupBy => GROUPINGS.some(([key]) => key === value);
const isSort = (value: unknown): value is SortBy => SORTS.some(([key]) => key === value);

/** What "Clear filters" goes back to. The rest of the filter is about the layout. */
const NOTHING_HIDDEN = { projects: [], search: "", tags: [], withoutTags: [], showDone: true, starredOnly: false };

export function defaultFilter({ groupBy, allLevels }: PlannerSettings["board"]): BoardFilter {
  return {
    ...NOTHING_HIDDEN,
    groupBy,
    laneBy: null,
    projects: [],
    tags: [],
    withoutTags: [],
    tagColumns: [],
    showCancelled: false,
    sort: "manual",
    allLevels,
  };
}

/** Reads a filter that was saved, perhaps by another version. What can't be used gets its default. */
export function readFilter(saved: unknown, settings: PlannerSettings["board"]): BoardFilter {
  const defaults = defaultFilter(settings);
  if (typeof saved !== "object" || saved === null) return defaults;
  const from = saved as Record<string, unknown>;
  const flag = (key: "showDone" | "showCancelled" | "starredOnly" | "allLevels") => {
    const value = from[key];
    return typeof value === "boolean" ? value : defaults[key];
  };
  const strings = (key: string): string[] => {
    const value = from[key];
    return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string"))] : [];
  };
  return {
    groupBy: isGrouping(from.groupBy) ? from.groupBy : defaults.groupBy,
    laneBy: isGrouping(from.laneBy) ? from.laneBy : null,
    projects: strings("projects"),
    search: typeof from.search === "string" ? from.search : "",
    tags: strings("tags"),
    withoutTags: strings("withoutTags"),
    tagColumns: strings("tagColumns"),
    showDone: flag("showDone"),
    showCancelled: flag("showCancelled"),
    starredOnly: flag("starredOnly"),
    sort: isSort(from.sort) ? from.sort : defaults.sort,
    allLevels: flag("allLevels"),
  };
}

/** How many of the filters behind the Filter button hide cards. */
export function countHidden(filter: BoardFilter): number {
  return [filter.tags.length, filter.withoutTags.length, filter.starredOnly, !filter.showDone].filter(Boolean).length;
}
export function isFiltered(filter: BoardFilter): boolean {
  return countHidden(filter) > 0 || filter.projects.length > 0 || filter.search.trim() !== "";
}
export function withoutFilters(filter: BoardFilter): BoardFilter {
  return { ...filter, ...NOTHING_HIDDEN, projects: [], tags: [], withoutTags: [] };
}
