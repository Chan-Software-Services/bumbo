import { type Day, daysBetween } from "./dates.ts";
import type { DayFile, Item } from "./format.ts";

/**
 * The to-do of a later day: open items as they are, a dated item whose day has come open again and
 * kept that day, and closed items left behind.
 */
export function carryTo(file: DayFile, day: Day, zone: string): DayFile {
  const open = file.items.filter((item) => item.state === "open");
  const back: Item[] = [];
  const dated: Item[] = [];
  for (const item of file.items) {
    if (item.state !== "dated") continue;
    if (item.until > day) dated.push(item);
    else {
      const { number, text, since } = item;
      back.push({ number, text, since, kept: day, state: "open" });
    }
  }
  return { day, zone, next: file.next, items: [...open, ...back, ...dated] };
}

/** The open items the three-day rule puts to Daniel on the file's day. */
export function threeDayItems({ day, items }: DayFile): Item[] {
  // A kept day is never before the day the item was added.
  return items.filter(
    (item) => item.state === "open" && daysBetween(item.kept ?? item.since, day) >= 2,
  );
}
