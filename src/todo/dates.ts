import { DateTime } from "luxon";
import { Refusal } from "./refusal.ts";

/** A calendar day, `YYYY-MM-DD`. It belongs to no zone, and two days compare as strings. */
export type Day = string;

// Calendar arithmetic is done in UTC, where every day is 24 hours long.
function utcDate(day: Day): DateTime {
  return DateTime.fromISO(day, { zone: "utc", locale: "en-US" });
}

export function isDay(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && utcDate(text).isValid;
}

export function dayIn(zone: string, now: Date): Day {
  return DateTime.fromJSDate(now, { zone }).toFormat("yyyy-MM-dd");
}

/** `HH:mm`, as a settings time is written. */
export function timeIn(zone: string, now: Date): string {
  return DateTime.fromJSDate(now, { zone }).toFormat("HH:mm");
}

export function addDays(day: Day, days: number): Day {
  return utcDate(day).plus({ days }).toFormat("yyyy-MM-dd");
}

export function daysBetween(from: Day, to: Day): number {
  return utcDate(to).diff(utcDate(from), "days").days;
}

/**
 * The day an `MM-DD` without a year stands for: in today's year, or else in the next one `ahead` or
 * the last one `back`, so that it is not on the wrong side of today. A 29 February may be in neither.
 */
export function monthDayNear(
  monthDay: string,
  today: Day,
  side: "ahead" | "back",
): Day | undefined {
  const year = Number(today.slice(0, 4));
  const years = [year, side === "ahead" ? year + 1 : year - 1];
  return years
    .map((each) => `${each}-${monthDay}`)
    .find((day) => isDay(day) && (side === "ahead" ? day >= today : day <= today));
}

/**
 * The day Daniel means by `YYYY-MM-DD`, `MM-DD`, `tomorrow` or a weekday's name, which is to be
 * after today.
 */
export function parseDate(written: string, today: Day): Day {
  const word = written.trim().toLowerCase();
  const day = fromWord(word, today);
  if (!day) {
    throw new Refusal("I can't read that day: use YYYY-MM-DD, MM-DD, tomorrow or a weekday.");
  }
  if (day <= today) throw new Refusal("Pick a day after today.");
  return day;
}

function fromWord(word: string, today: Day): Day | undefined {
  if (word === "tomorrow") return addDays(today, 1);
  if (isDay(word)) return word;
  if (/^\d{2}-\d{2}$/.test(word)) return monthDayNear(word, today, "ahead");
  // The next one after today.
  for (let ahead = 1; ahead <= 7; ahead += 1) {
    const day = addDays(today, ahead);
    const names = [utcDate(day).toFormat("cccc"), utcDate(day).toFormat("ccc")];
    if (names.some((name) => name.toLowerCase() === word)) return day;
  }
  return undefined;
}

/** `Fri 18 Dec`, as the brief and the cards write a day. */
export function shortDay(day: Day): string {
  return utcDate(day).toFormat("ccc d LLL");
}

/** `Fri 2026-12-18` */
export function weekdayDay(day: Day): string {
  return utcDate(day).toFormat("ccc yyyy-MM-dd");
}
