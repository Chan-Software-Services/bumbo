// The three-day card: what it asks, and the receipt it becomes.
import type { Message } from "../door/port.ts";
import { type Day, daysBetween, shortDay } from "../todo/dates.ts";
import type { Item } from "../todo/format.ts";
import { type CardAction, writeId } from "./ids.ts";

export function question(item: Item, day: Day): Message {
  const subject = { number: item.number, day };
  const id = (action: CardAction) => writeId({ of: "card", action, subject });
  const open = daysBetween(item.since, day) + 1;
  return {
    text:
      `**${item.number}. ${item.text}** has been open ${open} days, ` +
      `since ${shortDay(item.since)}.`,
    components: [
      { kind: "button", customId: id("keep"), label: "Keep", style: "secondary" },
      { kind: "button", customId: id("drop"), label: "Drop", style: "danger" },
      { kind: "button", customId: id("date"), label: "Date…", style: "secondary" },
    ],
  };
}

/** A card rewritten as what became of it: no buttons. */
export const closed = (text: string): Message => ({ text, components: [] });

export const NO_ANSWER = "No answer; asked again tomorrow.";

/** The receipt of a card whose item no longer needs asking about, else undefined. */
export function receipt(item: Item, cardDay: Day): string | undefined {
  if (item.state === "done") return `Done on ${shortDay(item.done)}.`;
  if (item.state === "dropped") return `Dropped on ${shortDay(item.dropped)}.`;
  if (item.state === "dated") return `Dated to ${shortDay(item.until)}.`;
  if (item.kept && item.kept >= cardDay) return `Kept on ${shortDay(item.kept)}.`;
  return undefined;
}
