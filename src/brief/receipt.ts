// The receipt of a change: a line for each item, in code's words.
import { shortDay } from "../todo/dates.ts";
import type { Item } from "../todo/format.ts";
import type { Change } from "../todo/todo.ts";

export type Verb = "Added" | "Done" | "Dropped" | "Kept" | "Dated";

const until = (item: Item): string => (item.state === "dated" ? ` → ${shortDay(item.until)}` : "");

const line = (verb: Verb, item: Item): string =>
  `${verb === "Added" ? "Added" : `${verb}:`} ${item.number}. ${item.text}${until(item)}`;

/** An item of a change, as the receipt under a reply names it: `added 33. birdseed`. */
export const changedWords = (verb: Verb, item: Item): string =>
  `${verb.toLowerCase()} ${item.number}. ${item.text}${until(item)}`;

export function receiptOf(verb: Verb, { changed, skipped }: Change): string {
  return [
    ...changed.map((item) => line(verb, item)),
    ...skipped.map((number) => `Nothing open under ${number}.`),
  ].join("\n");
}
