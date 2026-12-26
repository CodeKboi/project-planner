import { isIsoDate } from "./dates";
import { t } from "./i18n";
import type { Milestone } from "./types";

export interface FoundMilestone extends Milestone {
  /** Where the date starts in its line. */
  column: number;
}

/** A YAML value. Unlike a full parser this knows only what a list of milestones needs. */
interface Value {
  /** Offset of the text, inside any quotes. */
  from: number;
  scalar?: string;
  list?: Value[];
  map?: Map<string, Value>;
}

const LIST_KEY = /^(?:milestones|"milestones"|'milestones')[ \t]*:(?=\s|$)/;
const ITEM_KEY = /(["']?)(name|date)\1[ \t]*:(?=\s|$)[ \t]*/y;
const SPACE = /(?:\s+(?:#[^\n]*)?)*/y;
const SINGLE_QUOTED = /'((?:[^'\r\n]|'')*)'/y;
const DOUBLE_QUOTED = /"((?:[^"\\\r\n]|\\.)*)"/y;
const PLAIN = /[^\s#][^\r\n]*?(?=[ \t]+#|[ \t]*$)/my;
/** Between brackets, a plain value also ends at these. */
const PLAIN_IN_FLOW = /[^\s#,[\]{}][^\r\n,[\]{}]*?(?=[ \t]*[,[\]{}]|[ \t]+#|:\s|[ \t]*$)/my;
const MAX_DEPTH = 10;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Reads `milestones` from the lines of a note's frontmatter, the opening `---` included and the closing one not. */
export function findMilestones(lines: string[]): FoundMilestone[] {
  const listLine = lines.findIndex((line) => LIST_KEY.test(line));
  if (listLine < 0) return [];

  const text = lines.join("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (at: number) => {
    let line = listLine;
    while ((starts[line + 1] ?? Infinity) <= at) line++;
    return line;
  };

  const found: FoundMilestone[] = [];
  const add = (map: Map<string, Value> | undefined) => {
    const date = map?.get("date");
    if (date?.scalar === undefined || !isIsoDate(date.scalar)) return;
    const line = lineAt(date.from);
    found.push({
      name: map?.get("name")?.scalar?.trim() || t("Milestone"),
      date: date.scalar, line, raw: lines[line] ?? "", column: date.from - (starts[line] ?? 0),
    });
  };

  const colon = (starts[listLine] ?? 0) + (LIST_KEY.exec(lines[listLine] ?? "")?.[0].length ?? 0);
  const first = colon + (matchAt(SPACE, text, colon)?.[0].length ?? 0);
  if (text[first] === "[") {
    for (const item of readFlow(text, first)?.value.list ?? []) add(item.map);
    return found;
  }
  if (lineAt(first) === listLine) return [];

  let item: Map<string, Value> | undefined;
  let itemIndent = -1;
  let keyColumn = -1;
  const readKey = (at: number) => {
    const key = matchAt(ITEM_KEY, text, at);
    const name = key?.[2];
    if (!key || !name || !item || item.has(name)) return;
    const value = readScalar(text, at + key[0].length, PLAIN)?.value;
    // `|` and `>` start a text of several lines.
    if (value && !/^[|>][-+\d]*$/.test(value.scalar ?? "")) item.set(name, value);
  };
  for (let i = listLine + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const start = starts[i] ?? 0;
    if (/^\s*(?:#|$)/.test(line)) continue;
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    const dash = /^ *-(?:[ \t]+|(?=\r?$))/.exec(line)?.[0];
    if (itemIndent < 0) itemIndent = indent;
    if (indent < itemIndent || (indent === itemIndent && dash === undefined)) break;
    if (indent > itemIndent) {
      if (keyColumn < 0) keyColumn = indent;
      if (indent === keyColumn) readKey(start + indent);
      continue;
    }
    add(item);
    item = new Map();
    const column = dash?.length ?? 0;
    const char = line.charAt(column);
    keyColumn = /[^\s#]/.test(char) ? column : -1;
    if (char === "{") {
      const flow = readFlow(text, start + column);
      item = flow?.value.map;
      if (flow) i = lineAt(flow.end - 1);
    } else if (keyColumn >= 0) readKey(start + column);
  }
  add(item);
  return found;
}

interface Read {
  value: Value;
  end: number;
}

function readScalar(text: string, at: number, plain: RegExp): Read | null {
  const single = matchAt(SINGLE_QUOTED, text, at);
  const double = single ? null : matchAt(DOUBLE_QUOTED, text, at);
  const quoted = single ?? double;
  if (quoted) {
    const inner = quoted[1] ?? "";
    const scalar = single ? inner.replace(/''/g, "'") : inner.replace(/\\(["\\/])/g, "$1");
    return { value: { from: at + 1, scalar }, end: at + quoted[0].length };
  }
  const match = matchAt(plain, text, at);
  return match && { value: { from: at, scalar: match[0] }, end: at + match[0].length };
}

/** A `[list]`, a `{map: of values}` or a scalar inside one. Null if it isn't closed properly. */
function readFlow(text: string, at: number, depth = 0): Read | null {
  const open = text[at];
  if (open !== "[" && open !== "{") return readScalar(text, at, PLAIN_IN_FLOW);
  if (depth >= MAX_DEPTH) return null;
  const skip = (from: number) => from + (matchAt(SPACE, text, from)?.[0].length ?? 0);
  const close = open === "[" ? "]" : "}";
  const list: Value[] = [];
  const map = new Map<string, Value>();
  let next = skip(at + 1);
  while (text[next] !== close) {
    let key: string | undefined;
    if (open === "{") {
      const read = readScalar(text, next, PLAIN_IN_FLOW);
      if (!read) return null;
      key = read.value.scalar;
      next = skip(read.end);
      if (text[next] !== ":") return null;
      next = skip(next + 1);
    }
    if (key === undefined || !/[,}]/.test(text[next] ?? "")) {
      const read = readFlow(text, next, depth + 1);
      if (!read) return null;
      if (key === undefined) list.push(read.value);
      else if (!map.has(key)) map.set(key, read.value);
      next = skip(read.end);
    }
    if (text[next] === ",") next = skip(next + 1);
    else if (text[next] !== close) return null;
  }
  return { value: open === "[" ? { from: at, list } : { from: at, map }, end: next + 1 };
}
