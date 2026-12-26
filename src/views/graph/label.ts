import type { GraphNode, Size } from "../../lib/graphTypes";
import { t } from "../../lib/i18n";
import { withoutCompanion } from "../../lib/companion";
import { type Token, tokenise } from "../board/inline";

/** Width of a text in the font of the nodes. */
export type Measure = (text: string) => number;

export const LINE_HEIGHT = 1.3;
const MAX_LINES = 3;
/** Titles wrap at this width. */
const MAX_TEXT = 170;
export const PAD = { x: 10, y: 9 };
export const MARKER = 14;
export const GAP = 7;
export const TOGGLE = { width: 46, height: 20 };
export const BADGE = 14;

const flatten = (tokens: Token[]): string =>
  tokens
    .map((token) => {
      if ("children" in token) return flatten(token.children);
      return token.kind === "note" || token.kind === "url" ? token.label : token.text;
    })
    .join("");
/** A title without its Markdown, and without a link to a note of the same name. */
export const plainTitle = (title: string): string => flatten(tokenise(withoutCompanion(title))).replace(/\s+/g, " ").trim() || t("Untitled task");

/** Breaks a text into lines, the last of which ends in an ellipsis if not everything fits. */
export function wrap(text: string, width: number, lines: number, measure: Measure): string[] {
  const result: string[] = [];
  let line = "";
  const push = () => {
    if (line) result.push(line);
    line = "";
  };
  for (const word of text.split(" ").filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (measure(joined) <= width) {
      line = joined;
      continue;
    }
    push();
    // A word longer than a line is cut wherever it has to be.
    for (const char of word) {
      if (line && measure(line + char) > width) push();
      line += char;
    }
  }
  push();
  if (result.length <= lines) return result;
  const shown = result.slice(0, lines);
  let last = [...(shown[lines - 1] ?? "")];
  while (last.length && measure(`${last.join("").trimEnd()}…`) > width) last = last.slice(0, -1);
  shown[lines - 1] = `${last.join("").trimEnd()}…`;
  return shown;
}

/** The text of a node and the size it needs. */
export interface NodeLabel extends Size {
  text: string;
  textWidth: number;
}

/** For an expanded node this is the header of its box, with the title on one line. */
export function layoutLabel(node: GraphNode, fontSize: number, measure: Measure): NodeLabel {
  const title = plainTitle(node.task.task.parsed.title);
  const lines = node.expanded ? wrap(title, MAX_TEXT * 1.5, 1, measure) : wrap(title, MAX_TEXT, MAX_LINES, measure);
  const textWidth = Math.ceil(Math.max(...lines.map(measure)));
  const extras = (node.overdue ? GAP + BADGE : 0) + (node.expandable ? GAP + TOGGLE.width : 0);
  return {
    text: lines.join("\n"),
    textWidth,
    width: Math.max(90, PAD.x + MARKER + GAP + textWidth + extras + PAD.x),
    height: Math.ceil(Math.max(MARKER, lines.length * fontSize * LINE_HEIGHT, node.expandable ? TOGGLE.height : 0)) + 2 * PAD.y,
  };
}
