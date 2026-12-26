import { describe, expect, it, vi } from "vitest";
import { randomId } from "../src/lib/ids";
import { parseNote } from "../src/lib/parser";
import { isInCodeBlock, suggest, type Suggestion } from "../src/lib/suggest";
import { DEFAULT_SYNTAX, type SyntaxOptions } from "../src/lib/types";

/** A Wednesday. */
const TODAY = "2026-03-04";
const NOTE = [
  "- [x] Cut tubes 🆔 cut",
  "- [ ] Weld frame 🆔 frame ⛔ cut 👤 Ravi",
  "- [/] Paint frame 👤 Ana, Ravi",
];

interface Options {
  autocomplete?: "auto" | "trigger" | "off";
  minChars?: number;
  syntax?: Partial<SyntaxOptions>;
  note?: string[];
}

/** `|` marks the cursor. The line goes below the note, or replaces the note's `|` line. */
function at(marked: string, { autocomplete = "auto", minChars = 3, syntax, note = NOTE }: Options = {}) {
  const cursor = marked.indexOf("|");
  const line = marked.replace("|", "");
  const lines = note.includes("|") ? note.map((other) => (other === "|" ? line : other)) : [...note, line];
  const lineNumber = note.includes("|") ? note.indexOf("|") : note.length;
  const tasks = vi.fn(() => parseNote(lines.join("\n")).tasks);
  const settings = { autocomplete, autocompleteMinChars: minChars, syntax: { ...DEFAULT_SYNTAX, ...syntax } };
  const list = suggest({ line, lineNumber, cursor, tasks, today: TODAY, settings });
  const apply = ({ from, to, text }: Suggestion) => `${line.slice(0, from)}${text}|${line.slice(to)}`;
  const pick = (label: string) => {
    const found = list.find((suggestion) => suggestion.label === label);
    if (!found) throw new Error(`"${label}" is not offered, only: ${list.map((s) => s.label).join(", ")}`);
    return apply(found);
  };
  return { list, labels: list.map((s) => s.label), pick, tasks };
}
const labels = (marked: string, options?: Options) => at(marked, options).labels;

describe("fields after a space", () => {
  it("offers fields once the text is long enough", () => {
    expect(labels("- [ ] Weld |")).toEqual([
      "Due", "Start", "End", "Scheduled", "Depends on", "Parent", "ID", "Priority", "Progress", "People", "Hours", "Starred",
    ]);
    expect(labels("- [ ] We |")).toEqual([]);
    expect(labels("- [ ] We |", { minChars: 2 })).not.toEqual([]);
    expect(labels("- [ ] |")).toEqual([]);
    expect(labels("- [ ] 📅 2026-03-06 |")).toEqual([]);
  });

  it("narrows by name and closes when nothing matches", () => {
    expect(labels("- [ ] Weld d|")).toEqual(["Due", "Depends on"]);
    expect(labels("- [ ] Weld sc|")).toEqual(["Scheduled"]);
    expect(labels("- [ ] Weld the|")).toEqual([]);
    expect(labels("- [ ] Wel|")).toEqual([]);
  });

  it("stays closed right after a whole word, so Enter still ends the line", () => {
    for (const text of ["Make a start", "Reach the end", "Call a parent", "Track progress", "Invite people", "Log hours"]) {
      expect(labels(`- [ ] ${text}|`), text).toEqual([]);
    }
    expect(labels("- [ ] Weld priority |")).toContain("High");
  });

  it("leaves out fields the line has, and End without Start", () => {
    const offered = labels("- [ ] Weld 🛫 2026-03-05 ⏫ |");
    expect(offered).toContain("End");
    expect(offered).not.toContain("Start");
    expect(offered).not.toContain("Priority");
    expect(labels("- [ ] Weld 📅 2026-02-31 |")).not.toContain("Due");
  });

  it("goes on to the values of the picked field", () => {
    expect(at("- [ ] Weld d|").pick("Due")).toBe("- [ ] Weld 📅 |");
    expect(labels("- [ ] Weld 📅 |")).toContain("Tomorrow");
    expect(at("- [ ] Weld |").pick("Priority")).toBe("- [ ] Weld prio |");
    expect(at("- [ ] Weld [id:: a] |").pick("Due")).toBe("- [ ] Weld [id:: a] 📅 |");
    expect(at("- [ ] Weld | frame").pick("Depends on")).toBe("- [ ] Weld after | frame");
    expect(at("- [ ] Weld |").list.find((s) => s.label === "Due")?.continues).toBe(true);
    expect(at("- [ ] Weld |").pick("Starred")).toBe("- [ ] Weld ⭐ |");
  });

  it("does not read the rest of the note", () => {
    expect(at("- [ ] Weld |").tasks).not.toHaveBeenCalled();
    expect(at("- [ ] Weld due |").tasks).not.toHaveBeenCalled();
  });
});

describe("where it stays closed", () => {
  it.each([
    "Weld |",
    "- Weld |",
    "- [ ] Weld fr|ame",
    "- [ ] Weld 📅 2026-|03-06",
    "- [ ] Weld 📅| 2026-03-06",
    "- [ ] Weld 📅 2026-03-06|",
    "- [ ] Weld [due:: |]",
    "- [ ] Weld [due:: |",
    "- [ ] See [[Weld |",
    "- [ ] Run `weld |",
    "- [ ] Weld ^abc |",
    "- [ ] Weld ⛔ frame|",
    "- [ ] Weld 👤 Ravi|",
    "- [ ] Weld 📊 40|",
    "- [ ] Weld ⏱️ 12h|",
  ])("%s", (line) => expect(labels(line)).toEqual([]));

  it("when it is turned off", () => expect(labels("- [ ] Weld |", { autocomplete: "off" })).toEqual([]));
});

describe("dates", () => {
  it("shows the resolved date and writes it", () => {
    const { list, pick } = at("- [ ] Weld due |");
    expect(list.map(({ label, detail }) => [label, detail])).toEqual([
      ["Today", "2026-03-04"],
      ["Tomorrow", "2026-03-05"],
      ["Next Monday", "2026-03-09"],
      ["End of week", "2026-03-08"],
      ["In 1 week", "2026-03-11"],
    ]);
    expect(pick("Tomorrow")).toBe("- [ ] Weld 📅 2026-03-05 |");
  });

  it("reads phrases after a keyword or an emoji", () => {
    expect(at("- [ ] Weld due fri|").pick("Fri")).toBe("- [ ] Weld 📅 2026-03-06 |");
    expect(at("- [ ] Weld ⏳ in 3d|").pick("In 3d")).toBe("- [ ] Weld ⏳ 2026-03-07 |");
    expect(at("- [ ] Weld 📅fri|").pick("Fri")).toBe("- [ ] Weld 📅 2026-03-06 |");
    expect(at("- [ ] Weld 🛫 2026-03-05 due end of week|").pick("End of week")).toBe(
      "- [ ] Weld 🛫 2026-03-05 📅 2026-03-08 |",
    );
    expect(at("- [ ] Start weld due fri|").pick("Fri")).toBe("- [ ] Start weld 📅 2026-03-06 |");
  });

  it("closes when the phrase matches nothing", () => {
    expect(labels("- [ ] Weld due d|")).toEqual([]);
    expect(labels("- [ ] Rent due to rain|")).toEqual([]);
    expect(labels("- [ ] Weld 📅 d|")).toEqual([]);
    expect(labels("- [ ] Weld overdue|")).toEqual([]);
  });

  it("offers an end with and without a start, and never repeats a field", () => {
    expect(labels("- [ ] Weld end |")).toContain("Today");
    expect(labels("- [ ] Weld 🛫 2026-03-05 end |")).toContain("Today");
    expect(labels("- [ ] Weld 📅 2026-03-06 due |")).not.toContain("Today");
    expect(labels("- [ ] Weld 📅 2026-03-06 📅 |")).toEqual([]);
  });

  it("keeps the line's style and adds a space only where needed", () => {
    expect(at("- [ ] Weld [id:: a] due fri|").pick("Fri")).toBe("- [ ] Weld [id:: a] 📅 2026-03-06 |");
    expect(at("- [ ] Weld [id:: a] 📅 fri|", { syntax: { defaultStyle: "dataview" } }).pick("Fri")).toBe("- [ ] Weld [id:: a] [due:: 2026-03-06] |");
    expect(at("- [ ] Weld due |", { syntax: { defaultStyle: "dataview" } }).pick("Today")).toBe(
      "- [ ] Weld [due:: 2026-03-04] |",
    );
    expect(at("- [ ] Weld due fri| #now").pick("Fri")).toBe("- [ ] Weld 📅 2026-03-06| #now");
    expect(at("- [ ] Weld due |#now").pick("Today")).toBe("- [ ] Weld 📅 2026-03-04 |#now");
  });
});

describe("dependencies and parents", () => {
  it("matches tasks by text and shows their status", () => {
    const { list, pick } = at("- [ ] Ride after |");
    expect(list.map(({ label, detail }) => [label, detail])).toEqual([
      ["Weld frame", "To do"],
      ["Paint frame", "In progress"],
      ["Cut tubes", "Done"],
    ]);
    expect(pick("Weld frame")).toBe("- [ ] Ride ⛔ frame |");
    expect(labels("- [ ] Ride after wel|")).toEqual(["Weld frame"]);
    expect(labels("- [ ] Ride after fra|")).toEqual(["Weld frame", "Paint frame"]);
    expect(labels("- [ ] Ride after ram|")).toEqual([]);
    expect(labels("- [ ] Clean up after lunch|")).toEqual([]);
  });

  it("gives a task without an ID a new one", () => {
    const [paint] = at("- [ ] Ride after paint|").list;
    expect(paint).toMatchObject({ text: "⛔ paint-frame ", assignId: { line: 2, id: "paint-frame" } });
    expect(at("- [ ] Ride parent weld|").list[0]).toMatchObject({ text: "🌳 frame ", assignId: undefined });
    expect(at("- [ ] Ride after paint|", { note: [...NOTE, "- [ ] Other 🆔 paint-frame"] }).list[0]?.assignId?.id).toBe(
      "paint-frame-2",
    );
  });

  it("offers more tasks after a comma", () => {
    expect(labels("- [ ] Ride ⛔ frame,|")).toEqual(["Paint frame", "Cut tubes"]);
    expect(at("- [ ] Ride ⛔ frame, cu|").pick("Cut tubes")).toBe("- [ ] Ride ⛔ frame,cut |");
    expect(at("- [ ] Ride ⛔ frame,|").pick("Paint frame")).toBe("- [ ] Ride ⛔ frame,paint-frame |");
  });

  it("writes dependencies in the chosen format", () => {
    expect(at("- [ ] Ride after wel|", { syntax: { dependencyFormat: "dataview" } }).pick("Weld frame")).toBe(
      "- [ ] Ride [dependsOn:: frame] |",
    );
    expect(at("- [ ] Ride ⛔ frame ⛔ cu|", { syntax: { dependencyFormat: "repeat" } }).pick("Cut tubes")).toBe("- [ ] Ride ⛔ frame ⛔ cut |");
  });

  it("adds another dependency to the ones that are there", () => {
    expect(labels("- [ ] Ride ⛔ frame |")).toContain("Depends on another task");
    expect(at("- [ ] Ride ⛔ frame |").pick("Depends on another task")).toBe("- [ ] Ride ⛔ frame ⛔ |");
    expect(at("- [ ] Ride ⛔ frame ⛔ |").pick("Cut tubes")).toBe("- [ ] Ride ⛔ frame,cut |");
    expect(at("- [ ] Ride ⛔ frame 📅 2026-03-06 after cu|").pick("Cut tubes")).toBe("- [ ] Ride ⛔ frame,cut 📅 2026-03-06 |");
    expect(at("- [ ] Ride [dependsOn:: frame] after cu|").pick("Cut tubes")).toBe("- [ ] Ride [dependsOn:: frame, cut] |");
    expect(labels("- [ ] Ride ⛔ frame ⛔ |")).not.toContain("Weld frame");
  });

  it("never offers itself or a task that already waits on it", () => {
    const note = ["|", "- [ ] Second 🆔 b ⛔ a", "  - [ ] Step of second", "- [ ] Third ⛔ b", "- [ ] Free"];
    expect(labels("- [ ] First 🆔 a after |", { note })).toEqual(["Free"]);
    expect(labels("- [ ] First 🆔 a ⛔ |", { note })).toEqual(["Free"]);
  });

  it("never offers its own subtasks as a parent", () => {
    const note = ["|", "  - [ ] Nested 🆔 n", "- [ ] Linked 🌳 a", "- [ ] Below nested 🌳 n", "- [ ] Free"];
    expect(labels("- [ ] First 🆔 a parent |", { note })).toEqual(["Free"]);
    expect(labels("- [ ] First 🆔 a 🌳 n|", { note })).toEqual([]);
  });
});

describe("other values", () => {
  it("priority", () => {
    expect(labels("- [ ] Weld prio |")).toEqual(["Highest", "High", "Medium", "Low", "Lowest"]);
    expect(at("- [ ] Weld prio high|").labels).toEqual(["High", "Highest"]);
    expect(at("- [ ] Weld prio high|").pick("High")).toBe("- [ ] Weld ⏫ |");
  });

  it("progress", () => {
    expect(labels("- [ ] Weld prog |")).toEqual(["0%", "25%", "50%", "75%", "100%"]);
    expect(at("- [ ] Weld prog 40|").pick("40%")).toBe("- [ ] Weld 📊 40 |");
    expect(at("- [ ] Weld 📊 |").pick("25%")).toBe("- [ ] Weld 📊 25 |");
  });

  it("people", () => {
    expect(labels("- [ ] Ride who |")).toEqual(["Ana", "Ravi"]);
    expect(at("- [ ] Ride who ra|").pick("Ravi")).toBe("- [ ] Ride 👤 Ravi |");
    expect(at("- [ ] Ride 👤 Ravi, |").pick("Ana")).toBe("- [ ] Ride 👤 Ravi, Ana |");
    expect(at("- [ ] Ride 👤 Ravi due fri|").pick("Fri")).toBe("- [ ] Ride 👤 Ravi 📅 2026-03-06 |");
    expect(at("- [ ] Ride 👤 Ravi d|").pick("Due")).toBe("- [ ] Ride 👤 Ravi 📅 |");
    expect(at("- [ ] Ride who ra| home").pick("Ravi")).toBe("- [ ] Ride [people:: Ravi]| home");
  });

  it("hours", () => {
    expect(labels("- [ ] Weld hours |")).toEqual([]);
    expect(at("- [ ] Weld hours 12|").pick("12h")).toBe("- [ ] Weld ⏱️ 12h |");
    expect(at("- [ ] Weld ⏱️ 12|").pick("12h")).toBe("- [ ] Weld ⏱️ 12h |");
  });

  it("starred", () => expect(at("- [ ] Weld star |").pick("Starred")).toBe("- [ ] Weld ⭐ |"));
});

describe("trigger mode", () => {
  const options: Options = { autocomplete: "trigger" };

  it("opens only after @", () => {
    for (const line of ["- [ ] Weld |", "- [ ] Weld due|", "- [ ] Weld 📅 |", "- [ ] Mail a@b|"]) {
      expect(labels(line, options)).toEqual([]);
    }
    expect(labels("- [ ] Weld @|", options)).toContain("Due");
    expect(labels("- [ ] Weld @zzz|", options)).toEqual([]);
  });

  it("replaces the @ and what follows", () => {
    expect(at("- [ ] Weld @du|", options).pick("Due")).toBe("- [ ] Weld @due |");
    expect(at("- [ ] Weld @due |", options).pick("Today")).toBe("- [ ] Weld 📅 2026-03-04 |");
    expect(at("- [ ] Weld @after paint fr|", options).pick("Paint frame")).toBe("- [ ] Weld ⛔ paint-frame |");
    expect(labels("- [ ] Weld @end|", options)).toContain("Today");
  });
});

it("spots fenced code blocks", () => {
  const lines = ["- [ ] a", "```md", "- [ ] b", "~~~", "```", "- [ ] c", "- ~~~~", "- [ ] d", "~~~", "- [ ] e"];
  const inside = lines.map((_, i) => isInCodeBlock((line) => lines[line] ?? "", i));
  expect(inside).toEqual([false, false, true, true, true, false, false, true, true, true]);
});

it("reads what is typed in English and by the translated labels", async () => {
  vi.resetModules();
  const { setLanguage } = await import("../src/lib/i18n");
  setLanguage("de", { Due: "Fällig", Tomorrow: "Morgen", Highest: "Höchste" });
  const translated = await import("../src/lib/suggest");
  const offered = (line: string) => {
    const settings = { autocomplete: "auto" as const, autocompleteMinChars: 3, syntax: DEFAULT_SYNTAX };
    return translated.suggest({ line, lineNumber: 0, cursor: line.length, tasks: () => [], today: TODAY, settings }).map((s) => s.label);
  };
  expect(offered("- [ ] Paint d")).toContain("Fällig");
  expect(offered("- [ ] Paint fä")).toEqual(["Fällig"]);
  expect(offered("- [ ] Paint due tom")).toEqual(["Morgen"]);
  expect(offered("- [ ] Paint due mor")).toEqual(["Morgen"]);
  expect(offered("- [ ] Paint prio high")).toEqual(["High", "Höchste"]);
});

describe("IDs", () => {
  it("are offered, one made from the text first", () => {
    expect(labels("- [ ] Weld the frame i|")).toEqual(["ID"]);
    const { pick, labels: offered } = at("- [ ] Weld the frame 🆔 |");
    expect(offered).toHaveLength(1);
    expect(pick(offered[0] ?? "")).toBe("- [ ] Weld the frame 🆔 weld-frame |");
    expect(at("- [ ] Weld the frame 🆔 w|").pick("weld-frame")).toBe("- [ ] Weld the frame 🆔 weld-frame |");
  });
  it("can be random", () => {
    const line = "- [ ] Weld the frame 🆔 ";
    const ask = (marked: string, randomId: string) => {
      const typed = line + marked;
      return suggest({
        line: typed, lineNumber: 1, cursor: typed.length, tasks: () => parseNote(`- [ ] a 🆔 taken1\n${typed}`).tasks, today: TODAY, randomId,
        settings: { autocomplete: "auto", autocompleteMinChars: 3, syntax: DEFAULT_SYNTAX },
      }).map(({ label }) => label);
    };
    expect(ask("", "k3x9af")).toEqual(["k3x9af", "weld-frame"]);
    expect(ask("", "taken1")).toEqual(["weld-frame"]);
    expect(ask("w", "wx9af2")).toEqual(["weld-frame"]);
    expect(randomId()).toMatch(/^[a-z][a-z0-9]{5}$/);
  });
  it("differ from those of other tasks, and stay out of the way of other words", () => {
    expect(labels("- [ ] Cut 🆔 |")).toEqual(["cut-2"]);
    for (const text of ["Weld 🆔 mine|", "Renew id card|", "Weld 🆔 weld i|"]) expect(labels(`- [ ] ${text}`)).toEqual([]);
  });
});
