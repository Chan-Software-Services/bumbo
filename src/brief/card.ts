// The three-day card: what it asks, and the receipt it becomes.
import type { Message } from "../door/port.ts";
import { type Day, daysBetween, shortDay } from "../todo/dates.ts";
import type { Item } from "../todo/format.ts";

/** What a three-day card is about: an item, and the day it was asked about. */
export interface CardSubject {
  number: number;
  day: Day;
}

/** The subject as the store keeps it and as each of the card's custom ids ends. */
export const subjectText = ({ number, day }: CardSubject): string => `${number}:${day}`;

export function parseSubject(text: string): CardSubject {
  const [number, day = ""] = text.split(":");
  return { number: Number(number), day };
}

export function question(item: Item, day: Day): Message {
  const subject = subjectText({ number: item.number, day });
  const open = daysBetween(item.since, day) + 1;
  return {
    text:
      `**${item.number}. ${item.text}** has been open ${open} days, ` +
      `since ${shortDay(item.since)}.`,
    components: [
      { kind: "button", customId: `card:keep:${subject}`, label: "Keep", style: "secondary" },
      { kind: "button", customId: `card:drop:${subject}`, label: "Drop", style: "danger" },
      { kind: "button", customId: `card:date:${subject}`, label: "Date…", style: "secondary" },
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
