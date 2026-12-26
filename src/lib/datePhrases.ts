import { addDays, isIsoDate, weekday } from "./dates";
import { t } from "./i18n";
import type { IsoDate } from "./types";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

export interface DateSuggestion {
  label: string;
  /** What can be typed for it, whatever the language of the label. */
  phrase: string;
  date: IsoDate;
}

export function defaultDateSuggestions(today: IsoDate): DateSuggestion[] {
  return [
    { label: t("Today"), phrase: "today", date: today },
    { label: t("Tomorrow"), phrase: "tomorrow", date: addDays(today, 1) },
    { label: t("Next Monday"), phrase: "next monday", date: nextWeekday(today, 1) },
    { label: t("End of week"), phrase: "end of week", date: endOfWeek(today) },
    { label: t("In 1 week"), phrase: "in 1 week", date: addDays(today, 7) },
  ];
}

/** Reads a typed phrase such as `fri`, `in 3d` or `5 mar`. Null if it can't be read. */
export function parseDatePhrase(phrase: string, today: IsoDate): IsoDate | null {
  const text = phrase.trim().toLowerCase().replace(/\s+/g, " ");
  if (isIsoDate(text)) return text;
  if (text === "today") return today;
  if (text === "tomorrow") return addDays(today, 1);
  if (text === "yesterday") return addDays(today, -1);
  if (text === "end of week") return endOfWeek(today);

  const day = indexOfName(WEEKDAYS, text.replace(/^next /, ""));
  if (day >= 0) return nextWeekday(today, day);

  const offset = /^(?:in )?(\d{1,3})(?:([dwm])| ?(day|week|month)s?)$/.exec(text);
  if (offset) {
    const count = Number(offset[1]);
    const unit = offset[2] ?? offset[3]?.charAt(0);
    return unit === "m" ? addMonths(today, count) : addDays(today, unit === "w" ? count * 7 : count);
  }

  const dayFirst = /^(\d{1,2}) ([a-z]+)$/.exec(text);
  const monthFirst = /^([a-z]+) (\d{1,2})$/.exec(text);
  const month = indexOfName(MONTHS, dayFirst?.[2] ?? monthFirst?.[1] ?? "");
  return month < 0 ? null : nextMonthDay(today, month + 1, Number(dayFirst?.[1] ?? monthFirst?.[2]));
}

/** Accepts the full name or any start of it from three letters, e.g. `thu` or `thurs`. */
function indexOfName(names: string[], text: string): number {
  return text.length < 3 ? -1 : names.findIndex((name) => name.startsWith(text));
}

function nextWeekday(today: IsoDate, day: number): IsoDate {
  return addDays(today, (day - weekday(today) + 7) % 7 || 7);
}

/** Weeks end on Sunday, so on a Sunday this is today. */
function endOfWeek(today: IsoDate): IsoDate {
  return addDays(today, (7 - weekday(today)) % 7);
}

function toIso(year: number, month: number, day: number): IsoDate {
  return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

function addMonths(date: IsoDate, count: number): IsoDate {
  const months = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 + count;
  const year = Math.floor(months / 12);
  const month = (months % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return toIso(year, month, Math.min(Number(date.slice(8)), lastDay));
}

/** The first such day from today on. Looks 8 years ahead, the longest gap between leap days. */
function nextMonthDay(today: IsoDate, month: number, day: number): IsoDate | null {
  const thisYear = Number(today.slice(0, 4));
  for (let year = thisYear; year <= thisYear + 8; year++) {
    const date = toIso(year, month, day);
    if (isIsoDate(date) && date >= today) return date;
  }
  return null;
}
