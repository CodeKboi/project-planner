/** Deterministic mix of real-world task lines, used for the 1,000-line round trip. */
const TEXTS = [
  "Weld the frame",
  "Read [[Shed – Roof|the roof note]] and [docs](https://example.com/a_(b)?x=1#frag)",
  "Use `[due:: not a field]` and `📅 2026-01-01` literally",
  "Fix  double   spaces ",
  "Give #urgent care to #area/garden, please",
  "Ünïcode 日本語 👩‍👩‍👧 family",
  "",
];
const FIELDS = [
  "📅 2026-03-06", "📅2026-03-06", "📅 2026-02-31", "🛫 2026-03-02", "🔚 2026-03-05", "⏳ 2026-03-03",
  "➕ 2026-01-01 ✅ 2026-01-02", "❌ 2026-01-02", "🆔 frame", "⛔ frame,cut", "⛔ a ⛔ b", "🌳 frame", "📊 40", "📊 140%",
  "40%", "🔺", "⏬", "⭐", "⭐️", "👤 Ravi, Ana Maria", "⏱️ 12h", "⏱ 1.5 h", "🔋 6h", "🔁 every week", "#tag",
  "[due:: 2026-03-06]", "[due::2026-03-06 ]", "(start:: 2026-03-02)", "[dependsOn:: frame, cut]", "[priority:: high]",
  "[people:: [[Ana]], Ravi]", "[mood:: good]", "[progress:: lots]", "[Hours:: 3]", "trailing words",
];
const PREFIXES = ["- [ ] ", "- [x] ", "\t- [/] ", "    * [-] ", "+ [?] ", "12. [ ]  ", "  - [X] ", "- [🔥] "];
const ENDS = ["", " ^block-1", "  ", "\r", " [[Weld the frame]]"];

export function mixedLines(count: number): string[] {
  let seed = 42;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const pick = (list: string[]) => list[next(list.length)] ?? "";
  return Array.from({ length: count }, () => {
    const fields = Array.from({ length: next(6) }, () => pick(FIELDS));
    return pick(PREFIXES) + [pick(TEXTS), ...fields].join(next(8) ? " " : "  ") + pick(ENDS);
  });
}
