import type { App } from "obsidian";
import type { Actions } from "../../actions";
import type { NodeState } from "../../lib/graphTypes";
import type { TaskNode } from "../../lib/types";
import type { PlannerSettings } from "../../settings/settings";
import type { GraphState } from "./state";

/** Parts of the view that live outside the components. */
export interface GraphHost {
  app: App;
  actions: Actions;
  settings(): PlannerSettings;
  stateChanged(state: GraphState): void;
}

/** What the details panel needs from the graph. */
export interface GraphUi {
  actions: Actions;
  uid(node: TaskNode): string;
  stateOf(node: TaskNode): NodeState;
  /** Selects a task and brings it into view. */
  show(node: TaskNode): void;
  showProject(id: string): void;
  /**
   * Edits a task when earlier edits are done, as it is by then. Resolves to whether anything was
   * written. Works for a task that isn't shown any more, so that leaving one saves what was typed.
   */
  run(path: string, uid: string, work: (node: TaskNode) => Promise<boolean>): Promise<boolean>;
}
