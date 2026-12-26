const SKIP = new Set(["the", "a", "an", "to", "of", "and", "for", "in", "on", "with", "up"]);

/** A short slug from the task's text (`weld-frame`), unique among `taken`. */
export function makeId(text: string, taken: Iterable<string>): string {
  const words = text
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/(^|\s)#\S+/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const useful = words.filter((word) => !SKIP.has(word));
  const base = (useful.length ? useful : words).slice(0, 3).join("-").slice(0, 24).replace(/-$/, "") || "task";
  const used = new Set(taken);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}
