import { type Day, daysBetween } from "./dates.ts";
import { carriedFields, type DayFile, type Item } from "./format.ts";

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
    else back.push({ ...carriedFields(item), kept: day, state: "open" });
  }
  return { day, zone, next: file.next, items: [...open, ...back, ...dated] };
}

/** The open items the three-day rule puts to Daniel on the file's day. */
export function threeDayItems({ day, items }: DayFile): Item[] {
  return items.filter((item) => {
    if (item.state !== "open") return false;
    // A hand edit may leave a kept day earlier than the day the item was added.
    const from = item.kept && item.kept > item.since ? item.kept : item.since;
    return daysBetween(from, day) >= 2;
  });
}
