import {
  EditorSuggest,
  Notice,
  type Editor,
  type EditorChange,
  type EditorPosition,
  type EditorSuggestContext,
  type EditorSuggestTriggerInfo,
  type Plugin,
  Platform,
  type TFile,
} from "obsidian";
import { t } from "../lib/i18n";
import { randomId } from "../lib/ids";
import { parseNote } from "../lib/parser";
import { setFields } from "../lib/serializer";
import { isInCodeBlock, suggest, type Suggestion } from "../lib/suggest";
import type { IsoDate, Shift, Task, TaskStore } from "../lib/types";
import type { PlannerSettings } from "../settings/settings";
import { shiftAfterTyping } from "../writer/apply";

const CHECKBOX = /^\s*(?:[-*+]|\d+[.)])\s+\[.{1,2}\]\s/;

/** What is known about end dates that are being changed by hand. */
export interface EndDates {
  /** The end a task had before the typing began. */
  before(path: string, raw: string): IsoDate | undefined;
  /** Told when a picked date moved the tasks downstream along. */
  shifted(path: string, shift: Shift): void;
}

/** Offers fields and their values while a task line is typed. */
export class FieldSuggest extends EditorSuggest<Suggestion> {
  /** Not `suggestions`: Obsidian keeps its own list under that name, which the types do not show. */
  private offered: Suggestion[] = [];
  /** The line Esc was pressed on. */
  private dismissed: { path: string; line: number } | null = null;
  /** A line as a pick left it. Stays closed until more is typed, so Enter starts a new line. */
  private finished: string | null = null;
  /** Stays the same until it is used, so that the list doesn't change while typing. */
  private nextId = randomId();

  constructor(
    private readonly plugin: Plugin,
    private readonly store: TaskStore,
    private readonly getSettings: () => PlannerSettings,
    private readonly saveSettings: () => Promise<void>,
    private readonly ends: EndDates,
  ) {
    super(plugin.app);
  }

  onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null): EditorSuggestTriggerInfo | null {
    if (this.dismissed && (this.dismissed.line !== cursor.line || this.dismissed.path !== file?.path)) {
      this.dismissed = null;
    }
    if (this.dismissed || !file || !this.store.getProject(file.path)) return null;
    const line = editor.getLine(cursor.line);
    if (line === this.finished) return null;
    this.finished = null;

    this.offered = this.compute(cursor, editor);
    const [first] = this.offered;
    if (!first) return null;
    return { start: { line: cursor.line, ch: first.from }, end: cursor, query: line.slice(first.from, cursor.ch) };
  }

  /** Runs right after `onTrigger`, and only when the pop-up is really about to show. */
  getSuggestions(): Suggestion[] {
    this.showTasksNotice();
    return this.offered;
  }

  renderSuggestion({ label, detail }: Suggestion, el: HTMLElement): void {
    el.addClass("mod-complex");
    el.createDiv("suggestion-content").createDiv({ cls: "suggestion-title", text: label });
    // Next to it, a phone's narrow pop-up would break the words.
    if (detail && Platform.isPhone) el.querySelector(".suggestion-content")?.createDiv({ cls: "suggestion-note", text: detail });
    else if (detail) el.createDiv("suggestion-aux").createSpan({ cls: "suggestion-flair", text: detail });
  }

  selectSuggestion(picked: Suggestion): void {
    const context: EditorSuggestContext | null = this.context;
    this.close();
    if (!context) return;
    const { editor } = context;
    const cursor = editor.getCursor();
    // The pop-up trails typing by a moment, so make sure the pick still fits the text.
    const key = JSON.stringify(picked);
    if (!this.compute(cursor, editor).some((current) => JSON.stringify(current) === key)) return;

    const { from, to, text, assignId, continues } = picked;
    if (text.includes(this.nextId)) this.nextId = randomId();
    const { line } = cursor;
    const changes: EditorChange[] = [{ from: { line, ch: from }, to: { line, ch: to }, text }];
    if (assignId) {
      const raw = editor.getLine(assignId.line);
      changes.push({
        from: { line: assignId.line, ch: 0 },
        to: { line: assignId.line, ch: raw.length },
        text: setFields(raw, { id: assignId.id }, this.getSettings().syntax),
      });
    }
    const before = editor.getLine(line);
    const after = before.slice(0, from) + text + before.slice(to);
    this.finished = continues ? null : after;
    const { syntax, subtasks, gantt } = this.getSettings();
    const { lines, shifted } = shiftAfterTyping(editor.getValue(), line, after, this.ends.before(context.file.path, before), {
      syntax, today: localToday(), writeRollups: subtasks.writeRollups, workingDays: gantt.workingDays,
    });
    for (const other of lines) changes.push(changeWithin(other.line, other.before, other.after));
    // As an input event it is an undo step of its own and reopens the pop-up for the values.
    editor.transaction({ changes, selection: { from: { line, ch: from + text.length } } }, "input.autocomplete");
    if (shifted) this.ends.shifted(context.file.path, shifted);
  }

  /** Obsidian calls this for Esc only, unlike `close`. It is missing from the published types. */
  onEscapeKey(): void {
    if (this.context) this.dismissed = { path: this.context.file.path, line: this.context.start.line };
    this.close();
  }

  private compute(cursor: EditorPosition, editor: Editor): Suggestion[] {
    const line = editor.getLine(cursor.line);
    if (!CHECKBOX.test(line)) return [];
    const settings = this.getSettings();
    let tasks: Task[] | undefined;
    const suggestions = suggest({
      line,
      lineNumber: cursor.line,
      cursor: cursor.ch,
      // The store trails typing by up to a few seconds, so its line numbers can be off.
      tasks: () => (tasks ??= parseNote(editor.getValue(), undefined, settings.syntax.statusChars).tasks),
      today: localToday(),
      randomId: this.nextId,
      settings,
    });
    return suggestions.length > 0 && isInCodeBlock((i) => editor.getLine(i), cursor.line) ? [] : suggestions;
  }

  private showTasksNotice(): void {
    const settings = this.getSettings();
    if (settings.tasksNoticeShown) return;
    const { plugins } = this.plugin.app as unknown as { plugins?: { enabledPlugins?: Set<string> } };
    if (!plugins?.enabledPlugins?.has("obsidian-tasks-plugin")) return;
    settings.tasksNoticeShown = true;
    void this.saveSettings();
    new Notice(
      t("The Tasks plugin has its own pop-up for dates. To see only one menu at a time, turn off auto-suggest in the settings of the Tasks plugin."),
      10_000,
    );
  }
}

/** Replaces only the part of a line that differs. */
function changeWithin(line: number, before: string, after: string): EditorChange {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < Math.min(before.length, after.length) - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { from: { line, ch: start }, to: { line, ch: before.length - tail }, text: after.slice(start, after.length - tail) };
}

function localToday(): IsoDate {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
