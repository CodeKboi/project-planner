import { type App, Modal, prepareFuzzySearch, type SearchResult, Setting, SuggestModal } from "obsidian";
import { plural, t } from "../lib/i18n";

let lastId = 0;

/** Names a setting with a real `<label>` for its input, which `setName` alone does not do. */
export function labelled(setting: Setting, name: string, input: HTMLElement): Setting {
  if (!input.id) input.id = `markdown-project-planner-input-${++lastId}`;
  const fragment = createFragment();
  fragment.createEl("label", { text: name, attr: { for: input.id } });
  return setting.setName(fragment);
}

/** Opens a modal and resolves when it closes, however that happens. */
function ask<T>(app: App, title: string, cancelled: T, build: (modal: Modal, finish: (answer: T) => void) => void): Promise<T> {
  return new Promise((resolve) => {
    let answer = cancelled;
    const modal = new Modal(app);
    modal.setTitle(title);
    modal.onClose = () => {
      modal.contentEl.empty();
      resolve(answer);
    };
    build(modal, (value) => {
      answer = value;
      modal.close();
    });
  });
}

/** A yes-or-no question, with a list of what it is about. */
export function confirm(app: App, options: { title: string; text: string; items?: string[]; confirmText: string }): Promise<boolean> {
  return ask<boolean>(app, options.title, false, (modal, finish) => {
    modal.contentEl.createEl("p", { text: options.text });
    const { items = [] } = options;
    if (items.length) {
      const list = modal.contentEl.createEl("ul");
      for (const item of items.slice(0, 10)) list.createEl("li", { text: item });
      if (items.length > 10) list.createEl("li", { text: plural(items.length - 10, "and {n} more", "and {n} more") });
    }
    new Setting(modal.contentEl)
      .addButton((b) => b.setButtonText(t("Cancel")).onClick(() => finish(false)))
      .addButton((b) => b.setButtonText(options.confirmText).setCta().onClick(() => finish(true)));
    modal.open();
  });
}

/** Asked when a task with open subtasks is completed. */
export function confirmChildren(app: App, count: number): Promise<"all" | "only" | "cancel"> {
  return ask<"all" | "only" | "cancel">(app, t("Complete subtasks too?"), "cancel", (modal, finish) => {
    modal.contentEl.createEl("p", {
      text: plural(
        count,
        "This task has {n} open subtask. Do you want to complete it as well?",
        "This task has {n} open subtasks. Do you want to complete them as well?",
      ),
    });
    new Setting(modal.contentEl)
      .addButton((b) => b.setButtonText(t("Cancel")).onClick(() => finish("cancel")))
      .addButton((b) => b.setButtonText(t("Only this task")).onClick(() => finish("only")))
      .addButton((b) =>
        b
          .setButtonText(plural(count, "Complete it too", "Complete them too"))
          .setCta()
          .onClick(() => finish("all")),
      );
    modal.open();
  });
}

/** Null if cancelled. `validate` returns an error message, or null when the value is fine. */
export function promptText(
  app: App,
  options: {
    title: string;
    label: string;
    placeholder?: string;
    value?: string;
    validate?: (value: string) => string | null;
  },
): Promise<string | null> {
  return ask<string | null>(app, options.title, null, (modal, finish) => {
    const form = modal.contentEl.createEl("form");
    const setting = new Setting(form);
    setting.addText((text) => {
      text.setPlaceholder(options.placeholder ?? "").setValue(options.value ?? "");
      text.onChange(() => setting.setErrorMessage(null));
      labelled(setting, options.label, text.inputEl);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const value = text.getValue().trim();
        const error = options.validate?.(value) ?? null;
        setting.setErrorMessage(error);
        if (error === null) finish(value);
        else text.inputEl.focus();
      });
      formButtons(form, t("OK"), () => modal.close());
      modal.open();
      text.inputEl.select();
    });
  });
}

/** Dates that can be picked. Without a limit, a year can be typed with six digits. */
export const DATE_LIMITS = { min: "1900-01-01", max: "9999-12-31" };

/** Null clears the date, undefined means cancelled. */
export function promptDate(app: App, options: { title: string; value?: string }): Promise<string | null | undefined> {
  return ask<string | null | undefined>(app, options.title, undefined, (modal, finish) => {
    const form = modal.contentEl.createEl("form");
    const setting = new Setting(form);
    const input = setting.controlEl.createEl("input", { type: "date", attr: DATE_LIMITS });
    input.value = options.value ?? "";
    labelled(setting, t("Date"), input);
    // The browser blocks the submit by itself while the date is half typed.
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      finish(input.value || null);
    });
    const buttons = formButtons(form, t("Save"), () => modal.close());
    if (options.value) {
      buttons.addButton((b) => {
        b.setButtonText(t("Clear date")).onClick(() => finish(null));
        b.buttonEl.type = "button";
      });
    }
    modal.open();
    input.focus();
  });
}

/** Cancel and submit buttons. Buttons in a form submit it unless told otherwise. */
export function formButtons(form: HTMLElement, submitText: string, cancel: () => void): Setting {
  return new Setting(form)
    .addButton((b) => {
      b.setButtonText(t("Cancel")).onClick(cancel);
      b.buttonEl.type = "button";
    })
    .addButton((b) => {
      b.setButtonText(submitText).setCta();
      b.buttonEl.type = "submit";
    });
}

class OptionModal<T> extends SuggestModal<{ label: string; value: T }> {
  constructor(
    app: App,
    private readonly items: { label: string; value: T }[],
    placeholder: string,
    private readonly resolve: (value: T | undefined) => void,
  ) {
    super(app);
    this.setPlaceholder(placeholder);
    this.emptyStateText = t("Nothing found");
  }

  getSuggestions(query: string): { label: string; value: T }[] {
    if (!query.trim()) return this.items;
    const search = prepareFuzzySearch(query.trim());
    return this.items
      .map((item) => ({ item, match: search(item.label) }))
      .filter((hit): hit is { item: { label: string; value: T }; match: SearchResult } => hit.match !== null)
      .sort((a, b) => b.match.score - a.match.score)
      .map((hit) => hit.item);
  }

  renderSuggestion(item: { label: string; value: T }, el: HTMLElement): void {
    el.setText(item.label);
  }

  onChooseSuggestion(item: { label: string; value: T }): void {
    this.resolve(item.value);
  }

  onClose(): void {
    super.onClose();
    // Obsidian closes the modal before it reports the choice, so let the choice win.
    window.setTimeout(() => this.resolve(undefined), 0);
  }
}

export function pickOption<T>(app: App, items: { label: string; value: T }[], placeholder: string): Promise<T | undefined> {
  return new Promise((resolve) => new OptionModal(app, items, placeholder, resolve).open());
}
