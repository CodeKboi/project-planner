import { type App, normalizePath, type Plugin, PluginSettingTab, type Setting, type SettingDefinitionItem } from "obsidian";
import { CARD_FIELDS, type CardField, type GroupBy } from "../lib/boardTypes";
import type { Status, SyntaxOptions } from "../lib/types";
import { labelled } from "../ui/prompts";
import type { PlannerSettings } from "./settings";

type StatusChars = SyntaxOptions["statusChars"];
type SyntaxKey = "defaultStyle" | "dependencyFormat" | "stampDates";
type BoardKey = "groupBy" | "allLevels" | "weekStart";
type GraphKey = keyof PlannerSettings["graph"];
type GanttKey = keyof PlannerSettings["gantt"];
type SubtaskKey = keyof PlannerSettings["subtasks"];
type Key =
  | Exclude<keyof PlannerSettings, "syntax" | "tasksNoticeShown" | "board" | "graph" | "gantt" | "activity" | "subtasks" | "presets">
  | SyntaxKey
  | BoardKey
  | GraphKey
  | GanttKey
  | SubtaskKey
  | `card-${CardField}`;

const GROUP_NAMES: Record<GroupBy, string> = {
  status: "Status",
  due: "Due date",
  project: "Project",
  section: "Section",
  priority: "Priority",
  person: "Person",
  tag: "Tag",
};
const CARD_FIELD_NAMES: Record<CardField, string> = {
  project: "Project",
  due: "Due date",
  progress: "Progress",
  priority: "Priority",
  people: "People",
  subtasks: "Subtask count",
  blocked: "Blocked badge",
};

const STATUS_NAMES: Record<Status, string> = {
  todo: "To do",
  "in-progress": "In progress",
  done: "Done",
  cancelled: "Cancelled",
};
const STATUSES = Object.keys(STATUS_NAMES) as Status[];

/** Error messages for a set of status characters. Empty when it can be saved. */
export function statusCharErrors(chars: StatusChars): Partial<Record<Status, string>> {
  const errors: Partial<Record<Status, string>> = {};
  for (const status of STATUSES) {
    const twin = STATUSES.find((other) => other !== status && chars[other] === chars[status]);
    if (chars[status].length !== 1) errors[status] = "Use exactly one character. A space counts as one.";
    else if (twin) errors[status] = `Already used for “${STATUS_NAMES[twin]}”.`;
  }
  return errors;
}

export class SettingsTab extends PluginSettingTab {
  private readonly statusRows = new Map<Status, Setting>();
  /** What is in the four inputs. Kept apart so two characters can be swapped via an invalid state. */
  private readonly statusDraft: StatusChars;

  constructor(
    app: App,
    plugin: Plugin,
    private readonly getSettings: () => PlannerSettings,
    private readonly save: () => Promise<void>,
  ) {
    super(app, plugin);
    this.statusDraft = { ...getSettings().syntax.statusChars };
  }

  getSettingDefinitions(): SettingDefinitionItem<Key>[] {
    return [
      {
        type: "group",
        heading: "New projects",
        items: [
          {
            name: "Folder for new projects",
            desc: "Leave empty to use the vault’s top folder.",
            control: { type: "folder", key: "newProjectFolder", placeholder: "Projects" },
          },
          {
            name: "Template for new projects",
            desc: "The content of this note is added below the project field.",
            control: {
              type: "file",
              key: "newProjectTemplate",
              placeholder: "Templates/Project.md",
              filter: (file) => file.extension === "md",
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Task syntax",
        items: [
          {
            name: "Default field style",
            desc: "Used on lines without any fields. Other lines keep the style they already have.",
            control: {
              type: "dropdown",
              key: "defaultStyle",
              options: { emoji: "Emoji (📅 2026-03-06)", dataview: "Dataview ([due:: 2026-03-06])" },
            },
          },
          {
            name: "Emoji dependency format",
            desc: "How several dependencies are written on a line that uses emoji.",
            control: {
              type: "dropdown",
              key: "dependencyFormat",
              options: {
                comma: "One list (⛔ frame,cut)",
                repeat: "One emoji each (⛔ frame ⛔ cut)",
                dataview: "Dataview field ([dependsOn:: frame, cut])",
              },
            },
          },
          {
            name: "Add done and cancelled dates",
            desc: "Writes today’s date on a task when you complete or cancel it.",
            control: { type: "toggle", key: "stampDates" },
          },
        ],
      },
      {
        type: "group",
        heading: "Status characters",
        items: STATUSES.map((status) => ({
          name: STATUS_NAMES[status],
          desc: status === "todo" ? "The character between the brackets of the checkbox. Usually a space." : undefined,
          aliases: ["status", "checkbox"],
          render: (setting: Setting) => this.renderStatus(setting, status),
        })),
      },
      {
        type: "group",
        heading: "Autocomplete",
        items: [
          {
            name: "Suggest fields while typing",
            control: {
              type: "dropdown",
              key: "autocomplete",
              options: { auto: "Automatically", trigger: "Only after typing @", off: "Off" },
            },
          },
          {
            name: "Minimum text length",
            desc: "How many characters a task needs before suggestions open.",
            control: {
              type: "number",
              key: "autocompleteMinChars",
              min: 0,
              step: 1,
              validate: (value) => (Number.isInteger(value) && value >= 0 ? undefined : "Enter a whole number, 0 or higher."),
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Subtasks",
        items: [
          {
            name: "Write roll-ups to the note",
            desc: "Keeps the progress and dates of parent tasks up to date in the note. This replaces dates you set on a parent yourself.",
            control: { type: "toggle", key: "writeRollups" },
          },
          {
            name: "Visible levels",
            desc: "How many levels of subtasks views show before they collapse.",
            control: {
              type: "number",
              key: "visibleDepth",
              min: 1,
              step: 1,
              validate: (value) => (Number.isInteger(value) && value >= 1 ? undefined : "Enter a whole number, 1 or higher."),
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Board",
        items: [
          {
            name: "Default grouping",
            desc: "Used when you open a new board.",
            control: { type: "dropdown", key: "groupBy", options: GROUP_NAMES },
          },
          {
            name: "Show subtasks as separate cards",
            desc: "Otherwise they are a checklist on their parent’s card.",
            control: { type: "toggle", key: "allLevels" },
          },
          {
            name: "Week starts on",
            desc: "Decides which due dates count as this week and next week.",
            control: { type: "dropdown", key: "weekStart", options: { "1": "Monday", "0": "Sunday" } },
          },
          ...CARD_FIELDS.map((field) => ({
            name: `Show on cards: ${CARD_FIELD_NAMES[field].toLowerCase()}`,
            control: { type: "toggle" as const, key: `card-${field}` as const },
          })),
        ],
      },
      {
        type: "group",
        heading: "Graph",
        items: [
          {
            name: "Direction",
            desc: "Which way the arrows run, from a task to the ones that wait on it.",
            control: { type: "dropdown", key: "direction", options: { LR: "Left to right", TB: "Top to bottom" } },
          },
          {
            name: "Show done tasks",
            desc: "Used when you open a new graph.",
            control: { type: "toggle", key: "showDone" },
          },
        ],
      },
      {
        type: "group",
        heading: "Gantt",
        items: [
          {
            name: "Only count working days",
            desc: "Skips Saturdays and Sundays when tasks shift and when dates are suggested.",
            control: { type: "toggle", key: "workingDays" },
          },
          {
            name: "Default zoom",
            desc: "Used when you open a new Gantt chart.",
            control: { type: "dropdown", key: "zoom", options: { day: "Day", week: "Week", month: "Month", quarter: "Quarter" } },
          },
          {
            name: "Stalled after",
            desc: "Days without a change after which a task in progress gets a warning.",
            control: {
              type: "number",
              key: "stalledAfter",
              min: 1,
              step: 1,
              validate: (value) => (Number.isInteger(value) && value >= 1 ? undefined : "Enter a whole number, 1 or higher."),
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Advanced",
        items: [
          {
            name: "Debug logging",
            desc: "Writes details about indexing and edits to the developer console.",
            control: { type: "toggle", key: "debug" },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    const settings = this.getSettings();
    const { board } = settings;
    if (key === "weekStart") return String(board.weekStart);
    if (key.startsWith("card-")) return board.cardFields.includes(key.slice(5) as CardField);
    return ({ ...settings, ...settings.syntax, ...settings.subtasks, ...board, ...settings.graph, ...settings.gantt } as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const settings = this.getSettings();
    if (key in settings.syntax) this.setSyntax({ [key]: value });
    else if (key in settings.subtasks) settings.subtasks = { ...settings.subtasks, [key]: value };
    else if (key in settings.graph) settings.graph = { ...settings.graph, [key]: value };
    else if (key in settings.gantt) settings.gantt = { ...settings.gantt, [key]: value };
    else if (key === "weekStart") settings.board = { ...settings.board, weekStart: value === "0" ? 0 : 1 };
    else if (key.startsWith("card-")) {
      const field = key.slice(5) as CardField;
      const shown = CARD_FIELDS.filter((other) => (other === field ? value === true : settings.board.cardFields.includes(other)));
      settings.board = { ...settings.board, cardFields: shown };
    } else if (key in settings.board) settings.board = { ...settings.board, [key]: value };
    else {
      const isPath = key === "newProjectFolder" || key === "newProjectTemplate";
      // normalizePath turns an empty path into "/".
      const clean = isPath && typeof value === "string" ? (value.trim() && normalizePath(value.trim())) : value;
      Object.assign(settings, { [key]: clean });
    }
    await this.save();
  }

  /** Replaces the object, because it may still be the shared DEFAULT_SYNTAX. */
  private setSyntax(change: Partial<SyntaxOptions>): void {
    const settings = this.getSettings();
    settings.syntax = { ...settings.syntax, ...change };
  }

  private renderStatus(setting: Setting, status: Status): () => void {
    this.statusRows.set(status, setting);
    this.statusDraft[status] = this.getSettings().syntax.statusChars[status];
    setting.addText((text) => {
      text.setValue(this.statusDraft[status]).onChange(async (value) => {
        this.statusDraft[status] = value;
        const errors = statusCharErrors(this.statusDraft);
        for (const [key, row] of this.statusRows) row.setErrorMessage(errors[key] ?? null);
        if (Object.keys(errors).length) return;
        this.setSyntax({ statusChars: { ...this.statusDraft } });
        await this.save();
      });
      labelled(setting, STATUS_NAMES[status], text.inputEl);
    });
    return () => {
      if (this.statusRows.get(status) === setting) this.statusRows.delete(status);
    };
  }
}
