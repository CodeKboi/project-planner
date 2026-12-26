import { type BoardFilter, type CardField, CARD_FIELDS, type GroupBy } from "../lib/boardTypes";
import type { Direction } from "../lib/graphTypes";
import { GANTT_ZOOMS, type GanttZoom } from "../lib/ganttTypes";
import { DEFAULT_SYNTAX, type IsoDate, type SyntaxOptions } from "../lib/types";

export interface PlannerSettings {
  newProjectFolder: string;
  /** Path of a note to copy into new projects. */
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Every known value that has the type it should. What this version doesn't know is kept, for the one that wrote it. */
function merge<T>(fallback: T, saved: unknown): T {
  if (Array.isArray(fallback)) return (Array.isArray(saved) ? saved : [...(fallback as unknown[])]) as T;
  if (!isRecord(fallback)) return typeof saved === typeof fallback && !Number.isNaN(saved) ? (saved as T) : fallback;
  const from = isRecord(saved) ? saved : {};
  return { ...from, ...Object.fromEntries(Object.entries(fallback).map(([key, value]) => [key, merge(value, from[key])])) } as T;
}

/** The settings from the plugin's data, which may be from another version, or edited or damaged. */
export function readSettings(saved: unknown): PlannerSettings {
  const result = merge(DEFAULT_SETTINGS, saved);
  const { syntax, board, graph, gantt } = result;
  const pick = <T>(value: T, options: readonly T[], fallback: T): T => (options.includes(value) ? value : fallback);
  result.autocomplete = pick(result.autocomplete, ["auto", "trigger", "off"], DEFAULT_SETTINGS.autocomplete);
  syntax.defaultStyle = pick(syntax.defaultStyle, ["emoji", "dataview"], DEFAULT_SYNTAX.defaultStyle);
  syntax.dependencyFormat = pick(syntax.dependencyFormat, ["comma", "repeat", "dataview"], DEFAULT_SYNTAX.dependencyFormat);
  const chars = Object.values(syntax.statusChars);
  if (chars.some(({ length }) => length !== 1) || new Set(chars).size < chars.length) syntax.statusChars = { ...DEFAULT_SYNTAX.statusChars };
  board.groupBy = pick(board.groupBy, ["status", "due", "project", "section", "priority", "person", "tag"], DEFAULT_SETTINGS.board.groupBy);
  board.weekStart = pick(board.weekStart, [0, 1], DEFAULT_SETTINGS.board.weekStart);
  board.cardFields = board.cardFields.filter((field) => CARD_FIELDS.includes(field));
  graph.direction = pick(graph.direction, ["LR", "TB"], DEFAULT_SETTINGS.graph.direction);
  gantt.zoom = pick(gantt.zoom, GANTT_ZOOMS, DEFAULT_SETTINGS.gantt.zoom);
  result.presets = result.presets.filter((preset: unknown) => isRecord(preset) && typeof preset.name === "string" && isRecord(preset.filter));
  for (const [path, log] of Object.entries(result.activity)) if (!isRecord(log)) delete result.activity[path];
  return result;
}
