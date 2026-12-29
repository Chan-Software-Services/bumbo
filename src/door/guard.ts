// The outbound guard: what every message goes through on its way into the door.

import type { Component, DoorTraits, Message } from "./port.ts";

export interface GuardOptions {
  /** The one user a message may mention. */
  danielUserId: string;
  /** Of the door that the message goes to. */
  traits: DoorTraits;
}

// Digit groups with any kind of space or dash between them.
const DIGIT_RUN = /\d+(?:[\p{Zs}\p{Pd}\t]+\d+)*/gu;

const SCHEME = "[a-z][a-z0-9+.-]*";
// Chinese, Japanese and Korean writing and its punctuation, which follow a link with no space.
const CJK = String.raw`\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}\u3000-\u303f\uff00-\uffef`;
const LINK_CHARS = `[^\\s<>${CJK}]+`;

/**
 * What a door opens or fetches: anything with a scheme (in angle brackets it needs no slashes, and
 * one letter there is markup, since no link's scheme is that short), and the few forms it takes
 * without one.
 */
const links = (bareLinks: string): RegExp =>
  new RegExp(
    [
      String.raw`<(?![a-z]:)(${SCHEME}:[^\s<>]+)>`,
      `${SCHEME}://(?:${LINK_CHARS}|(?=[${CJK}]))`,
      `(?<![a-z0-9.-])(?:${bareLinks})${LINK_CHARS}`,
    ].join("|"),
    "giu",
  );

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** How much of `link` is the link, without the punctuation of the sentence around it. */
function linkLength(link: string): number {
  let end = link.length;
  for (; end > 0; end -= 1) {
    const char = link.charAt(end - 1);
    const opener = char === ")" ? "(" : char === "]" ? "[" : undefined;
    const kept = link.slice(0, end);
    const belongs = opener
      ? count(kept, opener) >= count(kept, char)
      : !/[.,:;!?"'`*_~|]/.test(char);
    if (belongs) break;
  }
  return end;
}

/** `host[.]tld (link removed)` for a link, which shows where it led and leads nowhere. */
function removedLink(link: string): string {
  const full = new RegExp(`^${SCHEME}:/`, "i").test(link) ? link : `https://${link}`;
  const host = URL.parse(full)?.hostname ?? "";
  if (!/[a-z0-9]/i.test(host)) return "(link removed)";
  return `${host.replaceAll(".", "[.]")} (link removed)`;
}

/** Takes the links out of outside text and a tainted session's replies. */
function removeLinks(text: string, { bareLinks }: DoorTraits): string {
  const removed = text.replace(links(bareLinks), (match: string, bracketed?: string) => {
    if (bracketed) return removedLink(bracketed);
    const length = linkLength(match);
    return removedLink(match.slice(0, length)) + match.slice(length);
  });
  // A masked link may hide its target from the pattern above behind backslashes.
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
  const head = groups.slice(0, -1);
  const tail = groups.at(-1) ?? "";
  if (groups[0]?.length !== 4 || !head.every((group) => group.length >= 3)) return false;
  if (tail.length >= 3) return true;
  // Some cards end in a short group, as in 4222 2222 2222 2. A count after a whole card does not
  // make it longer.
  const whole = head.join("");
  return head.every((group) => group.length === 4) && !(whole.length >= 13 && luhn(whole));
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

/** A stretch of a run's digit groups that reads as a card number or a SIN. */
interface Reading {
  first: number;
  last: number;
  digits: string;
}

function readings(groups: string[], separators: string[]): Reading[] {
  const found: Reading[] = [];
  for (let first = 0; first < groups.length; first += 1) {
    const end = Math.min(groups.length, first + CARD_DIGITS);
    for (let last = first; last < end; last += 1) {
      const part = groups.slice(first, last + 1);
      const wholeRun = part.length === groups.length;
      if (isCard(part, wholeRun) || isSin(part, separators.slice(first, last))) {
        found.push({ first, last, digits: part.join("") });
      }
    }
  }
  return found;
}

// Card numbers start with 3 to 6, or 22 to 27. A year in front of one does not.
const CARD_START = /^(?:[3-6]|2[2-7])/;

/** A run of digit groups with each card number and SIN in it masked. */
function maskRun(run: string): string {
  // Groups at the even places, what separates them at the odd ones.
  const parts = run.split(/(\D+)/);
  const groups = parts.filter((_, i) => i % 2 === 0);
  const separators = parts.filter((_, i) => i % 2 === 1);

  // The likeliest first: started like a card, not ending in a short group, long, and then leftmost.
  const startsOdd = ({ digits }: Reading) => Number(!CARD_START.test(digits));
  const endsShort = ({ last }: Reading) => Number((groups[last]?.length ?? 0) < 3);
  const found = readings(groups, separators).sort(
    (a, b) =>
      startsOdd(a) - startsOdd(b) ||
      endsShort(a) - endsShort(b) ||
      b.digits.length - a.digits.length,
  );

  // Where readings overlap, the likeliest one says which four digits show, and every group of the
  // others is hidden with it.
  const shown = new Map<number, Reading>();
  const taken = new Set<number>();
  const hidden = new Set<number>();
  for (const reading of found) {
    const span = groups.slice(reading.first, reading.last + 1).map((_, i) => reading.first + i);
    if (!span.some((i) => taken.has(i))) {
      shown.set(reading.first, reading);
      for (const i of span) taken.add(i);
    }
    for (const i of span) hidden.add(i);
  }

  let masked = "";
  for (let i = 0; i < groups.length; i += 1) {
    const reading = shown.get(i);
    if (!reading && hidden.has(i)) continue;
    if (masked) masked += separators[i - 1];
    masked += reading ? `•••• ${reading.digits.slice(-4)}` : groups[i];
    if (reading) i = reading.last;
  }
  return masked;
}

/** `+886 916 345 678`: a country code and no more than fifteen digits, after a `+`. */
function isPhone(run: string, before: string): boolean {
  return before === "+" && /^\d{1,3}(?!\d)/.test(run) && run.replace(/\D/g, "").length <= 15;
}

/** Masks card numbers and SINs to their last four digits. */
function mask(text: string): string {
  return text.replace(DIGIT_RUN, (run: string, at: number) =>
    isPhone(run, text.charAt(at - 1)) ? run : maskRun(run),
  );
}

/** The outbound scan: masks the numbers in `text`, all but the one in a mention of Daniel. */
export function outboundScan(text: string, { danielUserId, traits }: GuardOptions): string {
  // A user id is long enough to pass for a card number, and a masked one would mention nobody.
  const mention = traits.mention(danielUserId);
  return text.split(mention).map(mask).join(mention);
}

/** A component with what it shows scanned. Its ids and values are never shown. */
function scanComponent(component: Component, options: GuardOptions): Component {
  if (component.kind === "button") {
    return { ...component, label: outboundScan(component.label, options) };
  }
  return {
    ...component,
    placeholder: outboundScan(component.placeholder, options),
    options: component.options.map((option) => ({
      ...option,
      label: outboundScan(option.label, options),
    })),
  };
}

/**
 * A message as it may leave: numbers masked, the links out of text marked untrusted, previews off
 * and no mention but a ping's.
 */
export function guardMessage(message: Message, options: GuardOptions): Message {
  const { danielUserId, traits } = options;
  const pinged = message.allowedMentions?.users.includes(danielUserId);
  const text = message.untrusted ? removeLinks(message.text, traits) : message.text;
  return {
    ...message,
    text: outboundScan(text, options),
    ...(message.components && {
      components: message.components.map((component) => scanComponent(component, options)),
    }),
    suppressEmbeds: true,
    allowedMentions: { users: pinged ? [danielUserId] : [] },
  };
}

// Where a long text is best broken, the better first.
const BREAKS = ["\n", " "];

/** Where the first `room` characters of `text` are best ended: at a line break, or else a space. */
function breakAt(text: string, room: number): number {
  for (const separator of BREAKS) {
    const found = text.lastIndexOf(separator, room);
    if (found > 0) return found;
  }
  // Never between the two halves of a surrogate pair.
  return /[\uD800-\uDBFF]/.test(text.charAt(room - 1)) ? room - 1 : room;
}

function split(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const end = breakAt(rest, limit);
    pieces.push(rest.slice(0, end));
    rest = rest.slice(BREAKS.includes(rest.charAt(end)) ? end + 1 : end);
  }
  pieces.push(rest);
  return pieces.filter((piece) => piece.trim() !== "");
}

/**
 * A guarded message as the posts that hold it. The components go on the first, whose reference is
 * the one to edit them by, and the link on the last, whose end is the text's.
 */
export function splitMessage(
  message: Message,
  { messageLength }: DoorTraits,
): [Message, ...Message[]] {
  if (message.text.length <= messageLength) return [message];
  const { components, link, ...bare } = message;
  const [first = "", ...rest] = split(message.text, messageLength);
  return [
    { ...bare, ...(components && { components }), text: first },
    ...rest.map((text, i) => ({ ...bare, ...(link && i === rest.length - 1 && { link }), text })),
  ];
}

/**
 * Text that has to stay one message, cut when it is too long: at a line break if it has one, or
 * else at a space or the limit.
 */
function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const line = text.lastIndexOf("\n", limit - 2);
  if (line > 0) return `${text.slice(0, line)}\n…`;
  return `${text.slice(0, breakAt(text, limit - 1))}…`;
}

/** The text of an edit, which cannot become two messages. */
export function guardEdit(message: Message, options: GuardOptions): Message {
  const guarded = guardMessage(message, options);
  return { ...guarded, text: cut(guarded.text, options.traits.messageLength) };
}

/**
 * The text of the answer that uses up a command, select, button or form. It is Bumbo's own, and it
 * stays one message.
 */
export function guardAnswer(text: string, options: GuardOptions): string {
  return cut(outboundScan(text, options), options.traits.messageLength);
}

/** The text of a follow-up, which is Bumbo's own too, as the messages that hold all of it. */
export function guardFollowUp(text: string, options: GuardOptions): string[] {
  const { messageLength } = options.traits;
  const scanned = outboundScan(text, options);
  return scanned.length <= messageLength ? [scanned] : split(scanned, messageLength);
}
