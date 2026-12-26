import type { ListItemRef, ParsedLine, ParsedNote, ProjectMeta } from "./types";

/** Null if the line is not a checkbox. */
export function parseLine(_raw: string): ParsedLine | null {
  throw new Error("not implemented");
}
/** Pass Obsidian's list items when they are fresh; without them the text is scanned. */
export function parseNote(_text: string, _items?: ListItemRef[]): ParsedNote {
  throw new Error("not implemented");
}
/** Reads the `project::` header. Null if the note is not a project. */
export function parseProjectMeta(_text: string): ProjectMeta | null {
  throw new Error("not implemented");
}
