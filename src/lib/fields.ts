import { isIsoDate } from "./dates";
import type { DateField, FieldKey, FieldValues, Priority } from "./types";

/** Emoji written for each field. Priority has one per level instead. */
export const FIELD_EMOJI: Record<Exclude<FieldKey, "priority">, string> = {
  id: "🆔", dependsOn: "⛔", parent: "🌳", start: "🛫", end: "🔚", due: "📅", scheduled: "⏳", progress: "📊",
  starred: "⭐", people: "👤", hours: "⏱️", hoursPerDay: "🔋", created: "➕", done: "✅", cancelled: "❌",
};
export const PRIORITY_EMOJI: Record<Priority, string> = { highest: "🔺", high: "⏫", medium: "🔼", low: "🔽", lowest: "⏬" };
export const DATE_FIELDS: readonly DateField[] = ["start", "end", "due", "scheduled", "created", "done", "cancelled"];

/** Dataview key; only `done` differs from ours. */
export const dataviewKey = (key: FieldKey): string => (key === "done" ? "completion" : key);

const ALL_KEYS: FieldKey[] = ["priority", ...(Object.keys(FIELD_EMOJI) as FieldKey[])];
/** Dataview matches keys without regard to case. */
export const KEY_BY_DATAVIEW = new Map(ALL_KEYS.map((key) => [dataviewKey(key).toLowerCase(), key]));

const isDateField = (key: FieldKey): key is DateField => (DATE_FIELDS as readonly string[]).includes(key);
const splitList = (value: string) => [...new Set(value.split(",").map((part) => part.trim()).filter(Boolean))];

/** Reads a written value. Undefined if it makes no sense for the field. */
export function readValue(key: FieldKey, text: string): FieldValues[FieldKey] | undefined {
  const value = text.trim();
  if (isDateField(key)) return isIsoDate(value) ? value : undefined;
  switch (key) {
    case "id":
    case "parent":
      return /^[\w-]+$/.test(value) ? value : undefined;
    case "dependsOn": {
      const ids = splitList(value);
      return ids.length && ids.every((id) => /^[\w-]+$/.test(id)) ? ids : undefined;
    }
    case "people": {
      const names = splitList(value);
      return names.length ? names : undefined;
    }
    case "progress": {
      const match = /^(\d+(?:\.\d+)?)\s*%?$/.exec(value);
      return match ? Math.min(100, Number(match[1])) : undefined;
    }
    case "hours":
    case "hoursPerDay": {
      const match = /^(\d+(?:\.\d+)?)\s*h?$/.exec(value);
      return match ? Number(match[1]) : undefined;
    }
    case "priority":
      return (Object.keys(PRIORITY_EMOJI) as Priority[]).find((p) => p === value.toLowerCase() || PRIORITY_EMOJI[p] === value);
    case "starred":
      return value === "⭐" || value.toLowerCase() === "true" ? true : value.toLowerCase() === "false" ? false : undefined;
    default:
      return undefined;
  }
}
