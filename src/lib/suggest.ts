import type { PlannerSettings } from "../settings/settings";
import { defaultDateSuggestions, parseDatePhrase } from "./datePhrases";
import { FIELD_EMOJI, PRIORITY_EMOJI } from "./fields";
import { t } from "./i18n";
import { makeId } from "./ids";
import { parseLine } from "./parser";
import { formatField, lineStyle } from "./serializer";
import { buildTree, subtree } from "./tree";
import type { FieldKey, FieldValues, IsoDate, ParsedLine, Priority, Status, Task, TaskNode } from "./types";

export interface SuggestRequest {
  line: string;
  lineNumber: number;
  /** Cursor column in `line`. */
  cursor: number;
  /** Every task in the note as it is now. Only called when tasks or people are to be listed. */
  tasks: () => Task[];
  today: IsoDate;
  /** An ID to offer for this task, which nobody has to think about. */
  randomId?: string;
  settings: Pick<PlannerSettings, "autocomplete" | "autocompleteMinChars" | "syntax">;
}

export interface Suggestion {
  label: string;
  detail?: string;
  /** Columns to replace in the line, and what with. The cursor goes after `text`. */
  from: number;
  to: number;
  text: string;
  /** A field was picked, so its values should be suggested next. */
  continues: boolean;
  /** An ID to add to another task, which `text` refers to. */
  assignId?: { line: number; id: string };
}

type OfferedKey =
  | "due"
  | "start"
  | "end"
  | "scheduled"
  | "dependsOn"
  | "parent"
  | "id"
  | "priority"
  | "progress"
  | "people"
  | "hours"
  | "starred";

interface Field {
  key: OfferedKey;
  label: string;
  /** Can be typed in full instead of the keyword. Like the keyword, the same in every language. */
  name: string;
  keyword: string;
  /** Emoji that comes before a value. Priority and starred have none: the emoji is the value. */
  marker?: string;
}

/** In the order they are offered. */
const FIELDS: Field[] = [
  { key: "due", label: t("Due"), name: "due", keyword: "due", marker: FIELD_EMOJI.due },
  { key: "start", label: t("Start"), name: "start", keyword: "start", marker: FIELD_EMOJI.start },
  { key: "end", label: t("End"), name: "end", keyword: "end", marker: FIELD_EMOJI.end },
  { key: "scheduled", label: t("Scheduled"), name: "scheduled", keyword: "sched", marker: FIELD_EMOJI.scheduled },
  { key: "dependsOn", label: t("Depends on"), name: "depends on", keyword: "after", marker: FIELD_EMOJI.dependsOn },
  { key: "parent", label: t("Parent"), name: "parent", keyword: "parent", marker: FIELD_EMOJI.parent },
  { key: "id", label: t("ID"), name: "id", keyword: "id", marker: FIELD_EMOJI.id },
  { key: "priority", label: t("Priority"), name: "priority", keyword: "prio" },
  { key: "progress", label: t("Progress"), name: "progress", keyword: "prog", marker: FIELD_EMOJI.progress },
  { key: "people", label: t("People"), name: "people", keyword: "who", marker: FIELD_EMOJI.people },
  { key: "hours", label: t("Hours"), name: "hours", keyword: "hours", marker: FIELD_EMOJI.hours },
  { key: "starred", label: t("Starred"), name: "starred", keyword: "star" },
];

/** The field a complete word stands for: its keyword or its name. */
const namedField = (word: string): Field | undefined =>
  FIELDS.find(({ keyword, name }) => [keyword, name].includes(word.toLowerCase()));

const PRIORITIES: { value: Priority; label: string }[] = [
  { value: "highest", label: t("Highest") },
  { value: "high", label: t("High") },
  { value: "medium", label: t("Medium") },
  { value: "low", label: t("Low") },
  { value: "lowest", label: t("Lowest") },
];

const STATUS_LABELS: Record<Status, string> = {
  todo: t("To do"),
  "in-progress": t("In progress"),
  done: t("Done"),
  cancelled: t("Cancelled"),
};

const VARIATION_SELECTOR = "\uFE0F";

/** One value of a field, before it is turned into an edit. */
interface Choice {
  label: string;
  detail?: string;
  /** The whole field. */
  text: string;
  /** Just the value, for adding to a comma list. */
  item?: string;
  assignId?: { line: number; id: string };
}

/** What to suggest at the cursor. Empty means the pop-up stays closed. */
export function suggest(request: SuggestRequest): Suggestion[] {
  const { line, cursor, settings } = request;
  if (settings.autocomplete === "off") return [];
  const parsed = parseLine(line);
  if (!parsed) return [];
  const engine = new Engine(request, parsed);
  if (cursor < engine.bodyStart || engine.isInsideSomething()) return [];
  return settings.autocomplete === "trigger" ? engine.afterTrigger() : engine.whileTyping();
}

/** True if `line` lies in a fenced code block. Reads only the lines above it. */
export function isInCodeBlock(getLine: (line: number) => string, line: number): boolean {
  let fence: string | null = null;
  for (let i = 0; i < line; i++) {
    const match = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/.exec(getLine(i));
    const marks = match?.[1];
    if (!marks) continue;
    const info = match[2] ?? "";
    if (fence === null) {
      if (marks.startsWith("~") || !info.includes("`")) fence = marks;
    } else if (marks.startsWith(fence) && !info.trim()) {
      fence = null;
    }
  }
  return fence !== null;
}

class Engine {
  readonly bodyStart: number;
  private readonly before: string;
  private readonly after: string;
  private readonly segments: { segment: ParsedLine["segments"][number]; start: number; end: number }[] = [];

  constructor(
    private readonly request: SuggestRequest,
    private readonly parsed: ParsedLine,
  ) {
    const { line, cursor } = request;
    let start = line.length - parsed.segments.reduce((sum, { raw }) => sum + raw.length, 0);
    this.bodyStart = start;
    this.before = line.slice(0, cursor);
    this.after = line.slice(cursor);
    for (const segment of parsed.segments) {
      this.segments.push({ segment, start, end: start + segment.raw.length });
      start += segment.raw.length;
    }
  }

  /** In a word, a value, a link, inline code or after the block ID, where a field can't go. */
  isInsideSomething(): boolean {
    const { cursor } = this.request;
    const body = this.before.slice(this.bodyStart);
    if (/\S$/.test(body) && /^\S/.test(this.after)) return true;
    if (/\[[^\]]*$/.test(body) || body.split("`").length % 2 === 0) return true;
    return this.segments.some(({ segment, start, end }) => {
      if (cursor <= start || segment.kind === "text") return false;
      if (segment.kind === "blockId") return true;
      return cursor < (segment.style === "dataview" ? end : start + segment.valueEnd);
    });
  }

  afterTrigger(): Suggestion[] {
    const match = /(?:^|\s)(@([^@]*))$/.exec(this.before.slice(this.bodyStart));
    if (!match) return [];
    const typed = match[2] ?? "";
    const from = this.request.cursor - typed.length - 1;
    const [, word = "", filter = ""] = /^(\S*)\s*(.*)$/.exec(typed) ?? [];
    const field = namedField(word);
    if (field) return this.isOffered(field, from) ? this.values(field, filter, from) : [];
    return this.fields(typed, from);
  }

  whileTyping(): Suggestion[] {
    return this.afterMarker() ?? this.afterKeyword() ?? this.afterSpace();
  }

  /** Null means the cursor isn't at a field's value, so the next rule should be tried. */
  private afterMarker(): Suggestion[] | null {
    let field: Field | undefined;
    let from = -1;
    for (const candidate of FIELDS) {
      const marker = candidate.marker?.replace(VARIATION_SELECTOR, "");
      const at = marker ? this.before.lastIndexOf(marker) : -1;
      if (marker && at > from && at >= this.bodyStart) [field, from] = [candidate, at];
    }
    if (!field?.marker) return null;
    const length = field.marker.replace(VARIATION_SELECTOR, "").length;
    const typed = this.before.slice(from + length).replace(VARIATION_SELECTOR, "");
    // A second ⛔ is how the repeated format is written.
    if (field.key !== "dependsOn" && !this.isOffered(field, from)) return this.isPartial(typed) ? [] : null;

    const isList = field.key === "dependsOn" || field.key === "people";
    const comma = isList ? typed.lastIndexOf(",") : -1;
    const filter = typed.slice(comma + 1);
    const itemFrom = this.request.cursor - filter.length;
    const listed = comma < 0 ? [] : typed.slice(0, comma).split(",").map((item) => item.trim());
    const choices = this.choices(field.key, filter.trimStart(), comma < 0 ? from : itemFrom, listed);
    const suggestions = choices.map((choice) => {
      if (comma < 0) return (field.key === "dependsOn" ? this.addToList(choice, from) : null) ?? this.finish(choice, from);
      const space = field.key === "people" ? " " : "";
      return this.finish({ ...choice, text: `${space}${choice.item ?? ""}` }, itemFrom);
    });
    if (suggestions.some((suggestion) => this.isAlreadyWritten(suggestion))) return null;
    if (suggestions.length > 0) return suggestions;
    return this.isPartial(typed) || (comma >= 0 && !filter.trim()) ? [] : null;
  }

  private afterKeyword(): Suggestion[] | null {
    const regionStart = this.textStart();
    const region = this.before.slice(regionStart);
    let lastFilter: string | null = null;
    // The earliest keyword whose filter matches wins, so "due end of week" is one phrase.
    // It needs the space after it: Enter straight after "Make a start" should end the line.
    for (const word of region.matchAll(/\S+(?=\s)/g)) {
      const from = regionStart + word.index;
      const field = namedField(word[0]);
      if (!field || !this.startsWord(from) || !this.isOffered(field, from)) continue;
      lastFilter = this.before.slice(from + word[0].length);
      const suggestions = this.values(field, lastFilter.trimStart(), from);
      if (suggestions.length > 0) return suggestions;
    }
    return lastFilter !== null && this.isPartial(lastFilter) ? [] : null;
  }

  private afterSpace(): Suggestion[] {
    const word = /\S*$/.exec(this.before.slice(this.textStart()))?.[0] ?? "";
    const from = this.request.cursor - word.length;
    if (from <= this.bodyStart || !this.startsWord(from) || namedField(word)) return [];
    const isLongEnough = this.without(from).title.length >= this.request.settings.autocompleteMinChars;
    return isLongEnough ? this.fields(word, from) : [];
  }

  /** Column where the plain text around the cursor starts, after the last field. */
  private textStart(): number {
    let start = this.bodyStart;
    for (const { segment, start: segmentStart, end } of this.segments) {
      if (segment.kind !== "field" || end > this.request.cursor) continue;
      // An emoji people field has no closing mark and takes in all the words typed after it.
      const isOpenEnded = segment.key === "people" && segment.style === "emoji";
      const firstName = /^[^\s,]*/.exec(segment.raw.slice(segment.valueStart))?.[0] ?? "";
      start = isOpenEnded ? segmentStart + segment.valueStart + firstName.length : end;
    }
    return start;
  }

  private startsWord(column: number): boolean {
    return column === this.bodyStart || /\s/.test(this.before.charAt(column - 1));
  }

  /** Still in the first word after a field or keyword. */
  private isPartial(typed: string): boolean {
    return !/\S\s/.test(typed);
  }

  private isAlreadyWritten({ from, text }: Suggestion): boolean {
    return this.before.slice(from).trim() === text.trim();
  }

  /** The line as it would be without what is being typed from `from` on. */
  private without(from: number): ParsedLine {
    return parseLine(this.before.slice(0, from) + this.after) ?? this.parsed;
  }

  private isOffered({ key }: Field, from: number): boolean {
    const { fields, invalid } = this.without(from);
    // A task can wait on several others.
    if (key === "dependsOn") return !invalid.includes(key);
    return fields[key] === undefined && !invalid.includes(key);
  }

  /* ---------- what is offered ---------- */

  private fields(query: string, from: number): Suggestion[] {
    const typed = query.toLowerCase();
    return FIELDS.filter(
      (field) =>
        [field.label.toLowerCase(), field.name, field.keyword].some((text) => text.startsWith(typed)) && this.isOffered(field, from),
    ).map((field) => {
      if (field.key === "starred") {
        return this.finish({ label: field.label, detail: FIELD_EMOJI.starred, text: this.write(from)("starred", true) }, from);
      }
      return {
        label: field.key === "dependsOn" && this.without(from).fields.dependsOn ? t("Depends on another task") : field.label,
        detail: field.marker ?? PRIORITY_EMOJI.highest,
        from,
        to: this.request.cursor,
        text: `${this.opener(field, from)} `,
        continues: true,
      };
    });
  }

  /** What to insert for a picked field so that its values are suggested next. */
  private opener({ keyword, marker }: Field, from: number): string {
    const { autocomplete, syntax } = this.request.settings;
    if (autocomplete === "trigger") return `@${keyword}`;
    // With text behind it, an emoji would take the next word as its value.
    const useMarker = marker && !this.after.trim() && lineStyle(this.without(from), syntax) === "emoji";
    return useMarker ? marker : keyword;
  }

  private values({ key }: Field, filter: string, from: number): Suggestion[] {
    return this.choices(key, filter, from, []).map((choice) => (key === "dependsOn" ? this.addToList(choice, from) : null) ?? this.finish(choice, from));
  }

  /** Puts another dependency in the list that the line has, unless each gets its own emoji. */
  private addToList(choice: Choice, from: number): Suggestion | null {
    const existing = this.segments.find(({ segment, end }) => segment.kind === "field" && segment.key === "dependsOn" && segment.valid && end <= from);
    if (existing?.segment.kind !== "field" || choice.item === undefined) return null;
    const { style, valueEnd } = existing.segment;
    if (style === "emoji" && this.request.settings.syntax.dependencyFormat === "repeat") return null;
    const at = existing.start + valueEnd;
    const between = this.before.slice(at, from).trimEnd();
    return this.finish({ ...choice, text: `${style === "emoji" ? "," : ", "}${choice.item}${between}` }, at);
  }

  private finish({ label, detail, text, assignId }: Choice, from: number): Suggestion {
    const space = this.after === "" || /^\S/.test(this.after) ? " " : "";
    return { label, detail, from, to: this.request.cursor, text: text + space, continues: false, assignId };
  }

  private write(from: number) {
    const { syntax } = this.request.settings;
    const style = lineStyle(this.without(from), syntax);
    return <K extends FieldKey>(key: K, value: FieldValues[K]): string => {
      const asDataview =
        (key === "dependsOn" && syntax.dependencyFormat === "dataview") ||
        // An emoji people field would take in the words behind the cursor.
        (key === "people" && /^\s*[\p{L}\p{N}]/u.test(this.after));
      return formatField(key, value, asDataview ? "dataview" : style);
    };
  }

  private choices(key: OfferedKey, rawFilter: string, from: number, listed: string[]): Choice[] {
    const write = this.write(from);
    const filter = rawFilter.toLowerCase().replace(/\s+/g, " ");
    switch (key) {
      case "due":
      case "start":
      case "end":
      case "scheduled":
        return this.dates(filter).map(({ label, date }) => ({ label, detail: date, text: write(key, date) }));
      case "dependsOn":
        return this.tasks(key, filter, from, listed).map((task) => ({ ...task, text: write(key, [task.item]) }));
      case "parent":
        return this.tasks(key, filter, from, listed).map((task) => ({ ...task, text: write(key, task.item) }));
      case "id":
        return this.ids(filter, from).map(({ id, detail }) => ({ label: id, detail, text: write(key, id) }));
      case "priority":
        return PRIORITIES.filter(({ value, label }) => [value, label.toLowerCase()].some((text) => text.startsWith(filter.trim())))
          .sort((a, b) => Number(b.value === filter.trim()) - Number(a.value === filter.trim()))
          .map(({ value, label }) => ({ label, detail: PRIORITY_EMOJI[value], text: write(key, value) }));
      case "progress": {
        const typed = /^(\d{1,3})%?$/.exec(filter)?.[1];
        const numbers = typed ? [Math.min(Number(typed), 100)] : filter ? [] : [0, 25, 50, 75, 100];
        return numbers.map((value) => ({ label: `${value}%`, text: write(key, value) }));
      }
      case "people":
        return this.people(filter, listed).map((name) => ({ label: name, text: write(key, [name]), item: name }));
      case "hours": {
        const typed = /^(\d+(?:\.\d+)?)h?$/.exec(filter)?.[1];
        return typed ? [{ label: `${Number(typed)}h`, text: write(key, Number(typed)) }] : [];
      }
      case "starred":
        return filter ? [] : [{ label: t("Starred"), detail: FIELD_EMOJI.starred, text: write(key, true) }];
    }
  }

  /** A random one, and one made from the task's text. Another can be typed after the emoji; offering that too would get in the way of texts like "Renew id card". */
  private ids(typed: string, from: number): { id: string; detail: string }[] {
    const { tasks, lineNumber, randomId } = this.request;
    const used = tasks().flatMap(({ line, parsed }) => (line === lineNumber ? [] : (parsed.fields.id ?? [])));
    const made = makeId(this.without(from).title, used);
    return [
      // Not while something is typed, which could start like it by chance.
      ...(randomId !== undefined && !typed && !used.includes(randomId) ? [{ id: randomId, detail: t("Random") }] : []),
      ...(made.startsWith(typed) ? [{ id: made, detail: t("From the text") }] : []),
    ];
  }

  private dates(filter: string): { label: string; date: IsoDate }[] {
    const { today } = this.request;
    const dates: { label: string; date: IsoDate }[] = defaultDateSuggestions(today).filter(({ label, phrase }) => [label.toLowerCase(), phrase].some((text) => text.startsWith(filter)));
    const date = parseDatePhrase(filter, today);
    if (date && !dates.some((other) => other.date === date)) {
      const label = filter.trim();
      dates.push({ label: label.charAt(0).toUpperCase() + label.slice(1), date });
    }
    return dates;
  }

  private people(filter: string, listed: string[]): string[] {
    const { tasks, lineNumber } = this.request;
    const names = tasks().flatMap((task) => (task.line === lineNumber ? [] : (task.parsed.fields.people ?? [])));
    return [...new Set(names)]
      .filter((name) => !listed.includes(name) && matchRank(name, filter.trim()) !== null)
      .sort((a, b) => a.localeCompare(b));
  }

  private tasks(key: "dependsOn" | "parent", filter: string, from: number, listed: string[]) {
    const { lineNumber } = this.request;
    const own = this.without(from);
    // The half-typed value could already read as somebody's ID.
    const tasks = this.request.tasks().map((task) => (task.line === lineNumber ? { ...task, parsed: own } : task));
    const tree = buildTree(tasks);
    const self = tree.byLine.get(lineNumber);
    const excluded = new Set(self ? (key === "parent" ? subtree(self) : waitingOn(self)) : []);
    const taken = tasks.flatMap(({ parsed }) => parsed.fields.id ?? []);
    const used = key === "dependsOn" ? [...listed, ...(own.fields.dependsOn ?? [])] : [];

    return [...tree.byLine.values()]
      .flatMap((node) => {
        const { title, status, fields } = node.task.parsed;
        const isUsed = fields.id !== undefined && used.includes(fields.id);
        if (!title || isUsed || excluded.has(node) || node.task.line === lineNumber) return [];
        const id = fields.id?.toLowerCase();
        const rank = matchRank(title, filter) ?? (id?.startsWith(filter.trim()) ? 1 : null);
        const isClosed = status === "done" || status === "cancelled";
        return rank === null ? [] : [{ node, rank: rank + (isClosed ? 0.5 : 0) }];
      })
      .sort((a, b) => a.rank - b.rank)
      .map(({ node }) => {
        const { line, parsed } = node.task;
        const item = parsed.fields.id ?? makeId(parsed.title, taken);
        return {
          label: parsed.title,
          detail: STATUS_LABELS[parsed.status],
          item,
          assignId: parsed.fields.id === undefined ? { line, id: item } : undefined,
        };
      });
  }
}

/** 0 if the text starts with the filter, 1 if a later word does, null if none does. */
function matchRank(text: string, filter: string): number | null {
  const lower = text.toLowerCase();
  if (lower.startsWith(filter)) return 0;
  for (let at = lower.indexOf(filter); at >= 0; at = lower.indexOf(filter, at + 1)) {
    if (!/[\p{L}\p{N}]/u.test(lower.charAt(at - 1))) return 1;
  }
  return null;
}

/**
 * Tasks that can't be finished before `self`, so it can't wait on them. Subtasks
 * wait on what their parent waits on, and a parent waits on its subtasks.
 */
function waitingOn(self: TaskNode): Set<TaskNode> {
  const waiting = new Set(subtree(self));
  // The set grows while it is walked.
  for (const node of waiting) {
    for (const dependent of node.dependents) for (const child of subtree(dependent)) waiting.add(child);
    if (node.parent) waiting.add(node.parent);
  }
  return waiting;
}
