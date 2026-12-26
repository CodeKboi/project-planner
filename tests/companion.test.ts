import { describe, expect, it } from "vitest";
import { companionName, fillTemplate } from "../src/lib/companion";

describe("the name of a companion note", () => {
  it.each([
    ["Build the frame", "Build the frame"],
    ["Order wood #errand #home/garden", "Order wood"],
    ["Paint: walls/roof?", "Paint walls roof"],
    ["Ask Sam [[Meeting|notes]]", "Ask Sam"],
    ["[[Folder note|The frame]]", "The frame"],
    ["[[The frame]]", "The frame"],
    ["...hidden", "hidden"],
    ["#only", ""],
  ])("%s", (title, name) => expect(companionName(title)).toBe(name));
});

describe("a template", () => {
  it("fills in what it knows and leaves the rest", () => {
    const values = { title: "Cost $& more", project: "Shed", date: "2026-03-10" };
    expect(fillTemplate("# {{title}}\n{{ Project }} {{date}} {{time}} {{title}}", values)).toBe("# Cost $& more\nShed 2026-03-10 {{time}} Cost $& more");
  });
});
