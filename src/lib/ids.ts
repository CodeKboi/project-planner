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

/** Six letters and digits, with a letter first. */
export function randomId(): string {
  const chars = "abcdefghijkmnpqrstuvwxyz23456789";
  return Array.from({ length: 6 }, (_, i) => chars[Math.floor(Math.random() * (i ? chars.length : 24))]).join("");
}

/** A whole name as a project ID, numbered if it is taken. */
export function makeProjectId(name: string, taken: Set<string>): string {
  const base = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}
