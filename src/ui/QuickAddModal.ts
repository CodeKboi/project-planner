import { type App, DropdownComponent, Modal, Notice, Setting } from "obsidian";
import { t } from "../lib/i18n";
import type { FieldEdits, PlannerApi } from "../lib/types";
import { DATE_LIMITS, formButtons, labelled } from "./prompts";

const DATES = { start: t("Start"), end: t("End"), due: t("Due") };
/** Option value for no section. Other options are `#` plus the title, so no title can clash with it. */
const NO_SECTION = "";

export class QuickAddModal extends Modal {
  private unsubscribe?: () => void;
  private busy = false;

  constructor(
    app: App,
    private readonly api: PlannerApi,
    private readonly defaultPath?: string,
  ) {
    super(app);
  }

  onOpen(): void {
    const { store } = this.api;
    if (!store.projects().length) {
      new Notice(t("There are no projects yet. Create one first."));
      this.close();
      return;
    }
    this.setTitle(t("Add task to project"));
    const form = this.contentEl.createEl("form");

    const textRow = new Setting(form);
    let text!: HTMLInputElement;
    textRow.addText((component) => {
      text = component.setPlaceholder(t("What needs doing?")).inputEl;
      component.onChange(() => textRow.setErrorMessage(null));
    });
    labelled(textRow, t("Task"), text);

    let project!: DropdownComponent;
    let section!: DropdownComponent;
    const projectRow = new Setting(form).addDropdown((component) => (project = component));
    labelled(projectRow, t("Project"), project.selectEl);
    const sectionRow = new Setting(form).addDropdown((component) => (section = component));
    labelled(sectionRow, t("Section"), section.selectEl);

    const fill = (component: DropdownComponent, options: [value: string, label: string][], wanted: string): void => {
      component.selectEl.empty();
      for (const [value, label] of options) component.addOption(value, label);
      if (options.some(([value]) => value === wanted)) component.setValue(wanted);
    };
    const fillSections = (): void => {
      const titles = new Set(store.getProject(project.getValue())?.note.sections.map((s) => s.title));
      const options = [...titles].map((title): [string, string] => [`#${title}`, title]);
      fill(section, [[NO_SECTION, t("No section")], ...options], section.getValue());
    };
    const fillProjects = (wanted: string): void => {
      fill(project, store.projects().map((p) => [p.path, p.name]), wanted);
      fillSections();
    };
    fillProjects(this.defaultPath ?? "");
    project.onChange(fillSections);
    this.unsubscribe = store.subscribe(() => fillProjects(project.getValue()));

    const dates = Object.entries(DATES).map(([key, name]) => {
      const setting = new Setting(form);
      const input = setting.controlEl.createEl("input", { type: "date", attr: DATE_LIMITS });
      labelled(setting, name, input);
      return { key: key as keyof typeof DATES, input };
    });
    formButtons(form, t("Add task"), () => this.close());

    const submit = async (): Promise<void> => {
      if (this.busy) return;
      const title = text.value.trim();
      if (!title) {
        textRow.setErrorMessage(t("Enter some text for the task."));
        text.focus();
        return;
      }
      const edits: FieldEdits = {};
      for (const { key, input } of dates) if (input.value) edits[key] = input.value;
      const heading = section.getValue();
      this.busy = form.inert = true;
      try {
        const { ok } = await this.api.dispatch({
          type: "addTask",
          path: project.getValue(),
          section: heading === NO_SECTION ? null : heading.slice(1),
          task: { text: title, fields: edits },
        });
        if (ok) this.close();
      } finally {
        this.busy = form.inert = false;
      }
      text.focus();
    };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void submit();
    });
    text.focus();
  }

  onClose(): void {
    this.unsubscribe?.();
    this.contentEl.empty();
  }
}
