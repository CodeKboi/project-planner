import { ItemView, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { mount, unmount } from "svelte";
import type { Actions } from "../../actions";
import { t } from "../../lib/i18n";
import type { PlannerSettings } from "../../settings/settings";
import Graph from "./Graph.svelte";
import { type GraphState, readState } from "./state";
import type { GraphHost } from "./ui";

export const GRAPH_VIEW = "markdown-project-planner-graph";

interface GraphComponent {
  setState(state: GraphState): void;
  refresh(): void;
}

export class GraphView extends ItemView {
  private graphState: GraphState;
  private graphComponent: GraphComponent | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plannerActions: Actions,
    private readonly getSettings: () => PlannerSettings,
  ) {
    super(leaf);
    this.icon = "workflow";
    this.navigation = true;
    this.graphState = { project: null, showDone: getSettings().graph.showDone, showCancelled: false, expanded: [] };
  }

  getViewType(): string {
    return GRAPH_VIEW;
  }
  getDisplayText(): string {
    return t("Project graph");
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), ...this.graphState };
  }
  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    this.graphState = readState(state, this.graphState);
    this.graphComponent?.setState(this.graphState);
  }

  /** Shows a project, by its ID. */
  showProject(id: string): void {
    if (id === this.graphState.project) return;
    this.stateChanged({ ...this.graphState, project: id, expanded: [] });
    this.graphComponent?.setState(this.graphState);
  }

  /** Redraws the graph, for when the settings have changed. */
  refresh(): void {
    this.graphComponent?.refresh();
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("markdown-project-planner-graph");
    this.mountGraph();
    // Styles, listeners and the canvas belong to the window the graph was drawn in.
    this.register(
      this.contentEl.onWindowMigrated(() => {
        void this.unmountGraph().then(() => this.mountGraph());
      }),
    );
  }
  async onClose(): Promise<void> {
    await this.unmountGraph();
  }

  private mountGraph(): void {
    const { app, plannerActions: actions } = this;
    const host: GraphHost = {
      app,
      actions,
      settings: this.getSettings,
      stateChanged: (state) => this.stateChanged(state),
    };
    this.graphComponent = mount(Graph, { target: this.contentEl, props: { host, initial: this.graphState } }) as unknown as GraphComponent;
  }
  private async unmountGraph(): Promise<void> {
    const { graphComponent } = this;
    this.graphComponent = null;
    if (graphComponent) await unmount(graphComponent);
  }

  private stateChanged(state: GraphState): void {
    this.graphState = state;
    this.app.workspace.requestSaveLayout();
  }
}
