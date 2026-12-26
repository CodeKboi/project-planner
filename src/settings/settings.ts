import { type BoardFilter, type CardField, CARD_FIELDS, type GroupBy } from "../lib/boardTypes";
import type { Direction } from "../lib/graphTypes";
import { DEFAULT_SYNTAX, type SyntaxOptions } from "../lib/types";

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
  presets: [],
  debug: false,
  tasksNoticeShown: false,
};
