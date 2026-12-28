import { type HoverParent, type HoverPopover, ItemView, Keymap, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { mount, unmount } from "svelte";
import type { Actions } from "../../actions";
import type { BoardFilter } from "../../lib/boardTypes";
import { t } from "../../lib/i18n";
import type { PlannerSettings } from "../../settings/settings";
import Board from "./Board.svelte";
import { defaultFilter, readFilter } from "./filter";
import type { BoardHost } from "./ui";

export const BOARD_VIEW = "markdown-project-planner-board";

interface BoardComponent {
  setFilter(filter: BoardFilter): void;
  refresh(): void;
}

export class BoardView extends ItemView implements HoverParent {
  hoverPopover: HoverPopover | null = null;
  private boardFilter: BoardFilter;
  private quickAddProject: string | null = null;
  private boardComponent: BoardComponent | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plannerActions: Actions,
    private readonly getSettings: () => PlannerSettings,
    private readonly saveSettings: () => Promise<void>,
  ) {
    super(leaf);
    this.icon = "square-kanban";
    this.navigation = true;
    this.boardFilter = defaultFilter(getSettings().board);
  }

  getViewType(): string {
    return BOARD_VIEW;
  }
  getDisplayText(): string {
    return t("Board");
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), filter: this.boardFilter, quickAddProject: this.quickAddProject };
  }
  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    const { filter, quickAddProject } = (state ?? {}) as Record<string, unknown>;
    if (typeof quickAddProject === "string") this.quickAddProject = quickAddProject;
    if (filter === undefined) return;
    this.boardFilter = readFilter(filter, this.getSettings().board);
    this.boardComponent?.setFilter(this.boardFilter);
  }

  /** Shows one project, by its ID. */
  showProject(id: string): void {
    this.filterChanged({ ...this.boardFilter, projects: [id] });
    this.boardComponent?.setFilter(this.boardFilter);
  }

  /** Redraws the board, for when the settings have changed. */
  refresh(): void {
    this.boardComponent?.refresh();
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("markdown-project-planner-board");
    this.mountBoard();
    // Styles and listeners belong to the window the board was drawn in.
    this.register(
      this.contentEl.onWindowMigrated(() => {
        void this.unmountBoard().then(() => this.mountBoard());
      }),
    );
  }
  async onClose(): Promise<void> {
    await this.unmountBoard();
  }

  private mountBoard(): void {
    const { app, plannerActions: actions } = this;
    const host: BoardHost = {
      app,
      actions,
      settings: this.getSettings,
      saveSettings: this.saveSettings,
      filterChanged: (filter) => this.filterChanged(filter),
      lastProject: () => this.quickAddProject,
      rememberProject: (id) => {
        this.quickAddProject = id;
        app.workspace.requestSaveLayout();
      },
      openLink: (event, target, from) => void app.workspace.openLinkText(target, from, Keymap.isModEvent(event)),
      hoverLink: (event, linktext, sourcePath) =>
        app.workspace.trigger("hover-link", {
          event,
          source: BOARD_VIEW,
          hoverParent: this,
          targetEl: event.currentTarget,
          linktext,
          sourcePath,
        }),
    };
    const props = { host, initial: this.boardFilter };
    this.boardComponent = mount(Board, { target: this.contentEl, props }) as unknown as BoardComponent;
  }
  private async unmountBoard(): Promise<void> {
    const { boardComponent } = this;
    this.boardComponent = null;
    if (boardComponent) await unmount(boardComponent);
  }

  private filterChanged(filter: BoardFilter): void {
    this.boardFilter = filter;
    this.app.workspace.requestSaveLayout();
  }
}
