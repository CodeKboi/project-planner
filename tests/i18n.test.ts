import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { findMessages, readSource } from "../scripts/messages.mjs";
import { plural, setLanguage, t } from "../src/lib/i18n";

interface Found {
  found: { text: string; one?: string; line: number }[];
  problems: { line: number; code: string }[];
}
const find = findMessages as (source: string) => Found;
const files = (readSource as () => { name: string; source: string }[])().map(({ name, source }) => ({ name, ...find(source) }));

afterEach(() => setLanguage("en", {}));

describe("texts", () => {
  it("are English without a translation", () => {
    expect(t("Move {title}", { title: "a {b}" })).toBe("Move a {b}");
    expect([0, 1, 2].map((n) => plural(n, "{n} task", "{n} tasks"))).toEqual(["0 tasks", "1 task", "2 tasks"]);
  });
  it("are translated, with the plural forms of the language", () => {
    setLanguage("pl", { Done: "Gotowe", "{n} tasks": { one: "{n} zadanie", few: "{n} zadania", many: "{n} zadań" } });
    expect([t("Done"), t("Undo")]).toEqual(["Gotowe", "Undo"]);
    expect([1, 2, 5].map((n) => plural(n, "{n} task", "{n} tasks"))).toEqual(["1 zadanie", "2 zadania", "5 zadań"]);
  });
});

describe("the source", () => {
  it("gives every text as a plain string, so that it can be collected", () => {
    expect(files.flatMap(({ name, problems }) => problems.map(({ line, code }) => `${name}:${line} ${code}`))).toEqual([]);
  });
  it("uses a text either with a count or without, never both", () => {
    const all = files.flatMap(({ found }) => found);
    const counted = new Set(all.filter(({ one }) => one !== undefined).map(({ text }) => text));
    expect(all.filter(({ text, one }) => one === undefined && counted.has(text))).toEqual([]);
  });
});

describe("collecting", () => {
  it("finds both kinds of calls, over several lines and with quotes, and reports others", () => {
    const { found, problems } = find('t("A \\"b\\"");\nplural(list.length,\n  "one", "{n} more", { x });\n// t(nothing)\nt(name); set("no"); object.t("no");');
    expect(found.map(({ text, one }) => [text, one])).toEqual([['A "b"', undefined], ["{n} more", "one"]]);
    expect(problems.map(({ line }) => line)).toEqual([5]);
  });
});
