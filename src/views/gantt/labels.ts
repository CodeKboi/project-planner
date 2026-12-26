import type { TaskRow } from "../../lib/ganttTypes";
import { plural, t } from "../../lib/i18n";
import type { IsoDate, Milestone } from "../../lib/types";
import { plainTitle } from "../graph/label";
import type { Dates } from "./drag";
import { dayOf, formatter } from "./scale";

const time = (date: IsoDate) => dayOf(date) * 86_400_000;
function format({ start, end }: Dates, today: IsoDate, locale: string, month: "short" | "long"): string {
  const thisYear = [start, end].every((date) => date.slice(0, 4) === today.slice(0, 4));
  return formatter(locale, { day: "numeric", month, ...(thisYear ? {} : { year: "numeric" }) }).formatRange(time(start), time(end));
}

/** "9 – 11 Mar" in the way of the user's language, with the year if it isn't this one. */
export const shortRange = (dates: Dates, today: IsoDate, locale: string): string => format(dates, today, locale, "short");
/** The same for a screen reader: "9 to 11 March". */
export const spokenRange = (dates: Dates, today: IsoDate, locale: string): string => {
  const range = format(dates, today, locale, "long");
  const [start = "", end, ...more] = range.split(/\s*[–—]\s*/);
  return end === undefined || more.length ? range : t("{start} to {end}", { start, end });
};
const spokenDate = (date: IsoDate, today: IsoDate, locale: string) => spokenRange({ start: date, end: date }, today, locale);

export function signedDays(days: number, working: boolean): string {
  const [size, sign] = [Math.abs(days), days > 0 ? "+" : days < 0 ? "−" : ""];
  return working
    ? plural(size, "{sign}{n} working day", "{sign}{n} working days", { sign })
    : plural(size, "{sign}{n} day", "{sign}{n} days", { sign });
}
export const dayCount = (days: number): string => plural(days, "{n} day", "{n} days");

export const titleOf = (row: TaskRow): string => plainTitle(row.node.task.parsed.title);

/** What a bar is called: "Weld the frame, 9 to 11 March, 20%, late". */
export function barName(row: TaskRow, dates: Dates, today: IsoDate, locale: string): string {
  const { bar, node, due } = row;
  const { status } = node.task.parsed;
  return [
    titleOf(row),
    spokenRange(dates, today, locale),
    bar && bar.progress > 0 && t("{percent}%", { percent: Math.round(bar.progress) }),
    bar?.kind === "suggested" && t("suggested dates"),
    bar?.guessed && (bar.guessed === "start" ? t("start not set") : t("end not set")),
    bar?.late && t("late"),
    due !== null && due !== dates.end && t("due {date}", { date: spokenDate(due, today, locale) }),
    status === "done" && t("done"),
    status === "cancelled" && t("cancelled"),
  ]
    .filter(Boolean)
    .join(", ");
}
export const milestoneName = ({ name }: Milestone, date: IsoDate, today: IsoDate, locale: string): string =>
  t("Milestone {name}, {date}", { name, date: spokenDate(date, today, locale) });
