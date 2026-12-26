import { DEFAULT_SYNTAX, type SyntaxOptions } from "../lib/types";

/** Phase 1 settings. Later phases add their own keys. */
export interface PlannerSettings {
  newProjectFolder: string;
  /** Path of a note whose content is added below the `project::` line. */
  newProjectTemplate: string;
  syntax: SyntaxOptions;
  autocomplete: "auto" | "trigger" | "off";
  autocompleteMinChars: number;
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
  debug: false,
  tasksNoticeShown: false,
};
