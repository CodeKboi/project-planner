/** Contract between the board engine (src/lib/board.ts), the Board view and the settings. */
import type { Destination, IsoDate, NewTask, Project, TaskChange, TaskNode } from "./types";

export type GroupBy = "status" | "due" | "project" | "section" | "priority" | "person" | "tag";
export type SortBy = "manual" | "due" | "priority" | "start";
export const CARD_FIELDS = ["project", "due", "progress", "priority", "people", "subtasks", "blocked"] as const;
export type CardField = (typeof CARD_FIELDS)[number];

/** Everything the toolbar controls. A preset is a named copy. */
export interface BoardFilter {
  groupBy: GroupBy;
  /** Second grouping, shown as rows. */
  laneBy: GroupBy | null;
  /** Project IDs; empty means all. */
  projects: string[];
  search: string;
  /** With the `#`. A card needs at least one of `tags` (if any) and none of `withoutTags`. */
  tags: string[];
  withoutTags: string[];
  /** Columns when grouping by tag. Empty means every tag in use. */
  tagColumns: string[];
  showDone: boolean;
  showCancelled: boolean;
  starredOnly: boolean;
  sort: SortBy;
  allLevels: boolean;
}

export interface BoardContext {
  today: IsoDate;
  weekStart: 0 | 1;
}

export interface Card {
  /** Unique across the board. A task can be on it twice when grouped by person or tag. */
  key: string;
  project: Project;
  node: TaskNode;
  /** Titles of the ancestors, outermost first. Only filled when every level is a card. */
  breadcrumb: string[];
  blocked: boolean;
  /** Open and due before today. */
  overdue: boolean;
}

/** One value of a grouping: a column, or a lane. */
export interface Group {
  key: string;
  label: string;
  /** Project colour, where there is one. */
  color?: string;
  /** False if cards can't be dropped here (Overdue). */
  droppable: boolean;
}

export interface BoardCell {
  column: Group;
  cards: Card[];
  /** Cards may be reordered by hand: manual sort, and all from one project, section and parent. */
  reorderable: boolean;
}
export interface BoardLane {
  /** Null when there are no swimlanes. */
  group: Group | null;
  cells: BoardCell[];
}
export interface Board {
  columns: Group[];
  lanes: BoardLane[];
  /** Different cards on the board, each counted once. */
  total: number;
}

/** What dropping a card means. Null if it changes nothing or isn't possible. */
export interface Drop {
  change?: TaskChange;
  move?: Destination;
}

/** Signatures of src/lib/board.ts. */
export interface BoardEngine {
  buildBoard(projects: Project[], filter: BoardFilter, context: BoardContext): Board;
  /** `fromColumn`/`fromLane` say which copy of the card was dragged (persons, tags). */
  dropOn(
    card: Card,
    from: { column: string; lane: string | null },
    to: { column: string; lane: string | null },
    projects: Project[],
    filter: BoardFilter,
    context: BoardContext,
  ): Drop | null;
  /** Pre-filled values for a task added in a cell. `path` is missing if the user has to choose the project. */
  newTaskIn(
    text: string,
    to: { column: string; lane: string | null },
    projects: Project[],
    filter: BoardFilter,
    context: BoardContext,
  ): { task: NewTask; destination: Partial<Destination> };
}
