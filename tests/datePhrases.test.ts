import { describe, expect, it } from "vitest";
import { defaultDateSuggestions, parseDatePhrase } from "../src/lib/datePhrases";

/** A Wednesday. */
const TODAY = "2026-03-04";

describe("parseDatePhrase", () => {
  it.each([
    ["today", "2026-03-04"],
    ["Tomorrow", "2026-03-05"],
    ["yesterday", "2026-03-03"],
    ["fri", "2026-03-06"],
    ["friday", "2026-03-06"],
    ["wed", "2026-03-11"],
    ["mon", "2026-03-09"],
    ["next monday", "2026-03-09"],
    ["end of week", "2026-03-08"],
    ["in 3d", "2026-03-07"],
    ["3d", "2026-03-07"],
    ["in 3 days", "2026-03-07"],
    ["in 2 weeks", "2026-03-18"],
    ["2w", "2026-03-18"],
    ["1m", "2026-04-04"],
    ["in 1 month", "2026-04-04"],
    ["5 mar", "2026-03-05"],
    ["mar 5", "2026-03-05"],
    ["4 march", "2026-03-04"],
    ["3 mar", "2027-03-03"],
    ["29 feb", "2028-02-29"],
    [" 2026-12-24 ", "2026-12-24"],
  ])("reads %s", (phrase, date) => expect(parseDatePhrase(phrase, TODAY)).toBe(date));

  it.each(["", "fr", "foo", "monkey", "2026-02-31", "31 feb", "0 mar", "5", "5 m", "in", "in march", "next", "marches 5"])(
    "gives null for %j",
    (phrase) => expect(parseDatePhrase(phrase, TODAY)).toBeNull(),
  );

  it("clamps months to the last day and crosses years", () => {
    expect(parseDatePhrase("1m", "2026-01-31")).toBe("2026-02-28");
    expect(parseDatePhrase("1m", "2028-01-31")).toBe("2028-02-29");
    expect(parseDatePhrase("1m", "2026-12-31")).toBe("2027-01-31");
    expect(parseDatePhrase("11m", "2026-01-31")).toBe("2026-12-31");
  });

  it("handles the edges of a week", () => {
    expect(parseDatePhrase("end of week", "2026-03-08")).toBe("2026-03-08");
    expect(parseDatePhrase("sun", "2026-03-08")).toBe("2026-03-15");
    expect(parseDatePhrase("end of week", "2026-03-09")).toBe("2026-03-15");
  });
});

it("offers the default dates", () => {
  expect(defaultDateSuggestions(TODAY)).toEqual([
    { label: "Today", phrase: "today", date: "2026-03-04" },
    { label: "Tomorrow", phrase: "tomorrow", date: "2026-03-05" },
    { label: "Next Monday", phrase: "next monday", date: "2026-03-09" },
    { label: "End of week", phrase: "end of week", date: "2026-03-08" },
    { label: "In 1 week", phrase: "in 1 week", date: "2026-03-11" },
  ]);
});
