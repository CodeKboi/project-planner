import "./i18n";
import { Notice, Plugin } from "obsidian";
import { Actions } from "./actions";
import { openBoard, openGantt, openGraph, registerCommands } from "./commands";
import { t } from "./lib/i18n";
import { Planner } from "./planner";
import { DEFAULT_SETTINGS, type PlannerSettings } from "./settings/settings";
import { SettingsTab } from "./settings/SettingsTab";
import { FieldSuggest } from "./ui/FieldSuggest";
import { BOARD_VIEW, BoardView } from "./views/board/BoardView";
import { GANTT_VIEW, GanttView } from "./views/gantt/GanttView";
import { registerEmbed } from "./views/graph/embed";
import { GRAPH_VIEW, GraphView } from "./views/graph/GraphView";

export default class ProjectPlannerPlugin extends Plugin {
  settings: PlannerSettings = DEFAULT_SETTINGS;

  async onload(): Promise<void> {
    await this.loadSettings();
    const settings = () => this.settings;
    const save = () => this.saveData(this.settings);

    const planner = new Planner(this, settings, save);
    const actions = new Actions(this.app, planner, await this.watchForNewBuild(), settings);
    registerCommands(this, actions, settings);
    this.registerEditorSuggest(new FieldSuggest(this, planner.store, settings, save, planner.typedEnds));
    this.registerView(BOARD_VIEW, (leaf) => new BoardView(leaf, actions, settings, save));
    this.registerHoverLinkSource(BOARD_VIEW, { display: t("Board"), defaultMod: true });
    this.registerView(GRAPH_VIEW, (leaf) => new GraphView(leaf, actions, settings));
    this.addRibbonIcon("square-kanban", t("Open board"), () => void openBoard(this.app, planner));
    this.addCommand({ id: "refresh", name: t("Refresh"), callback: () => void actions.refresh() });
    this.addCommand({ id: "open-board", name: t("Open board"), callback: () => void openBoard(this.app, planner) });
    this.addRibbonIcon("workflow", t("Open project graph"), () => void openGraph(this.app, planner));
    this.addCommand({ id: "open-graph", name: t("Open graph"), callback: () => void openGraph(this.app, planner) });
    this.registerView(GANTT_VIEW, (leaf) => new GanttView(leaf, actions, settings));
    registerEmbed(this, actions, settings);
    this.addRibbonIcon("chart-gantt", t("Open Gantt chart"), () => void openGantt(this.app, planner));
    this.addCommand({ id: "open-gantt", name: t("Open Gantt"), callback: () => void openGantt(this.app, planner) });
    this.addSettingTab(
      new SettingsTab(this.app, this, settings, async () => {
        await save();
        // The status characters decide how every note reads.
        await planner.indexAll();
        for (const { view } of [BOARD_VIEW, GRAPH_VIEW, GANTT_VIEW].flatMap((type) => this.app.workspace.getLeavesOfType(type))) {
          if (view instanceof BoardView || view instanceof GraphView || view instanceof GanttView) view.refresh();
        }
      }),
    );
  }

  /** Obsidian keeps running the code it loaded, even after a new build has replaced the file. */
  private async watchForNewBuild(): Promise<() => Promise<boolean>> {
    const { adapter } = this.app.vault;
    const { id, dir } = this.manifest;
    const buildTime = async () => (dir ? (await adapter.stat(`${dir}/main.js`))?.mtime : undefined);
    const loaded = await buildTime();
    return async () => {
      if ((await buildTime()) === loaded) return false;
      // Not in the published types, but it is what the switch in the settings does.
      const { plugins } = this.app as unknown as { plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<boolean> } };
      await plugins.disablePlugin(id);
      if (await plugins.enablePlugin(id)) new Notice(t("Project Planner was updated to the latest build."));
      return true;
    };
  }

  private async loadSettings(): Promise<void> {
    const saved = ((await this.loadData()) ?? {}) as Partial<PlannerSettings>;
    const syntax = { ...DEFAULT_SETTINGS.syntax, ...saved.syntax };
    this.settings = { ...DEFAULT_SETTINGS, ...saved, subtasks: { ...DEFAULT_SETTINGS.subtasks, ...saved.subtasks }, board: { ...DEFAULT_SETTINGS.board, ...saved.board }, graph: { ...DEFAULT_SETTINGS.graph, ...saved.graph }, gantt: { ...DEFAULT_SETTINGS.gantt, ...saved.gantt }, companion: { ...DEFAULT_SETTINGS.companion, ...saved.companion }, activity: { ...saved.activity }, presets: saved.presets ?? [], syntax: { ...syntax, statusChars: { ...DEFAULT_SETTINGS.syntax.statusChars, ...syntax.statusChars } } };
  }
}
