import { dataviewKey, FIELD_EMOJI, PRIORITY_EMOJI, readValue } from "./fields";
import { parseLine } from "./parser";
import type { FieldEdits, FieldKey, FieldSegment, FieldStyle, FieldValues, IsoDate, ParsedLine, Priority, Segment, Status, SyntaxOptions } from "./types";

type Value = FieldValues[FieldKey];

/** The exact line. Unedited segments give back their original text. */
export function serializeLine(line: ParsedLine): string {
  const text = line.segments.map((s) => s.raw).join("");
  // An empty task may have no space after its box, which it needs before anything else.
  const gap = line.afterStatus === "]" && /^\S/.test(text) ? " " : "";
  return line.prefix + line.statusChar + line.afterStatus + gap + text;
}

function valueText(key: FieldKey, value: Value, style: FieldSegment["style"]): string {
  if (Array.isArray(value)) {
    // Characters that would end the field early cannot be part of a name.
    const parts = key === "people" ? value.map((name) => cleanName(name, style)).filter(Boolean) : value;
    return parts.join(key === "dependsOn" && style === "emoji" ? "," : ", ");
  }
  if (key === "priority" && style === "emoji") return PRIORITY_EMOJI[value as Priority];
  if (key === "starred" && style === "emoji") return "⭐";
  if (key === "progress") return String(Math.round(Math.min(100, Math.max(0, Number(value)))));
  return String(value);
}
function cleanName(name: string, style: FieldSegment["style"]): string {
  const cleaned = style === "emoji" ? name.replace(/[#^[\]()\p{Extended_Pictographic}]/gu, "") : name.replace(/\[/g, "(").replace(/\]/g, ")");
  return cleaned.replace(/[,\r\n]/g, " ").trim();
}

export function formatField(key: FieldKey, value: Value, style: FieldStyle): string {
  const text = valueText(key, value, style);
  if (style === "dataview") return `[${dataviewKey(key)}:: ${text}]`;
  if (key === "priority" || key === "starred") return text;
  return `${FIELD_EMOJI[key]} ${text}${key === "hours" || key === "hoursPerDay" ? "h" : ""}`;
}

/** The style for a new field: emoji if that is the default, as it is easier to read and edit, else what the line already uses. */
export function lineStyle(line: ParsedLine, opts: SyntaxOptions): FieldStyle {
  if (opts.defaultStyle === "emoji") return "emoji";
  const first = line.segments.find((s): s is FieldSegment => s.kind === "field" && s.style !== "bare");
  return first?.style === "dataview" || first?.style === "emoji" ? first.style : opts.defaultStyle;
}

/** Sets or removes fields, touching nothing else on the line. */
export function setFields(raw: string, edits: FieldEdits, opts: SyntaxOptions): string {
  const line = parseLine(raw);
  if (!line) return raw;
  const style = lineStyle(line, opts);
  const segments = [...line.segments];
  for (const key of Object.keys(edits) as FieldKey[]) {
    const value = edits[key];
    if (value === undefined) continue;
    if (value === null || value === false || (Array.isArray(value) && !valueText(key, value, line.segments.find(isField(key))?.style ?? style))) removeWhere(segments, (s) => s.key === key);
    else if (key === "dependsOn") setDependencies(segments, value as string[], style, opts);
    else if (!same(line.fields[key], value)) setField(segments, key, value, style);
  }
  return finish(line, segments, line.title);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isField = (key: FieldKey) => (s: Segment): s is FieldSegment => s.kind === "field" && s.key === key;

function withValue(segment: FieldSegment, text: string): FieldSegment {
  const raw = segment.raw.slice(0, segment.valueStart) + text + segment.raw.slice(segment.valueEnd);
  return { ...segment, raw, valueEnd: segment.valueStart + text.length, valid: true };
}

function setField(segments: Segment[], key: FieldKey, value: Value, style: FieldStyle): void {
  // Edit the one that is in effect: the first readable, else the first.
  const all = segments.filter(isField(key));
  const target = all.find((s) => s.valid) ?? all[0];
  if (!target) return insert(segments, formatField(key, value, style), key, style);
  segments[segments.indexOf(target)] = withValue(target, valueText(key, value, target.style));
}

/** Keeps the form the line has: one list, or one `⛔` per ID. */
function setDependencies(segments: Segment[], ids: string[], style: FieldStyle, opts: SyntaxOptions): void {
  const wanted = [...new Set(ids)];
  const existing = segments.filter(isField("dependsOn"));
  if (!existing.length) {
    const format = style === "dataview" ? "dataview" : opts.dependencyFormat;
    if (format === "repeat") for (const id of wanted) insert(segments, formatField("dependsOn", [id], "emoji"), "dependsOn", "emoji");
    else insert(segments, formatField("dependsOn", wanted, format === "dataview" ? "dataview" : "emoji"), "dependsOn", style);
    return;
  }
  const idsOf = (s: FieldSegment) => s.raw.slice(s.valueStart, s.valueEnd).split(",").map((id) => id.trim()).filter(Boolean);
  const present = new Set(existing.flatMap(idsOf));
  const added = wanted.filter((id) => !present.has(id));
  const repeated = existing.length > 1 || (existing[0]?.style === "emoji" && opts.dependencyFormat === "repeat");
  const kept: FieldSegment[] = [];
  for (const segment of existing) {
    const before = idsOf(segment);
    const after = before.filter((id) => wanted.includes(id));
    // With a single list, new IDs join it, even if none of the old ones stay.
    if (!repeated) after.push(...added);
    if (!after.length) {
      if (repeated && added.length) after.push(added.shift() ?? "");
      else {
        removeWhere(segments, (s) => s === segment);
        continue;
      }
    }
    const next = same(before, after) ? segment : withValue(segment, valueText("dependsOn", after, segment.style));
    segments[segments.indexOf(segment)] = next;
    kept.push(next);
  }
  if (!repeated) return;
  let at = segments.indexOf(kept[kept.length - 1] as Segment);
  for (const id of added) {
    const raw = formatField("dependsOn", [id], existing[0]?.style === "dataview" ? "dataview" : "emoji");
    segments.splice(at + 1, 0, { kind: "text", raw: " " }, newField(raw, "dependsOn"));
    at += 2;
  }
}

/** Only `raw` matters from here on: the line is parsed again before it is used. */
function newField(raw: string, key: FieldKey, style: FieldStyle = "emoji"): FieldSegment {
  return { kind: "field", key, style, raw, valueStart: 0, valueEnd: raw.length, valid: true };
}

/** After the last field; without one, at the end of the text. */
function insert(segments: Segment[], raw: string, key: FieldKey, style: FieldStyle): void {
  const lastField = segments.map((s) => s.kind).lastIndexOf("field");
  if (lastField >= 0) {
    const next = segments[lastField + 1];
    segments.splice(lastField + 1, 0, space(), newField(raw, key, style), ...(/^\S/.test(next?.raw ?? "") ? [space()] : []));
    return;
  }
  append(segments, newField(raw, key, style));
}

/** At the end of the line, before a block ID and trailing whitespace. */
function append(segments: Segment[], added: FieldSegment): void {
  const block = segments.findIndex((s) => s.kind === "blockId");
  const at = block < 0 ? segments.length : block;
  const before = segments[at - 1];
  if (before?.kind !== "text") {
    segments.splice(at, 0, ...(before ? [space()] : []), added, ...(block < 0 ? [] : [space()]));
    return;
  }
  const text = before.raw.trimEnd();
  const trailing = before.raw.slice(text.length);
  const lead: Segment[] = text ? [{ kind: "text", raw: `${text} ` }] : at > 1 ? [space()] : [];
  segments.splice(at - 1, 1, ...lead, added, ...(trailing ? [{ kind: "text", raw: trailing } as Segment] : []));
}
const space = (): Segment => ({ kind: "text", raw: " " });

/** Removes fields, each with the one space that separated it. */
function removeWhere(segments: Segment[], test: (s: FieldSegment) => boolean): void {
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i];
    if (segment?.kind !== "field" || !test(segment)) continue;
    const before = segments[i - 1];
    const after = segments[i + 1];
    if (before?.kind === "text" && /[ \t]$/.test(before.raw)) segments[i - 1] = { kind: "text", raw: before.raw.slice(0, -1) };
    else if (!before && after?.kind === "text") segments[i + 1] = { kind: "text", raw: after.raw.replace(/^[ \t]/, "") };
    segments.splice(i, 1);
  }
}

/**
 * Joins the segments, then checks the text still reads the same. A `👤` field has
 * no closing mark, so it can swallow text that now follows it; if so it moves to the end.
 */
function finish(line: ParsedLine, segments: Segment[], title: string): string {
  const join = () => serializeLine({ ...line, segments });
  const result = join();
  if (parseLine(result)?.title === title) return result;
  const people = segments.find((s): s is FieldSegment => isField("people")(s) && s.style === "emoji");
  if (!people) return result;
  removeWhere(segments, (s) => s === people);
  append(segments, people);
  return join();
}

/** Changes the box, stamps or clears dates, and completes an existing progress field. */
export function setStatus(raw: string, status: Status, opts: SyntaxOptions, today: IsoDate): string {
  const line = parseLine(raw, opts.statusChars);
  if (!line || line.status === status) return raw;
  return stamp(line.prefix + opts.statusChars[status] + raw.slice(line.prefix.length + line.statusChar.length), opts, today);
}

/** Brings the date fields in line with the box. A date that is already there is kept. */
export function stamp(raw: string, opts: SyntaxOptions, today: IsoDate): string {
  const line = parseLine(raw, opts.statusChars);
  if (!line) return raw;
  const { status, fields } = line;
  const edits: FieldEdits = {};
  if (status === "done" && fields.progress !== undefined) edits.progress = 100;
  if (opts.stampDates) {
    edits.done = status === "done" ? (fields.done ?? today) : null;
    edits.cancelled = status === "cancelled" ? (fields.cancelled ?? today) : null;
  }
  return setFields(raw, edits, opts);
}

/** Replaces the task's text. An empty text is ignored. */
export function setTitle(raw: string, title: string): string {
  const line = parseLine(raw);
  const text = title.replace(/\s+/g, " ").trim();
  if (!line || !text || text === line.title) return raw;
  const segments: Segment[] = [];
  let placed = false;
  for (const segment of line.segments) {
    if (segment.kind !== "text" || !segment.raw.trim()) {
      segments.push(segment);
    } else if (!placed) {
      const [lead = "", trail = ""] = [/^\s*/.exec(segment.raw)?.[0], /\s*$/.exec(segment.raw)?.[0]];
      segments.push({ kind: "text", raw: lead + text + trail });
      placed = true;
    } else {
      // Its words are part of the new text already; keep only the separator.
      const last = segment === line.segments[line.segments.length - 1];
      segments.push({ kind: "text", raw: last ? (/[\r\n]+$/.exec(segment.raw)?.[0] ?? "") : " " });
    }
  }
  if (!placed) segments.unshift({ kind: "text", raw: segments.length ? `${text} ` : text });
  return finish(line, segments, text);
}

/** Swaps, adds or removes a tag in the text. */
export function setTag(raw: string, { from, to }: { from?: string; to?: string }): string {
  const line = parseLine(raw);
  if (!line || from === to) return raw;
  const segments = [...line.segments];
  const added = to && !line.tags.includes(to) ? to : "";
  if (from && line.tags.includes(from)) {
    const pattern = new RegExp(`(^|\\s)${from.replace(/[/\\^$*+?.()|[\]{}-]/g, "\\$&")}(?![\\p{L}\\p{N}\\p{Extended_Pictographic}_/-])`, "u");
    const at = segments.findIndex((s) => s.kind === "text" && pattern.test(s.raw));
    const segment = segments[at];
    if (segment) segments[at] = { kind: "text", raw: segment.raw.replace(pattern, (_, gap: string) => (added ? gap + added : "")) };
  } else if (added) {
    const at = segments.findIndex((s) => s.kind === "text" && s.raw.trim());
    const segment = segments[at];
    if (segment) segments[at] = { kind: "text", raw: segment.raw.replace(/\s*$/, (gap) => ` ${added}${gap}`) };
    else segments.unshift({ kind: "text", raw: segments.length ? `${added} ` : added });
  }
  return serializeLine({ ...line, segments });
}

/** The line with its Dataview fields as emoji. What would read differently that way stays as it is. */
export function fieldsToEmoji(raw: string, opts: SyntaxOptions): string {
  const line = parseLine(raw, opts.statusChars);
  if (!line) return raw;
  let result = raw;
  for (let i = 0; i < line.segments.length; i++) {
    const now = parseLine(result, opts.statusChars);
    const segment = now?.segments[i];
    if (!now || segment?.kind !== "field" || segment.style !== "dataview" || !segment.valid) continue;
    const value = readValue(segment.key, segment.raw.slice(segment.valueStart, segment.valueEnd));
    if (value === undefined || value === false) continue;
    const segments = [...now.segments];
    segments[i] = newField(formatField(segment.key, value, "emoji"), segment.key);
    const next = finish(now, segments, now.title);
    const read = parseLine(next, opts.statusChars);
    if (read && read.title === now.title && fieldsOf(read) === fieldsOf(now)) result = next;
  }
  return result;
}
const fieldsOf = ({ fields, invalid }: ParsedLine) => JSON.stringify([Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)), invalid]);
