import { type BoardFilter, type CardField, CARD_FIELDS, type GroupBy } from "../lib/boardTypes";
import type { Direction } from "../lib/graphTypes";
import type { GanttZoom } from "../lib/ganttTypes";
import { DEFAULT_SYNTAX, type IsoDate, type SyntaxOptions } from "../lib/types";

export interface PlannerSettings {
  newProjectFolder: string;
  /** Path of a note whose content is added below the `project::` line. */
  newProjectTemplate: string;
  syntax: SyntaxOptions;
  autocomplete: "auto" | "trigger" | "off";
  autocompleteMinChars: number;
  subtasks: {
    /** Writes rolled-up progress and dates to parents in the note. */
    writeRollups: boolean;
    /** Levels shown before views collapse them. */
    visibleDepth: number;
  };
  board: {
    groupBy: GroupBy;
    /** Every level as its own card, instead of checklists on the top-level cards. */
    allLevels: boolean;
    /** 0 = Sunday, 1 = Monday. Decides where "this week" ends. */
    weekStart: 0 | 1;
    cardFields: CardField[];
  };
  graph: {
    direction: Direction;
    /** Whether a new graph shows finished tasks. */
    showDone: boolean;
  };
  gantt: {
    /** Skips Saturdays and Sundays in shifts and suggested dates. */
    workingDays: boolean;
    zoom: GanttZoom;
    /** Days without a change after which a task in progress counts as stalled. */
    stalledAfter: number;
  };
  companion: {
    /** Empty for the folder of the project note. */
    folder: string;
    /** Path of a note to copy. It can hold {{title}}, {{project}} and {{date}}. */
    template: string;
  };
  /** Per project note: when each task in progress last changed, by a hash of its line. */
  activity: Record<string, Record<string, IsoDate>>;
  presets: { name: string; filter: BoardFilter }[];
  debug: boolean;
  /** The one-time notice about the Tasks plugin's own pop-up. */
  tasksNoticeShown: boolean;
}

export const DEFAULT_SETTINGS: PlannerSettings = {
  newProjectFolder: "",
  newProjectTemplate: "",
  syntax: DEFAULT_SYNTAX,
  autocomplete: "auto",
  autocompleteMinChars: 3,
  subtasks: { writeRollups: false, visibleDepth: 4 },
  board: { groupBy: "status", allLevels: false, weekStart: 1, cardFields: [...CARD_FIELDS] },
  graph: { direction: "LR", showDone: true },
  gantt: { workingDays: false, zoom: "week", stalledAfter: 7 },
  companion: { folder: "", template: "" },
  activity: {},
  presets: [],
  debug: false,
  tasksNoticeShown: false,
};
