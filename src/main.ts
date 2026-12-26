import { Plugin } from "obsidian";
import { registerCommands } from "./commands";
import { Planner } from "./planner";
import { DEFAULT_SETTINGS, type PlannerSettings } from "./settings/settings";
import { SettingsTab } from "./settings/SettingsTab";
import { FieldSuggest } from "./ui/FieldSuggest";

export default class ProjectPlannerPlugin extends Plugin {
  settings: PlannerSettings = DEFAULT_SETTINGS;

  async onload(): Promise<void> {
    await this.loadSettings();
    const settings = () => this.settings;
    const save = () => this.saveData(this.settings);

    const planner = new Planner(this, settings);
    registerCommands(this, planner, settings);
    this.registerEditorSuggest(new FieldSuggest(this, planner.store, settings, save));
    this.addSettingTab(
      new SettingsTab(this.app, this, settings, async () => {
        await save();
        // The status characters decide how every note reads.
        await planner.indexAll();
      }),
    );
  }

  private async loadSettings(): Promise<void> {
    const saved = ((await this.loadData()) ?? {}) as Partial<PlannerSettings>;
    const syntax = { ...DEFAULT_SETTINGS.syntax, ...saved.syntax };
    this.settings = { ...DEFAULT_SETTINGS, ...saved, syntax: { ...syntax, statusChars: { ...DEFAULT_SETTINGS.syntax.statusChars, ...syntax.statusChars } } };
  }
}
