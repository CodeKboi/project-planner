import { ItemView, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { mount, unmount } from "svelte";
import type { Actions } from "../../actions";
import { t } from "../../lib/i18n";
import type { PlannerSettings } from "../../settings/settings";
import Gantt from "./Gantt.svelte";
import { defaultState, type GanttState, readState } from "./state";
import type { GanttHost } from "./ui";

export const GANTT_VIEW = "markdown-project-planner-gantt";

interface GanttComponent {
  setState(state: GanttState): void;
  /** Moves the timeline to where the shown projects are. */
  showStart(): void;
  refresh(): void;
}

export class GanttView extends ItemView {
  private ganttState: GanttState;
  private ganttComponent: GanttComponent | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plannerActions: Actions,
    private readonly getSettings: () => PlannerSettings,
  ) {
    super(leaf);
    this.icon = "chart-gantt";
    this.navigation = true;
    this.ganttState = defaultState(getSettings().gantt.zoom);
  }

  getViewType(): string {
    return GANTT_VIEW;
  }
  getDisplayText(): string {
    return t("Gantt");
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), ...this.ganttState };
  }
  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    this.ganttState = readState(state, this.ganttState);
    this.ganttComponent?.setState(this.ganttState);
  }

  /** Shows one project, by its ID. */
  showProject(id: string): void {
    const { projects } = this.ganttState;
    if (projects.length === 1 && projects[0] === id) return;
    this.stateChanged({ ...this.ganttState, projects: [id] });
    this.ganttComponent?.setState(this.ganttState);
    this.ganttComponent?.showStart();
  }

  /** Redraws the chart, for when the settings have changed. */
  refresh(): void {
    this.ganttComponent?.refresh();
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("markdown-project-planner-gantt");
    this.mountGantt();
    // Styles and listeners belong to the window the chart was drawn in.
    this.register(
      this.contentEl.onWindowMigrated(() => {
        void this.unmountGantt().then(() => this.mountGantt());
      }),
    );
  }
  async onClose(): Promise<void> {
    await this.unmountGantt();
  }

  private mountGantt(): void {
    const { app, plannerActions: actions } = this;
    const host: GanttHost = {
      app,
      actions,
      settings: this.getSettings,
      stateChanged: (state) => this.stateChanged(state),
    };
    this.ganttComponent = mount(Gantt, { target: this.contentEl, props: { host, initial: this.ganttState } }) as unknown as GanttComponent;
  }
  private async unmountGantt(): Promise<void> {
    const { ganttComponent } = this;
    this.ganttComponent = null;
    if (ganttComponent) await unmount(ganttComponent);
  }

  private stateChanged(state: GanttState): void {
    this.ganttState = state;
    this.app.workspace.requestSaveLayout();
  }
}
