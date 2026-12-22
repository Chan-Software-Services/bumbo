import { DateTime } from "luxon";
import { Refusal } from "./refusal.ts";

/** A calendar day, `YYYY-MM-DD`. It belongs to no zone, and two days compare as strings. */
export type Day = string;

// Calendar arithmetic is done in UTC, where every day is 24 hours long.
function at(day: Day): DateTime {
  return DateTime.fromISO(day, { zone: "utc", locale: "en-US" });
}

export function isDay(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && at(text).isValid;
}

export function dayIn(zone: string, now: Date): Day {
  return DateTime.fromJSDate(now, { zone }).toFormat("yyyy-MM-dd");
}

export function addDays(day: Day, days: number): Day {
  return at(day).plus({ days }).toFormat("yyyy-MM-dd");
}

export function daysBetween(from: Day, to: Day): number {
  return at(to).diff(at(from), "days").days;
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
  if (/^\d{2}-\d{2}$/.test(word)) {
    // This year's, or next year's once it has passed. A 29 February may be in only one of them.
    const year = Number(today.slice(0, 4));
    return [year, year + 1].map((y) => `${y}-${word}`).find((day) => isDay(day) && day >= today);
  }
  // The next one after today.
  for (let ahead = 1; ahead <= 7; ahead += 1) {
    const day = addDays(today, ahead);
    const names = [at(day).toFormat("cccc"), at(day).toFormat("ccc")];
    if (names.some((name) => name.toLowerCase() === word)) return day;
  }
  return undefined;
}

/** `Fri 2026-12-18` */
export function weekdayDay(day: Day): string {
  return at(day).toFormat("ccc yyyy-MM-dd");
}
