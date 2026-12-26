// Collects every text for the user from the source. `node scripts/messages.mjs [file]` writes them as a template for a translation.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;
const CALL = new RegExp(String.raw`(?<![\w.$])(t|plural)\(\s*`, "g");

/** The texts in one file, and calls whose text isn't a plain string. */
export function findMessages(source) {
  const found = [];
  const problems = [];
  // Comments may mention the functions.
  const code = source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^\s*)\/\/.*$/gm, (comment) => comment.replace(/[^\n]/g, " "));
  for (const match of code.matchAll(CALL)) {
    const rest = code.slice(match.index + match[0].length);
    const line = code.slice(0, match.index).split("\n").length;
    if (match[1] === "t") {
      const text = new RegExp(`^${STRING}`).exec(rest);
      if (text) found.push({ text: JSON.parse(`"${text[1]}"`), line });
      else problems.push({ line, code: match[0] + rest.slice(0, 40).split("\n")[0] });
    } else {
      const texts = new RegExp(String.raw`^[^"]*?,\s*${STRING},\s*${STRING}`).exec(rest);
      if (texts) found.push({ one: JSON.parse(`"${texts[1]}"`), text: JSON.parse(`"${texts[2]}"`), line });
      else problems.push({ line, code: match[0] + rest.slice(0, 40).split("\n")[0] });
    }
  }
  return { found, problems };
}

export function readSource(root = new URL("../src/", import.meta.url)) {
  return readdirSync(root, { recursive: true })
    .map((name) => String(name))
    .filter((name) => /\.(ts|svelte)$/.test(name) && name !== "lib/i18n.ts")
    .sort()
    .map((name) => ({ name, source: readFileSync(new URL(name, root), "utf8") }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const messages = {};
  for (const { name, source } of readSource()) {
    const { found, problems } = findMessages(source);
    for (const { text, one } of found) messages[text] = one === undefined ? text : { one, other: text };
    for (const { line, code } of problems) console.warn(`src/${name}:${line}: not a plain text: ${code}`);
  }
  const file = process.argv[2] ?? "messages.json";
  writeFileSync(file, `${JSON.stringify(messages, null, 2)}\n`);
  console.log(`${Object.keys(messages).length} texts written to ${file}`);
}
