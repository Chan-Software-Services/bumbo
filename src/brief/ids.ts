// The custom ids of Bumbo's buttons, menus and forms: each is made and read here. The messages
// already posted keep the ids they were sent with, so the text of an id does not change.
import type { Day } from "../todo/dates.ts";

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

export type ReleaseAction = "update" | "skip" | "retry" | "anyway";

export type ButtonId =
  | { of: "brief"; action: "add" | "date" }
  | { of: "card"; action: "keep" | "drop" | "date"; subject: CardSubject }
  | { of: "release"; action: ReleaseAction; tag: string };

export type MenuId = { of: "brief"; action: "done" | "drop" };

export type FormId =
  { of: "brief"; action: "add" | "date" } | { of: "card-date"; subject: CardSubject };

export function writeId(id: ButtonId | MenuId | FormId): string {
  switch (id.of) {
    case "brief":
      return `brief:${id.action}`;
    case "card":
      return `card:${id.action}:${subjectText(id.subject)}`;
    case "card-date":
      return `card-date:${subjectText(id.subject)}`;
    case "release":
      return `release:${id.action}:${id.tag}`;
  }
}

const SUBJECT = "(\\d+:\\d{4}-\\d{2}-\\d{2})";
const CARD = new RegExp(`^card:(keep|drop|date):${SUBJECT}$`);
const CARD_DATE = new RegExp(`^card-date:${SUBJECT}$`);
const RELEASE = /^release:(update|skip|retry|anyway):(.+)$/;
/** The brief's buttons, and the forms they open. */
const BRIEF = /^brief:(add|date)$/;
const BRIEF_MENU = /^brief:(done|drop)$/;

function brief<Action extends string>(pattern: RegExp, text: string) {
  const action = pattern.exec(text)?.[1] as Action | undefined;
  return action && { of: "brief" as const, action };
}

/** A button's id, or nothing when Bumbo gives no button such an id. */
export function readButton(text: string): ButtonId | undefined {
  const [, action, subject] = CARD.exec(text) ?? [];
  if (subject) {
    return { of: "card", action: action as "keep", subject: parseSubject(subject) };
  }
  const [, release, tag] = RELEASE.exec(text) ?? [];
  if (tag) return { of: "release", action: release as ReleaseAction, tag };
  return brief<"add" | "date">(BRIEF, text);
}

export const readMenu = (text: string): MenuId | undefined =>
  brief<"done" | "drop">(BRIEF_MENU, text);

export function readForm(text: string): FormId | undefined {
  const [, subject] = CARD_DATE.exec(text) ?? [];
  if (subject) return { of: "card-date", subject: parseSubject(subject) };
  return brief<"add" | "date">(BRIEF, text);
}
