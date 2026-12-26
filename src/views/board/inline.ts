/** The bit of Markdown that shows up in task titles, cut into pieces to render without HTML strings. */
export type Token =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "tag"; text: string }
  /** A link to a note: a wikilink, or a Markdown link without a scheme. */
  | { kind: "note"; target: string; label: string }
  | { kind: "url"; url: string; label: string }
  | { kind: "strong" | "em" | "del" | "mark"; children: Token[] };

const PATTERN = new RegExp(
  [
    String.raw`\\(?<escaped>[!-/:-@[-\x60{-~])`,
    "(?<ticks>`+)(?!`)(?<code>.+?)\\k<ticks>(?!`)",
    String.raw`!?\[\[(?<wikilink>[^\]\n]+)\]\]`,
    String.raw`!?\[(?<label>[^\][]*)\]\((?<target>[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)`,
    String.raw`(?<url>https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]])`,
    String.raw`(?<tag>#[\p{L}\p{N}\p{Extended_Pictographic}_/-]+)`,
    String.raw`(?<double>\*\*|__|~~|==)(?=\S)(?<styled>.+?)\k<double>`,
    String.raw`(?<single>[*_])(?=[^\s*_])(?<em>.*?[^\s*_])\k<single>`,
  ].join("|"),
  "gu",
);
const STYLES = { "**": "strong", __: "strong", "~~": "del", "==": "mark" } as const;
const WORD = /[\p{L}\p{N}_]/u;

export function tokenise(source: string): Token[] {
  const tokens: Token[] = [];
  const text = (value: string) => {
    const last = tokens[tokens.length - 1];
    if (last?.kind === "text") last.text += value;
    else if (value) tokens.push({ kind: "text", text: value });
  };
  let end = 0;
  for (const match of source.matchAll(PATTERN)) {
    text(source.slice(end, match.index));
    end = match.index + match[0].length;
    const token = read(match, source[match.index - 1] ?? "", source[end] ?? "");
    if (typeof token === "string") text(token);
    else tokens.push(token);
  }
  text(source.slice(end));
  return tokens;
}

/** A string means plain text after all. */
function read(match: RegExpMatchArray, before: string, after: string): Token | string {
  const raw = match[0];
  const { escaped, code, wikilink, label, target, url, tag, double, styled, em } = match.groups ?? {};
  if (escaped !== undefined) return escaped;
  if (code !== undefined) return { kind: "code", text: code.trim() };
  if (wikilink !== undefined) {
    const bar = wikilink.indexOf("|");
    const link = (bar < 0 ? wikilink : wikilink.slice(0, bar)).trim();
    return { kind: "note", target: link, label: bar < 0 ? link : wikilink.slice(bar + 1).trim() || link };
  }
  if (target !== undefined) return markdownLink(raw, label ?? "", target);
  if (url !== undefined) return { kind: "url", url, label: url };
  if (tag !== undefined) return (before && !/\s/.test(before)) || /^#\d+$/.test(tag) ? raw : { kind: "tag", text: tag };
  // Underscores inside a word, as in snake_case, are just that.
  if (raw.startsWith("_") && (WORD.test(before) || WORD.test(after))) return raw;
  if (styled !== undefined) return { kind: STYLES[double as keyof typeof STYLES], children: tokenise(styled) };
  return em !== undefined ? { kind: "em", children: tokenise(em) } : raw;
}

function markdownLink(raw: string, label: string, target: string): Token | string {
  if (!target) return raw;
  if (/^(?:javascript|data|vbscript):/i.test(target)) return raw;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return { kind: "url", url: target, label: label || target };
  let path = target;
  try {
    path = decodeURIComponent(target);
  } catch {
    // Not encoded, so it is the path as written.
  }
  return { kind: "note", target: path, label: label || path };
}
