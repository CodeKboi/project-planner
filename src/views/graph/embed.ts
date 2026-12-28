import { type App, MarkdownRenderChild, type Plugin } from "obsidian";
import { mount, unmount } from "svelte";
import type { Actions } from "../../actions";
import type { PlannerSettings } from "../../settings/settings";
import { readId } from "./build";
import Embed from "./Embed.svelte";
import { GRAPH_VIEW } from "./GraphView";

export interface EmbedHost {
  app: App;
  store: Actions["planner"]["store"];
  settings(): PlannerSettings;
  indexed: Promise<void>;
  open(id: string): void;
}

/** Shows a project's graph, read-only, for code blocks with the language `markdown-project-planner`. */
export function registerEmbed(plugin: Plugin, actions: Actions, settings: () => PlannerSettings): void {
  const { app } = plugin;
  const host: EmbedHost = {
    app,
    store: actions.planner.store,
    settings,
    indexed: actions.planner.ready,
    open: (id) => void app.workspace.getLeaf("tab").setViewState({ type: GRAPH_VIEW, active: true, state: { project: id } }),
  };
  plugin.registerMarkdownCodeBlockProcessor("markdown-project-planner", (source, el, context) => {
    context.addChild(new GraphEmbed(el, readId(source), host));
  });
}

class GraphEmbed extends MarkdownRenderChild {
  private component: Record<string, unknown> | null = null;

  constructor(
    containerEl: HTMLElement,
    private readonly projectId: string,
    private readonly host: EmbedHost,
  ) {
    super(containerEl);
  }

  onload(): void {
    this.show();
    // A note in another window is drawn in the main one first, and styles and listeners belong to a window.
    this.register(
      this.containerEl.onWindowMigrated(() => {
        this.clear();
        this.show();
      }),
    );
  }
  onunload(): void {
    this.clear();
  }

  private show(): void {
    this.component = mount(Embed, { target: this.containerEl, props: { id: this.projectId, host: this.host } });
  }
  private clear(): void {
    if (this.component) void unmount(this.component);
    this.component = null;
  }
}
