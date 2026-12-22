// The receipt of a change: a line for each item, in code's words.
import { shortDay } from "../todo/dates.ts";
import type { Item } from "../todo/format.ts";
import type { Change } from "../todo/todo.ts";

export type Verb = "Added" | "Done" | "Dropped" | "Kept" | "Dated";

const line = (verb: Verb, { number, text, ...item }: Item): string => {
  const what = `${verb === "Added" ? "Added" : `${verb}:`} ${number}. ${text}`;
  return item.state === "dated" ? `${what} → ${shortDay(item.until)}` : what;
};

export function receiptOf(verb: Verb, { changed, skipped }: Change): string {
  return [
    ...changed.map((item) => line(verb, item)),
    ...skipped.map((number) => `Nothing open under ${number}.`),
  ].join("\n");
}
