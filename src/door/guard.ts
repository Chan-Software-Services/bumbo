// The outbound guard: what every message goes through on its way into the door.

import type { Message } from "./port.ts";

export interface GuardOptions {
  /** The one user a message may mention. */
  danielUserId: string;
}

// Discord takes no longer message than this.
const LIMIT = 2000;

// Digit groups with any kind of space or dash between them.
const DIGIT_RUN = /\d+(?:[\p{Zs}\p{Pd}]+\d+)*/gu;

// What Discord opens or fetches: anything with a scheme (in angle brackets one slash will do), and
// the few forms it takes without one.
const ADDRESS =
  /<([a-z][a-z0-9+.-]*:\/[^\s<>]+)>|(?:[a-z][a-z0-9+.-]*:\/\/|(?<![\w.-])(?:www\.|discord\.gg\/|discord(?:app)?\.com\/invite\/))[^\s<>]+/gi;

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** How much of `address` is the address, without the punctuation of the sentence around it. */
function addressLength(address: string): number {
  let end = address.length;
  for (; end > 0; end -= 1) {
    const char = address.charAt(end - 1);
    const opener = char === ")" ? "(" : char === "]" ? "[" : undefined;
    const kept = address.slice(0, end);
    const belongs = opener
      ? count(kept, opener) >= count(kept, char)
      : !/[.,:;!?"'`*_~|]/.test(char);
    if (belongs) break;
  }
  return end;
}

/** `host[.]tld (link removed)` for an address, which shows where it led and leads nowhere. */
function removedLink(address: string): string {
  const full = /^[a-z][a-z0-9+.-]*:\//i.test(address) ? address : `https://${address}`;
  const host = URL.parse(full)?.hostname ?? "";
  if (!/[a-z0-9]/i.test(host)) return "(link removed)";
  return `${host.replaceAll(".", "[.]")} (link removed)`;
}

/** Takes the links out of text that Daniel did not write. */
function removeLinks(text: string): string {
  const removed = text.replace(ADDRESS, (match: string, bracketed?: string) => {
    if (bracketed) return removedLink(bracketed);
    const length = addressLength(match);
    return removedLink(match.slice(0, length)) + match.slice(length);
  });
  // A masked link may hide its address from the pattern above behind backslashes.
  return removed.replaceAll("](", "] (");
}

// The most digits a card number has, and so the most groups it can be written in.
const CARD_DIGITS = 19;

/** The check digit test that card numbers and SINs pass. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const digit = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? digit : ((digit * 2) % 10) + (digit > 4 ? 1 : 0);
  }
  return sum % 10 === 0;
}

/**
 * Whether `groups`, a whole run or a part of one, are a card number. A part must be grouped as cards
 * are written, or dates and phone numbers that sit together would now and then pass as one.
 */
function isCard(groups: string[], wholeRun: boolean): boolean {
  const digits = groups.join("");
  if (digits.length < 13 || digits.length > CARD_DIGITS || !luhn(digits)) return false;
  if (wholeRun || groups.length === 1) return true;
  return groups[0]?.length === 4 && groups.every((group) => group.length >= 3);
}

/** Whether `groups` are a SIN: `123456789`, `123 456 789` or `123-456-789`. */
function isSin(groups: string[], separators: string[]): boolean {
  const shaped =
    (groups.length === 1 && groups[0]?.length === 9) ||
    (groups.length === 3 &&
      groups.every((group) => group.length === 3) &&
      separators[0] === separators[1]);
  return shaped && luhn(groups.join(""));
}

/** A run of digit groups with each card number and SIN in it masked. */
function maskRun(run: string): string {
  // Groups at the even places, what separates them at the odd ones.
  const parts = run.split(/(\D+)/);
  const groups = parts.filter((_, i) => i % 2 === 0);
  const separators = parts.filter((_, i) => i % 2 === 1);

  let masked = "";
  for (let first = 0; first < groups.length; first += 1) {
    // The longest number that starts here.
    let last = Math.min(groups.length, first + CARD_DIGITS) - 1;
    for (; last >= first; last -= 1) {
      const part = groups.slice(first, last + 1);
      const wholeRun = part.length === groups.length;
      if (isCard(part, wholeRun) || isSin(part, separators.slice(first, last))) break;
    }
    if (last >= first) {
      const digits = groups.slice(first, last + 1).join("");
      masked += `•••• ${digits.slice(-4)}`;
      first = last;
    } else {
      masked += groups[first];
    }
    masked += separators[first] ?? "";
  }
  return masked;
}

/** Masks card numbers and SINs to their last four digits. */
function mask(text: string): string {
  return text.replace(DIGIT_RUN, maskRun);
}

/** Masks the numbers in `text`, all but the one in a mention of Daniel. */
function maskNumbers(text: string, { danielUserId }: GuardOptions): string {
  // A user id is long enough to pass for a card number, and a masked one would mention nobody.
  const mention = `<@${danielUserId}>`;
  return text.split(mention).map(mask).join(mention);
}

/**
 * A message as it may leave: numbers masked, the links out of untrusted text, previews off and no
 * mention but a ping's.
 */
export function guardMessage(message: Message, options: GuardOptions): Message {
  const { danielUserId } = options;
  const pinged = message.allowedMentions?.users.includes(danielUserId);
  const text = message.untrusted ? removeLinks(message.text) : message.text;
  return {
    ...message,
    text: maskNumbers(text, options),
    suppressEmbeds: true,
    allowedMentions: { users: pinged ? [danielUserId] : [] },
  };
}

/** Where the first `room` characters of `text` are best ended: at a line break, or else a space. */
function breakAt(text: string, room: number): number {
  for (const separator of ["\n", " "]) {
    const found = text.lastIndexOf(separator, room);
    if (found > 0) return found;
  }
  // Never between the two halves of a surrogate pair.
  return /[\uD800-\uDBFF]/.test(text.charAt(room - 1)) ? room - 1 : room;
}

function split(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > LIMIT) {
    const end = breakAt(rest, LIMIT);
    pieces.push(rest.slice(0, end));
    rest = rest.slice(rest[end] === "\n" || rest[end] === " " ? end + 1 : end);
  }
  pieces.push(rest);
  return pieces.filter((piece) => piece.trim() !== "");
}

/**
 * A guarded message as the posts that hold it. The components go on the first, whose reference is
 * the one to edit them by.
 */
export function splitMessage(message: Message): [Message, ...Message[]] {
  if (message.text.length <= LIMIT) return [message];
  const { components, ...bare } = message;
  const [first = "", ...rest] = split(message.text);
  return [
    { ...bare, ...(components && { components }), text: first },
    ...rest.map((text) => ({ ...bare, text })),
  ];
}

/** Text that has to stay one message, cut at a line break when it is too long. */
function cut(text: string): string {
  if (text.length <= LIMIT) return text;
  const line = text.lastIndexOf("\n", LIMIT - 2);
  if (line > 0) return `${text.slice(0, line)}\n…`;
  return `${text.slice(0, breakAt(text, LIMIT - 1))}…`;
}

/** The text of an edit, which cannot become two messages. */
export function guardEdit(message: Message, options: GuardOptions): Message {
  const guarded = guardMessage(message, options);
  return { ...guarded, text: cut(guarded.text) };
}

/**
 * The text of an answer to a command, select, button or form. It is Bumbo's own, and it stays one
 * message.
 */
export function guardAnswer(text: string, options: GuardOptions): string {
  return cut(maskNumbers(text, options));
}
