import type { IsoDate } from "./types";

const DAY = 86_400_000;
const FIRST = Date.parse("0001-01-01T00:00:00Z");
const LAST = Date.parse("9999-12-31T00:00:00Z");

/** True for a real calendar date written as YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Calendar arithmetic in UTC, so daylight saving never shifts a day. Stops where years have more than four digits. */
export function addDays(date: IsoDate, days: number): IsoDate {
  const time = Date.parse(`${date}T00:00:00Z`) + days * DAY;
  return new Date(Math.min(Math.max(time, FIRST), LAST)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: IsoDate): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export const isWorkingDay = (date: IsoDate): boolean => weekday(date) % 6 !== 0;

/** Moves a date by calendar days, or by working days, on which it then always lands. */
export function shiftDate(date: IsoDate, days: number, working: boolean): IsoDate {
  if (!working) return addDays(date, days);
  const step = Math.sign(days);
  let result = date;
  for (let left = Math.abs(days); left > 0; ) {
    result = addDays(result, step);
    if (isWorkingDay(result)) left--;
  }
  return result;
}

/** Days from one date to another, negative if it is earlier. With `working`, `shiftDate` by the result reaches `to` if that is a working day. */
export function daysBetween(from: IsoDate, to: IsoDate, working: boolean): number {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY);
  if (!working) return days;
  const step = Math.sign(days);
  let count = 0;
  for (let i = step; Math.abs(i) <= Math.abs(days) && step; i += step) if (isWorkingDay(addDays(from, i))) count += step;
  return count;
}
