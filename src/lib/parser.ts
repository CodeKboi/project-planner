import { KEY_BY_DATAVIEW, readValue } from "./fields";
import { findMilestones, type FoundMilestone } from "./milestones";
import {
  DEFAULT_SYNTAX, type FieldKey, type FieldSegment, type FieldValues, type ListItemRef, type ParsedLine, type ParsedNote,
  type ProjectMeta, type Segment, type Status, type Task,
} from "./types";

type StatusChars = Record<Status, string>;

const CHECKBOX = /^(([ \t]*)(?:[-*+]|\d+[.)])[ \t]+\[)([^\r\n])(\](?:[^\S\r\n]+|(?=\r?$)))([\s\S]*)$/u;
const LIST_ITEM = /^([ \t]*)([-*+]|\d+[.)])(?:[ \t]|$)/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?\s*$/;
const FENCE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}(?=[^`]*$)|~{3,})/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}\s*$/;
const HEADER = /^\s*(project|project_name|project_color|project_status|parent_project)::(.*?)\r?$/;

/** Stands in for characters that must not be read as syntax (code, links). */
const MASK = "\u0001";
const HIDDEN = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)|!?\[\[[^\]\n]*\]\]|\[[^\][]*\]\([^\s)]*(?:\([^\s)]*\)[^\s)]*)*\)|https?:\/\/\S+/g;

const DATE = String.raw`\d{4}-\d{2}-\d{2}(?!\d)|\d+[-/.]\d[\d\-/.]*`;
/** A word where a date belongs, as in `📅 tomorrow`, but only among the metadata at the end. Words behind it make it part of the text. */
const NO_DATE = String.raw`[^\s#^[\]()\u0001\p{Extended_Pictographic}]+(?=\s*(?:$|[#^[(\p{Extended_Pictographic}]))`;
const ID_LIST = String.raw`[\w-]+(?: *, *[\w-]+)*`;
/** Emoji forms. Group 1 is the value; the variation selector is optional everywhere. */
const EMOJI_FIELDS: [FieldKey, string][] = [
  ["start", `🛫\uFE0F? *(${DATE}|${NO_DATE})`],
  ["end", `🔚\uFE0F? *(${DATE}|${NO_DATE})`],
  ["due", `(?:📅|📆|🗓)\uFE0F? *(${DATE}|${NO_DATE})`],
  ["scheduled", `(?:⏳|⌛)\uFE0F? *(${DATE}|${NO_DATE})`],
  ["created", `➕\uFE0F? *(${DATE})`],
  ["done", `✅\uFE0F? *(${DATE})`],
  ["cancelled", `❌\uFE0F? *(${DATE})`],
  ["id", String.raw`🆔` + "\uFE0F? *([\\w-]+)"],
  ["dependsOn", `⛔\uFE0F? *(${ID_LIST})`],
  ["parent", "🌳\uFE0F? *([\\w-]+)"],
  ["progress", "📊\uFE0F? *(\\d+(?:\\.\\d+)?)%?"],
  ["hours", "⏱\uFE0F? *(\\d+(?:\\.\\d+)?)(?: *h(?![\\p{L}]))?"],
  ["hoursPerDay", "🔋\uFE0F? *(\\d+(?:\\.\\d+)?)(?: *h(?![\\p{L}]))?"],
  ["priority", "(🔺|⏫|🔼|🔽|⏬)\uFE0F?"],
  ["starred", "(⭐)\uFE0F?"],
  // A name runs until something that cannot be part of one.
  ["people", `👤\uFE0F? *([^\\s#^[\\]()${MASK}\\p{Extended_Pictographic}](?:[^#^[\\]()${MASK}\\p{Extended_Pictographic}]*[^\\s#^[\\]()${MASK}\\p{Extended_Pictographic}])?)`],
];
const FIELD = new RegExp(
  [String.raw`\[([A-Za-z]+)::([^\[\]]*)\]`, String.raw`\(([A-Za-z]+)::([^()]*)\)`, ...EMOJI_FIELDS.map(([, source]) => source)].join("|"),
  "gdu",
);

/** Null if the line is not a checkbox. */
export function parseLine(raw: string, statusChars: StatusChars = DEFAULT_SYNTAX.statusChars): ParsedLine | null {
  const match = CHECKBOX.exec(raw);
  if (!match) return null;
  const [, prefix = "", indent = "", statusChar = "", afterStatus = "", body = ""] = match;
  const segments = splitBody(body);

  const fields: Partial<FieldValues> = {};
  const invalid: FieldKey[] = [];
  for (const segment of segments) {
    if (segment.kind !== "field") continue;
    const { key } = segment;
    const value = readValue(key, segment.raw.slice(segment.valueStart, segment.valueEnd));
    if (value === undefined) {
      if (!invalid.includes(key)) invalid.push(key);
    } else if (key === "dependsOn") {
      fields.dependsOn = [...new Set([...(fields.dependsOn ?? []), ...(value as string[])])];
    } else if (fields[key] === undefined) {
      Object.assign(fields, { [key]: value });
    }
  }

  const text = segments.map((s) => (s.kind === "text" ? s.raw : " ")).join("");
  const visible = text.replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, " ");
  return {
    raw, prefix, indent, statusChar, afterStatus, segments, fields, invalid,
    status: readStatus(statusChar, statusChars),
    title: text.replace(/\s+/g, " ").trim(),
    tags: [...visible.replace(HIDDEN, " ").matchAll(/(?:^|\s)(#(?!\d+(?:\s|$))[\p{L}\p{N}\p{Extended_Pictographic}_/-]+)/gu)].map((m) => m[1] ?? ""),
    links: [...visible.matchAll(/\[\[([^\]|#^]+)[^\]]*\]\]/g)].map((m) => (m[1] ?? "").trim()),
  };
}

function readStatus(char: string, chars: StatusChars): Status {
  const known = (Object.keys(chars) as Status[]).find((status) => chars[status] === char);
  return known ?? (char === "X" ? "done" : "todo");
}

function splitBody(body: string): Segment[] {
  const masked = body.replace(HIDDEN, (m) => MASK.repeat(m.length));
  const block = /(^|\s)\^[A-Za-z0-9-]+\s*$/.exec(masked);
  const end = block ? block.index + (block[1]?.length ?? 0) : body.length;
  const segments: Segment[] = [];
  let last = 0;
  const text = (to: number) => {
    if (to > last) segments.push({ kind: "text", raw: body.slice(last, to) });
  };

  for (const match of masked.slice(0, end).matchAll(FIELD)) {
    const group = match.findIndex((value, i) => i > 0 && value !== undefined);
    const dataview = group <= 3;
    const key = dataview ? KEY_BY_DATAVIEW.get((match[group] ?? "").toLowerCase()) : EMOJI_FIELDS[group - 5]?.[0];
    const range = match.indices?.[dataview ? group + 1 : group];
    if (!key || !range) continue;
    text(match.index);
    last = match.index + match[0].length;
    segments.push(field(key, dataview ? "dataview" : "emoji", body.slice(match.index, last), range[0] - match.index, range[1] - match.index));
  }
  text(end);
  if (!segments.some((s) => s.kind === "field" && s.key === "progress")) readBareProgress(segments);
  if (block) segments.push({ kind: "blockId", raw: body.slice(end) });
  return segments;
}

function field(key: FieldKey, style: FieldSegment["style"], raw: string, start: number, end: number): FieldSegment {
  const value = raw.slice(start, end);
  const lead = value.length - value.trimStart().length;
  const valueStart = value.trim() ? start + lead : end;
  const valueEnd = valueStart + value.trim().length;
  return { kind: "field", key, style, raw, valueStart, valueEnd, valid: readValue(key, value) !== undefined };
}

/** `40%` counts as progress only among the trailing metadata, so "Give 40% off" stays text. */
function readBareProgress(segments: Segment[]): void {
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i];
    if (segment?.kind !== "text") continue;
    const match = /(^|\s)(\d{1,3}%)((?:\s+#[^\s#]+)*\s*)$/.exec(segment.raw);
    if (match) {
      const [, gap = "", percent = "", rest = ""] = match;
      const parts: Segment[] = [
        { kind: "text", raw: segment.raw.slice(0, match.index) + gap },
        field("progress", "bare", percent, 0, percent.length - 1),
        { kind: "text", raw: rest },
      ];
      segments.splice(i, 1, ...parts.filter((part) => part.raw));
      return;
    }
    if (!/^(?:\s*#[^\s#]+)*\s*$/.test(segment.raw)) return;
  }
}

/* ---------- notes ---------- */

const blank = (line: string) => line.trim() === "";
/** Width of the leading whitespace, with tabs as 4 columns. */
export function columns(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === " ") width++;
    else if (char === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** The indentation an item needs to be nested in the list item on this line. Null if it isn't one. */
export function nestedFrom(line: string): number | null {
  const marker = LIST_ITEM.exec(line)?.[2];
  return marker === undefined ? null : columns(line) + marker.length + 1;
}

/** Index after the closing `---`, or 0 without frontmatter. */
export function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.trimEnd() !== "---") return 0;
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
  return end < 0 ? 0 : end + 1;
}

/** Marks frontmatter, fenced code and `%%` comments, where nothing counts as a task or heading. */
export function inertLines(lines: string[]): boolean[] {
  const inert = lines.map(() => false);
  const start = frontmatterEnd(lines);
  inert.fill(true, 0, start);
  let fence: string | null = null;
  let comment = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const marker = FENCE.exec(line)?.[1];
    if (fence !== null) {
      inert[i] = true;
      if (marker && marker.startsWith(fence) && line.trim() === marker) fence = null;
    } else if (comment) {
      inert[i] = true;
      if (line.includes("%%")) comment = false;
    } else if (marker) {
      fence = marker;
      // A fence can open on a checkbox line, which is still a task.
      inert[i] = !LIST_ITEM.test(line);
    } else if (/^\s*%%/.test(line) && line.split("%%").length % 2 === 0) {
      comment = inert[i] = true;
    }
  }
  return inert;
}

/** Finds list items the way Obsidian's metadata cache reports them. */
function scanListItems(lines: string[], inert: boolean[]): ListItemRef[] {
  const items: ListItemRef[] = [];
  let open: { line: number; from: number }[] = [];
  let root = 0;
  lines.forEach((line, i) => {
    if (inert[i] || blank(line)) return;
    const width = columns(line);
    const from = nestedFrom(line);
    if (from === null) {
      // Unindented text after a gap, or any heading or rule, ends the list.
      if (HEADING.test(line) || (width === 0 && RULE.test(line)) || line.startsWith(">") || (width === 0 && blank(lines[i - 1] ?? ""))) open = [];
      return;
    }
    if (!open.length && width >= 4) return;
    open = open.filter((item) => width >= item.from);
    const parent = open[open.length - 1];
    if (!parent && !items.some((item) => item.line >= root && item.parent === -root)) root = i;
    items.push({ line: i, parent: parent ? parent.line : -root, task: CHECKBOX.exec(line)?.[3] });
    open.push({ line: i, from });
  });
  return items;
}

/** Last line that belongs to the item at `start`, leaving out trailing blank lines. */
function blockEnd(lines: string[], inert: boolean[], start: number): number {
  const width = columns(lines[start] ?? "");
  const from = nestedFrom(lines[start] ?? "") ?? width + 1;
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (blank(line)) continue;
    const isItem = !inert[i] && LIST_ITEM.test(line);
    const lazy = i === end + 1 && !inert[i] && !isItem && !HEADING.test(line) && !RULE.test(line) && !FENCE.test(line) && !/^\s*(?:>|%%)/.test(line);
    if (columns(line) < (isItem ? from : width + 1) && !lazy) break;
    end = i;
  }
  return end;
}

/** Pass Obsidian's list items when they are fresh; without them the text is scanned. */
export function parseNote(text: string, items?: ListItemRef[], statusChars?: StatusChars): ParsedNote {
  const lines = text.split("\n");
  const inert = inertLines(lines);
  const list = items ?? scanListItems(lines, inert);
  // A list can begin within an item, as in `- [ ] - [ ] text`. Only the first box on a line counts.
  const byLine = new Map<number, ListItemRef>();
  for (const item of list) if (!byLine.has(item.line)) byLine.set(item.line, item);
  const isTask = (item: ListItemRef) => item.task !== undefined && CHECKBOX.test(lines[item.line] ?? "");

  const sections = lines.flatMap((line, i) => {
    const match = inert[i] ? null : HEADING.exec(line);
    return match ? [{ title: match[2] ?? "", line: i, level: match[1]?.length ?? 1 }] : [];
  });

  const tasks: Task[] = [];
  let section = -1;
  for (const item of [...byLine.values()].sort((a, b) => a.line - b.line)) {
    const parsed = isTask(item) ? parseLine(lines[item.line] ?? "", statusChars) : null;
    if (!parsed) continue;
    while ((sections[section + 1]?.line ?? Infinity) < item.line) section++;
    let parent = item.parent >= 0 ? byLine.get(item.parent) : undefined;
    // Obsidian writes a root list on line 0 as parent -0, which looks like a real parent.
    if (Object.is(item.parent, -0) || parent === item) parent = undefined;
    while (parent && !isTask(parent)) parent = parent.parent >= 0 && !Object.is(parent.parent, -0) ? byLine.get(parent.parent) : undefined;
    tasks.push({
      line: item.line, endLine: blockEnd(lines, inert, item.line), nestedUnder: parent?.line ?? null,
      section: sections[section]?.title ?? null, parsed, description: "",
    });
  }
  tasks.forEach((task, i) => {
    const stop = Math.min(task.endLine + 1, tasks[i + 1]?.line ?? Infinity);
    task.description = dedent(lines.slice(task.line + 1, stop));
  });
  return { tasks, sections, indentUnit: findIndentUnit(lines, list) };
}

function dedent(lines: string[]): string {
  return lines.map((line) => line.trim()).join("\n").trim();
}

function findIndentUnit(lines: string[], items: ListItemRef[]): string {
  for (const item of items) {
    if (item.parent < 0 || Object.is(item.parent, -0)) continue;
    const own = /^[ \t]*/.exec(lines[item.line] ?? "")?.[0] ?? "";
    const parent = /^[ \t]*/.exec(lines[item.parent] ?? "")?.[0] ?? "";
    if (own.length > parent.length && own.startsWith(parent)) return own.slice(parent.length);
  }
  return "\t";
}

/* ---------- project header ---------- */

export const isProjectId = (id: string): boolean => /^[a-z0-9]+(?:-+[a-z0-9]+)*$/.test(id);

/** The milestones in a note's frontmatter, with the place of each date. */
export function parseMilestones(text: string): FoundMilestone[] {
  const lines = text.split("\n");
  return findMilestones(lines.slice(0, Math.max(0, frontmatterEnd(lines) - 1)));
}

/** The last line of the frontmatter, or of fields in the old form of a project note. Nothing may go above it. -1 without them. */
export function headerEnd(lines: string[]): number {
  let end = frontmatterEnd(lines) - 1;
  for (let i = end + 1; i < Math.min(10, lines.length); i++) {
    if (CHECKBOX.test(lines[i] ?? "")) break;
    if (HEADER.test(lines[i] ?? "")) end = i;
  }
  return end;
}

/** Reads the project properties. Null if the note is not a project. */
export function parseProjectMeta(text: string): ProjectMeta | null {
  const lines = text.split("\n");
  const values = new Map<string, string>();
  for (const line of lines.slice(1, Math.max(frontmatterEnd(lines) - 1, 1))) {
    const match = /^(project|project_name|project_color|project_status|parent_project):\s(.*?)\r?$/.exec(line);
    // A comment ends the value, but a colour without quotes may start with #.
    const value = match?.[2]?.trim().replace(/^(?:(["'])(.*)\1|([^"'#].*?))(?:\s+#.*)?$/, "$2$3");
    if (match?.[1] && value && !values.has(match[1])) values.set(match[1], value);
  }

  const id = values.get("project");
  if (!id || !isProjectId(id)) return null;
  const meta: ProjectMeta = { id };
  const [name, color, status, parentProject] = ["project_name", "project_color", "project_status", "parent_project"].map((key) => values.get(key));
  if (name) meta.name = name;
  if (color) meta.color = color;
  if (status) meta.status = status;
  if (parentProject) meta.parentProject = parentProject;
  const milestones = parseMilestones(text).map(({ name, date, line, raw }) => ({ name, date, line, raw }));
  if (milestones.length) meta.milestones = milestones;
  return meta;
}

/** A note with its `project::` lines turned into properties. Null if there is nothing to turn. */
export function convertHeader(text: string): string | null {
  const lines = text.split("\n");
  const front = frontmatterEnd(lines);
  const inert = inertLines(lines);
  const old = front ? lines.slice(1, front - 1) : [];
  const keys = new Set(old.map((line) => line.split(":")[0]));
  const fields = new Map<number, [string, string]>();
  for (let i = front; i < Math.min(10, lines.length); i++) {
    const line = lines[i] ?? "";
    if (CHECKBOX.test(line)) break;
    const [, key, value] = (!inert[i] && HEADER.exec(line)) || [];
    if (key && value?.trim() && !keys.has(key)) {
      fields.set(i, [key, value.trim()]);
      keys.add(key);
    }
  }
  const id = [...fields.values()].find(([key]) => key === "project")?.[1];
  if (id === undefined || !isProjectId(id) || parseProjectMeta(text)) return null;

  const eol = lines[0]?.endsWith("\r") ? "\r" : "";
  // A colour such as #4a9 would be a comment without quotes.
  const properties = [...fields.values()].map(([key, value]) => `${key}: ${/^[\w-]+$/.test(value) ? value : JSON.stringify(value)}${eol}`);
  const rest = lines.filter((_, i) => i >= front && !fields.has(i));
  while (rest.length > 1 && blank(rest[0] ?? "")) rest.shift();
  return [`---${eol}`, ...properties, ...old, `---${eol}`, ...(rest.length === 1 && !rest[0] ? [""] : [eol, ...rest])].join("\n");
}

/**
 * The line after which a block can be put without breaking anything: past the properties, code, or the whole
 * list or paragraph around `line`.
 */
export function insertionLine(text: string, line: number): number {
  const lines = text.split("\n");
  const inert = inertLines(lines);
  const roots = scanListItems(lines, inert).filter(({ parent }) => parent < 0 || Object.is(parent, -0)).map((item) => ({ from: item.line, to: blockEnd(lines, inert, item.line) }));
  let at = Math.max(line, headerEnd(lines));
  for (let last = -1; last !== at; ) {
    last = at;
    for (const { from, to } of roots) if (from <= at && at <= to) at = to;
    while (inert[at] && inert[at + 1]) at++;
    if (!blank(lines[at] ?? "") && at + 1 < lines.length && !blank(lines[at + 1] ?? "")) at++;
  }
  return at;
}

/** What a field that can't be read says in the note. Undefined if the field is fine. */
export function unreadable(line: ParsedLine, key: FieldKey): string | undefined {
  if (!line.invalid.includes(key)) return undefined;
  const segment = line.segments.find((s) => s.kind === "field" && s.key === key && !s.valid);
  return segment?.kind === "field" ? segment.raw.slice(segment.valueStart, segment.valueEnd).trim() : "";
}
