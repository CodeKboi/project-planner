import type { IsoDate } from "./types";

/** The most a file name can take on most systems, with room for `.md` and a number. */
const MAX_BYTES = 240;
export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** Cuts a name without cutting a character in half. */
function shorten(name: string): string {
  let result = "";
  for (const char of [...name].slice(0, 120)) {
    if (byteLength(result + char) > MAX_BYTES) break;
    result += char;
  }
  return result.trim();
}

/** A task's text as a note name: without links, tags and characters that names can't have. */
export const companionName = (title: string): string =>
  shorten(title
    .replace(/\s*\[\[[^\]]*\]\]/g, (link, at: number) => (at ? "" : link.replace(/^\s*\[\[(?:[^\]|]*\|)?|\]\]$/g, "")))
    .replace(/(^|\s)#\S+/g, "")
    .replace(/`/g, "")
    .replace(/[\\/:*?"<>|#^[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|\s+$/g, ""));

/** Leaves out a link at the end to a note named after the task, as the title would read twice. */
export function withoutCompanion(title: string): string {
  const [, text = "", target = ""] = /^(.*\S)\s*\[\[(?:[^\]|]*\/)?([^\]|/]+)\]\]$/.exec(title.trim()) ?? [];
  return text && companionName(text) === target.trim() ? text : title;
}

/** Fills in a template. Placeholders it doesn't know stay, as other plugins may use the same notation. */
export function fillTemplate(template: string, values: { title: string; project: string; date: IsoDate }): string {
  return template.replace(/\{\{\s*(title|project|date)\s*\}\}/gi, (_, key: string) => values[key.toLowerCase() as keyof typeof values]);
}
/** Used without a template. */
export const DEFAULT_COMPANION = "Project: [[{{project}}]]\n\n";
