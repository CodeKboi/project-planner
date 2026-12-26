import { type App, normalizePath, type Plugin, PluginSettingTab, type Setting, type SettingDefinitionItem } from "obsidian";
import { CARD_FIELDS, type CardField, type GroupBy } from "../lib/boardTypes";
import { t } from "../lib/i18n";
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
  | Exclude<keyof PlannerSettings, "syntax" | "tasksNoticeShown" | "board" | "graph" | "gantt" | "activity" | "companion" | "subtasks" | "presets">
  | SyntaxKey
  | BoardKey
  | GraphKey
  | GanttKey
  | SubtaskKey
  | "companionFolder"
  | "companionTemplate"
  | `card-${CardField}`;

const GROUP_NAMES: Record<GroupBy, string> = {
  status: t("Status"),
  due: t("Due date"),
  project: t("Project"),
  section: t("Section"),
  priority: t("Priority"),
  person: t("Person"),
  tag: t("Tag"),
};
const CARD_FIELD_NAMES: Record<CardField, string> = {
  project: t("Project"),
  due: t("Due date"),
  progress: t("Progress"),
  priority: t("Priority"),
  people: t("People"),
  subtasks: t("Subtask count"),
  blocked: t("Blocked badge"),
};

const STATUS_NAMES: Record<Status, string> = {
  todo: t("To do"),
  "in-progress": t("In progress"),
  done: t("Done"),
  cancelled: t("Cancelled"),
};
const STATUSES = Object.keys(STATUS_NAMES) as Status[];

/** Error messages for a set of status characters. Empty when it can be saved. */
export function statusCharErrors(chars: StatusChars): Partial<Record<Status, string>> {
  const errors: Partial<Record<Status, string>> = {};
  for (const status of STATUSES) {
    const twin = STATUSES.find((other) => other !== status && chars[other] === chars[status]);
    if (chars[status].length !== 1) errors[status] = t("Use exactly one character. A space counts as one.");
    else if (twin) errors[status] = t("Already used for “{status}”.", { status: STATUS_NAMES[twin] });
  }
  return errors;
}

/** `normalizePath` turns an empty path into "/". */
const cleanPath = (value: unknown): string => (typeof value === "string" && value.trim() ? normalizePath(value.trim()) : "");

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
        heading: t("New projects"),
        items: [
          {
            name: t("Folder for new projects"),
            desc: t("Leave empty to use the vault’s top folder."),
            control: { type: "folder", key: "newProjectFolder", placeholder: t("Projects") },
          },
          {
            name: t("Template for new projects"),
            desc: t("The content of this note goes into every new project."),
            control: {
              type: "file",
              key: "newProjectTemplate",
              placeholder: t("Templates/Project.md"),
              filter: (file) => file.extension === "md",
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("Task syntax"),
        items: [
          {
            name: t("Default field style"),
            desc: t("How new fields are written. With Dataview, lines that use emoji keep doing so. Fields that are already there don’t change."),
            control: {
              type: "dropdown",
              key: "defaultStyle",
              options: { emoji: t("Emoji (📅 2026-03-06)"), dataview: t("Dataview ([due:: 2026-03-06])") },
            },
          },
          {
            name: t("Emoji dependency format"),
            desc: t("How several dependencies are written on a line that uses emoji."),
            control: {
              type: "dropdown",
              key: "dependencyFormat",
              options: {
                comma: t("One list (⛔ frame,cut)"),
                repeat: t("One emoji each (⛔ frame ⛔ cut)"),
                dataview: t("Dataview field ([dependsOn:: frame, cut])"),
              },
            },
          },
          {
            name: t("Add done and cancelled dates"),
            desc: t("Writes today’s date on a task when you complete or cancel it."),
            control: { type: "toggle", key: "stampDates" },
          },
        ],
      },
      {
        type: "group",
        heading: t("Status characters"),
        items: STATUSES.map((status) => ({
          name: STATUS_NAMES[status],
          desc: status === "todo" ? t("The character between the brackets of the checkbox. Usually a space.") : undefined,
          aliases: ["status", "checkbox"],
          render: (setting: Setting) => this.renderStatus(setting, status),
        })),
      },
      {
        type: "group",
        heading: t("Autocomplete"),
        items: [
          {
            name: t("Suggest fields while typing"),
            control: {
              type: "dropdown",
              key: "autocomplete",
              options: { auto: t("Automatically"), trigger: t("Only after typing @"), off: t("Off") },
            },
          },
          {
            name: t("Minimum text length"),
            desc: t("How many characters a task needs before suggestions open."),
            control: {
              type: "number",
              key: "autocompleteMinChars",
              min: 0,
              step: 1,
              validate: (value) => (Number.isInteger(value) && value >= 0 ? undefined : t("Enter a whole number, 0 or higher.")),
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("Subtasks"),
        items: [
          {
            name: t("Write roll-ups to the note"),
            desc: t("Keeps the progress and dates of parent tasks up to date in the note. This replaces dates you set on a parent yourself."),
            control: { type: "toggle", key: "writeRollups" },
          },
          {
            name: t("Visible levels"),
            desc: t("How many levels of subtasks views show before they collapse."),
            control: {
              type: "number",
              key: "visibleDepth",
              min: 1,
              step: 1,
              validate: (value) => (Number.isInteger(value) && value >= 1 ? undefined : t("Enter a whole number, 1 or higher.")),
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("Board"),
        items: [
          {
            name: t("Default grouping"),
            desc: t("Used when you open a new board."),
            control: { type: "dropdown", key: "groupBy", options: GROUP_NAMES },
          },
          {
            name: t("Show subtasks as separate cards"),
            desc: t("Otherwise they are a checklist on their parent’s card."),
            control: { type: "toggle", key: "allLevels" },
          },
          {
            name: t("Week starts on"),
            desc: t("Decides which due dates count as this week and next week."),
            control: { type: "dropdown", key: "weekStart", options: { "1": t("Monday"), "0": t("Sunday") } },
          },
          ...CARD_FIELDS.map((field) => ({
            name: t("Show on cards: {field}", { field: CARD_FIELD_NAMES[field].toLowerCase() }),
            control: { type: "toggle" as const, key: `card-${field}` as const },
          })),
        ],
      },
      {
        type: "group",
        heading: t("Graph"),
        items: [
          {
            name: t("Direction"),
            desc: t("Which way the arrows run, from a task to the ones that wait on it."),
            control: { type: "dropdown", key: "direction", options: { LR: t("Left to right"), TB: t("Top to bottom") } },
          },
          {
            name: t("Show done tasks"),
            desc: t("Used when you open a new graph."),
            control: { type: "toggle", key: "showDone" },
          },
        ],
      },
      {
        type: "group",
        heading: t("Gantt"),
        items: [
          {
            name: t("Only count working days"),
            desc: t("Skips Saturdays and Sundays when tasks shift and when dates are suggested."),
            control: { type: "toggle", key: "workingDays" },
          },
          {
            name: t("Default zoom"),
            desc: t("Used when you open a new Gantt chart."),
            control: { type: "dropdown", key: "zoom", options: { day: t("Day"), week: t("Week"), month: t("Month"), quarter: t("Quarter") } },
          },
          {
            name: t("Stalled after"),
            desc: t("Days without a change after which a task in progress gets a warning."),
            control: {
              type: "number",
              key: "stalledAfter",
              min: 1,
              step: 1,
              validate: (value) => (Number.isInteger(value) && value >= 1 ? undefined : t("Enter a whole number, 1 or higher.")),
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("Companion notes"),
        items: [
          {
            name: t("Folder for companion notes"),
            desc: t("Leave empty to keep them next to the project note."),
            control: { type: "folder", key: "companionFolder", placeholder: t("Projects/Notes") },
          },
          {
            name: t("Template for companion notes"),
            desc: t("{placeholders} are filled in.", { placeholders: "{{title}}, {{project}}, {{date}}" }),
            control: {
              type: "file",
              key: "companionTemplate",
              placeholder: t("Templates/Task.md"),
              filter: (file) => file.extension === "md",
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("Advanced"),
        items: [
          {
            name: t("Debug logging"),
            desc: t("Writes details about indexing and edits to the developer console."),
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
    if (key === "companionFolder") return settings.companion.folder;
    if (key === "companionTemplate") return settings.companion.template;
    if (key.startsWith("card-")) return board.cardFields.includes(key.slice(5) as CardField);
    return ({ ...settings, ...settings.syntax, ...settings.subtasks, ...board, ...settings.graph, ...settings.gantt } as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const settings = this.getSettings();
    if (key in settings.syntax) this.setSyntax({ [key]: value });
    else if (key in settings.subtasks) settings.subtasks = { ...settings.subtasks, [key]: value };
    else if (key in settings.graph) settings.graph = { ...settings.graph, [key]: value };
    else if (key in settings.gantt) settings.gantt = { ...settings.gantt, [key]: value };
    else if (key === "companionFolder") settings.companion = { ...settings.companion, folder: cleanPath(value) };
    else if (key === "companionTemplate") settings.companion = { ...settings.companion, template: cleanPath(value) };
    else if (key === "weekStart") settings.board = { ...settings.board, weekStart: value === "0" ? 0 : 1 };
    else if (key.startsWith("card-")) {
      const field = key.slice(5) as CardField;
      const shown = CARD_FIELDS.filter((other) => (other === field ? value === true : settings.board.cardFields.includes(other)));
      settings.board = { ...settings.board, cardFields: shown };
    } else if (key in settings.board) settings.board = { ...settings.board, [key]: value };
    else {
      const isPath = key === "newProjectFolder" || key === "newProjectTemplate";
      Object.assign(settings, { [key]: isPath ? cleanPath(value) : value });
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
