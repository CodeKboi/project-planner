import type { App } from "obsidian";
import type { Actions } from "../../actions";
import type { PlannerSettings } from "../../settings/settings";
import type { GanttState } from "./state";

/** Parts of the view that live outside the components. */
export interface GanttHost {
  app: App;
  actions: Actions;
  settings(): PlannerSettings;
  stateChanged(state: GanttState): void;
}

/** A button on a row. `name` is its icon. */
export interface Shortcut {
  name: string;
  label: string;
  run(): void;
}

/** The colour of a project's bars. What isn't a colour in the note is ignored. */
export const barColor = (color: string | undefined): string =>
  color !== undefined && CSS.supports("color", color) ? color : "var(--color-blue)";
