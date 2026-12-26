import type { GanttZoom } from "../../lib/ganttTypes";
import { t } from "../../lib/i18n";
import type { IsoDate } from "../../lib/types";

const DAY = 86_400_000;
/** Days since 1970. The timeline calculates with these instead of dates. */
export const dayOf = (date: IsoDate): number => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY);
export const isoOf = (day: number): IsoDate => new Date(day * DAY).toISOString().slice(0, 10);

/** Width of a day per zoom level. *Fit* uses anything in between. */
export const ZOOM_PX: Record<GanttZoom, number> = { day: 36, week: 14, month: 5, quarter: 1.6 };
const MIN_PX = 0.1;
/** The axis goes no further than this many days from today, so that a mistyped year can't stretch it over centuries. */
const REACH = 20 * 366;

/** What the header shows at this width. */
export function tierOf(px: number): GanttZoom {
  if (px >= 24) return "day";
  if (px >= 8) return "week";
  return px >= 2.4 ? "month" : "quarter";
}

/** A stretch of days, without the last one. */
export interface Span {
  start: number;
  end: number;
}
export interface Cell extends Span {
  label: string;
}

/** The days of a chart that are drawn. Null if it has no dates. */
export function drawnSpan(range: { start: IsoDate; end: IsoDate } | null, today: IsoDate): Span | null {
  if (!range) return null;
  const now = dayOf(today);
  const within = (day: number) => Math.min(now + REACH, Math.max(now - REACH, day));
  return { start: within(dayOf(range.start)), end: within(dayOf(range.end)) + 1 };
}

/** The days the timeline covers: the chart and today, with room around them to scroll and drag into. */
export function extentFor(span: Span | null, today: IsoDate, px: number, width: number): Span {
  const now = dayOf(today);
  const room = Math.max(14, Math.ceil(width / px));
  return { start: Math.min(now, span?.start ?? now) - room, end: Math.max(now + 1, span?.end ?? now) + room };
}

/** Width of a day at which the span fills the width, with a little air on both sides. */
export function fitPx({ start, end }: Span, width: number, max = ZOOM_PX.day): number {
  return Math.max(MIN_PX, Math.min(max, Math.max(1, width) / ((end - start) * 1.04 + 1)));
}

/** The day at the left edge when a chart is first shown: today with some of the past, or else where the work starts. */
export function firstDay(span: Span | null, today: IsoDate, visible: number): number {
  const now = dayOf(today);
  const aroundToday = now - visible * 0.25;
  if (!span) return aroundToday;
  const start = span.start - visible * 0.04;
  if (now >= span.end) return start;
  if (now >= start) return Math.max(start, aroundToday);
  return start - now < visible * 0.6 ? now - visible * 0.04 : start;
}

/** Making a formatter is slow, so they are kept. The dates in notes are Gregorian in every language. */
const formats = new Map<string, Intl.DateTimeFormat>();
export function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale} ${JSON.stringify(options)}`;
  let format = formats.get(key);
  if (!format) formats.set(key, (format = new Intl.DateTimeFormat(locale, { ...options, calendar: "gregory", timeZone: "UTC" })));
  return format;
}

/** The two rows of the header within `span`. Cells may stick out of it. */
export function headerCells(span: Span, tier: GanttZoom, weekStart: 0 | 1, locale: string): { top: Cell[]; bottom: Cell[] } {
  const label = (options: Intl.DateTimeFormatOptions) => (day: number) => formatter(locale, options).format(day * DAY);
  const months = (step: number, name: (day: number) => string) => {
    const first = new Date(span.start * DAY);
    const cells: Cell[] = [];
    const start = (month: number) => Date.UTC(first.getUTCFullYear(), month, 1) / DAY;
    for (let month = Math.floor(first.getUTCMonth() / step) * step; start(month) < span.end; month += step) {
      cells.push({ start: start(month), end: start(month + step), label: name(start(month)) });
    }
    return cells;
  };
  const days = (step: number, from: number, name: (day: number) => string) => {
    const cells: Cell[] = [];
    for (let day = from; day < span.end; day += step) cells.push({ start: day, end: day + step, label: name(day) });
    return cells;
  };
  const first = Math.floor(span.start);
  switch (tier) {
    case "day":
      return {
        top: months(1, label({ month: "long", year: "numeric" })),
        bottom: days(1, first, (day) => String(new Date(day * DAY).getUTCDate())),
      };
    case "week":
      return {
        top: months(1, label({ month: "long", year: "numeric" })),
        bottom: days(7, first - ((weekdayOf(first) - weekStart + 7) % 7), label({ day: "numeric", month: "short" })),
      };
    case "month":
      return { top: months(12, label({ year: "numeric" })), bottom: months(1, label({ month: "short" })) };
    case "quarter":
      return {
        top: months(12, label({ year: "numeric" })),
        bottom: months(3, (day) => t("Q{number}", { number: new Date(day * DAY).getUTCMonth() / 3 + 1 })),
      };
  }
}

/** 0 = Sunday. 1 January 1970 was a Thursday. */
const weekdayOf = (day: number): number => (((day + 4) % 7) + 7) % 7;

/** Saturdays and Sundays, each weekend as one stretch. */
export function weekends(span: Span): Span[] {
  const first = Math.floor(span.start);
  const result: Span[] = [];
  for (let saturday = first - ((weekdayOf(first) + 1) % 7); saturday < span.end; saturday += 7) {
    result.push({ start: saturday, end: saturday + 2 });
  }
  return result;
}
