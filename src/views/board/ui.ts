import { type App, moment, setIcon } from "obsidian";
import type { Attachment } from "svelte/attachments";
import type { Actions } from "../../actions";
import type { BoardFilter } from "../../lib/boardTypes";
import { t } from "../../lib/i18n";
import type { IsoDate, Priority, Project, Status, TaskNode } from "../../lib/types";
import type { PlannerSettings } from "../../settings/settings";

export const STATUSES: [Status, string][] = [
  ["todo", t("To do")],
  ["in-progress", t("In progress")],
  ["done", t("Done")],
  ["cancelled", t("Cancelled")],
];
export const PRIORITIES: Record<Priority, { label: string; icon: string }> = {
  highest: { label: t("Highest"), icon: "chevrons-up" },
  high: { label: t("High"), icon: "chevron-up" },
  medium: { label: t("Medium"), icon: "equal" },
  low: { label: t("Low"), icon: "chevron-down" },
  lowest: { label: t("Lowest"), icon: "chevrons-down" },
};

/** Parts of the view that live outside the components. */
export interface BoardHost {
  app: App;
  actions: Actions;
  settings(): PlannerSettings;
  saveSettings(): Promise<void>;
  filterChanged(filter: BoardFilter): void;
  /** ID of the project the last quick-added task went to. */
  lastProject(): string | null;
  rememberProject(id: string): void;
  openLink(event: MouseEvent, target: string, from: string): void;
  hoverLink(event: MouseEvent, target: string, from: string): void;
}

/** What cards share. */
export interface BoardUi extends BoardHost {
  today(): IsoDate;
  /** Stays the same while the board updates. */
  uid(project: Project, node: TaskNode): string;
  /** Tasks whose subtasks are shown on their card, by uid. */
  expanded: Set<string>;
  /** uid of the task that gets a new subtask next. */
  adding(): string | null;
  setAdding(uid: string | null): void;
  /** ID of the card whose text is being edited. */
  editing(): string | null;
  setEditing(card: string | null): void;
  onlyTag(tag: string): void;
  toggle(project: Project, node: TaskNode): void;
  menu(event: MouseEvent | { x: number; y: number }, project: Project, node: TaskNode, root: string): void;
}

const icons = new Map<string, Attachment<HTMLElement>>();
/** The same function every time, so that a re-render doesn't draw the icon again. */
export function icon(name: string): Attachment<HTMLElement> {
  let attach = icons.get(name);
  if (!attach) icons.set(name, (attach = (el) => setIcon(el, name)));
  return attach;
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(date: IsoDate, options: Intl.DateTimeFormatOptions): string {
  const key = `${moment.locale()} ${Object.keys(options).join()}`;
  let formatter = formats.get(key);
  if (!formatter) formats.set(key, (formatter = new Intl.DateTimeFormat(moment.locale(), { ...options, timeZone: "UTC" })));
  return formatter.format(Date.parse(`${date}T00:00:00Z`));
}

/** "Today", "28 Dec", or with the year if it is another one. */
export function shortDate(date: IsoDate, today: IsoDate): string {
  const days = (Date.parse(date) - Date.parse(today)) / 86_400_000;
  if (days === 0) return t("Today");
  if (days === 1) return t("Tomorrow");
  if (days === -1) return t("Yesterday");
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  return format(date, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}
export const longDate = (date: IsoDate): string =>
  format(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

export const isClosed = (status: Status): boolean => status === "done" || status === "cancelled";

/** Clicks on these do their own thing: they don't drag, edit or open the card. */
export const CONTROLS = "a, button, input, textarea, select, label";
export const onControl = (event: Event): boolean => (event.target as Element | null)?.closest?.(CONTROLS) != null;
