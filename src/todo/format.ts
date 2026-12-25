import { IANAZone } from "luxon";
import { type Day, isDay, weekdayDay } from "./dates.ts";
import { Refusal } from "./refusal.ts";

/** One thing on the to-do, in one of its four states. */
export type Item = {
  /** Stable for the item's life and never used again. */
  number: number;
  text: string;
  /** The day it was added. */
  since: Day;
  /**
   * The day its three days last started again: Daniel chose Keep, it came back from a date, or it
   * was imported as kept.
   */
  kept?: Day;
} & (
  | { state: "open" }
  | { state: "dated"; until: Day }
  | { state: "done"; done: Day }
  | { state: "dropped"; dropped: Day }
);

export type ItemState = Item["state"];

/** What an item takes with it from one state to another. */
export function carriedFields({ number, text, since, kept }: Item) {
  return { number, text, since, ...(kept ? { kept } : {}) };
}

/** The open items, the one open longest first. */
export function openOldestFirst(items: readonly Item[]): Item[] {
  return items
    .filter((item) => item.state === "open")
    .sort((a, b) => a.since.localeCompare(b.since) || a.number - b.number);
}

/** What one day file says. */
export interface DayFile {
  day: Day;
  zone: string;
  /** The number the next item added gets. */
  next: number;
  items: Item[];
}

const MAX_TEXT = 200;

const SEPARATOR = " · ";

const SECTIONS = [
  { state: "open", title: "Open", box: " " },
  { state: "dated", title: "Dated", box: ">" },
  { state: "done", title: "Done", box: "x" },
  { state: "dropped", title: "Dropped", box: "-" },
] as const;

export class DayFileError extends Error {
  readonly line: number;
  readonly reason: string;

  constructor(line: number, reason: string) {
    super(`line ${line}: ${reason}`);
    this.name = "DayFileError";
    this.line = line;
    this.reason = reason;
  }
}

// Characters as code points, so an emoji of one code point is not two.
function tooLong(text: string): boolean {
  return [...text].length > MAX_TEXT;
}

/** Makes a typed text one that the grammar can hold: one line, with no separator in it. */
export function cleanText(typed: string): string {
  // A middle dot with a space or an end on each side would be read as the separator.
  const text = typed
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?<=^| )·(?= |$)/g, "-");
  if (!text) throw new Refusal("An item needs a text.");
  if (tooLong(text)) throw new Refusal(`An item is at most ${MAX_TEXT} characters.`);
  return text;
}

export function writeDayFile(file: DayFile): string {
  const header = [
    `# To-do: ${weekdayDay(file.day)}`,
    "",
    `Day: ${file.day}`,
    `Zone: ${file.zone}`,
    `Next: ${file.next}`,
  ].join("\n");
  const sections = SECTIONS.map(({ state, title, box }) => {
    const lines = file.items
      .filter((item) => item.state === state)
      .map((item) => writeItem(item, box));
    return lines.length === 0 ? `## ${title}` : `## ${title}\n\n${lines.join("\n")}`;
  });
  return `${[header, ...sections].join("\n\n")}\n`;
}

function writeItem(item: Item, box: string): string {
  const fields = [`${item.number}. ${item.text}`, `since ${item.since}`];
  if (item.kept) fields.push(`kept ${item.kept}`);
  if (item.state === "dated") fields.push(`until ${item.until}`);
  if (item.state === "done") fields.push(`done ${item.done}`);
  if (item.state === "dropped") fields.push(`dropped ${item.dropped}`);
  return `- [${box}] ${fields.join(SEPARATOR)}`;
}

/** Reads a day file, or throws a `DayFileError` naming the first line that is not the grammar. */
export function parseDayFile(content: string): DayFile {
  const lines = content.split("\n");
  if (lines.at(-1) !== "") {
    throw new DayFileError(lines.length, "the file does not end with a newline");
  }
  lines.pop();

  // `at` counts the lines taken, so it is also the number of the last one.
  let at = 0;
  const fail = (reason: string, line = at): never => {
    throw new DayFileError(line, reason);
  };
  const take = (): string => {
    const line = lines[at];
    at += 1;
    if (line === undefined) return fail("the file ends too soon");
    if (line.endsWith("\r")) return fail("the line has a Windows line ending");
    return line;
  };
  const expectLine = (wanted: string): void => {
    if (take() !== wanted) fail(wanted ? `expected "${wanted}"` : "expected a blank line");
  };
  const header = (key: string): string => {
    const line = take();
    return line.startsWith(`${key}: `) ? line.slice(key.length + 2) : fail(`expected "${key}: "`);
  };

  const title = take();
  if (!title.startsWith("# To-do: ")) fail('expected "# To-do: <weekday> <day>"');
  expectLine("");
  const day = header("Day");
  if (!isDay(day)) fail(`"${day}" is not a day`);
  if (title !== `# To-do: ${weekdayDay(day)}`) {
    fail(`expected "# To-do: ${weekdayDay(day)}"`, 1);
  }
  const zone = header("Zone");
  if (!IANAZone.isValidZone(zone)) fail(`"${zone}" is not a zone`);
  const nextText = header("Next");
  if (!/^[1-9]\d*$/.test(nextText)) fail(`"${nextText}" is not a number`);
  const next = Number(nextText);
  expectLine("");

  const items: Item[] = [];
  const numbers = new Set<number>();
  for (const [index, section] of SECTIONS.entries()) {
    if (index > 0) expectLine("");
    expectLine(`## ${section.title}`);
    // A blank line followed by anything but the next heading starts this section's items.
    if (lines[at] !== "" || lines[at + 1] === undefined || lines[at + 1]?.startsWith("## ")) {
      continue;
    }
    take();
    do {
      const item = parseItem(take(), section, fail);
      if (numbers.has(item.number)) fail(`the number ${item.number} is used twice`);
      if (item.number >= next) fail(`the number ${item.number} is not below Next: ${next}`);
      numbers.add(item.number);
      items.push(item);
    } while (lines[at] !== undefined && lines[at] !== "");
  }
  if (at < lines.length) fail("nothing may follow the Dropped section", at + 1);

  return { day, zone, next, items };
}

function parseItem(
  line: string,
  section: (typeof SECTIONS)[number],
  fail: (reason: string) => never,
): Item {
  const match = /^- \[(.)\] ([1-9]\d*)\. (.+)$/.exec(line);
  if (!match) return fail('this is not an item: "- [ ] <number>. <text> · since YYYY-MM-DD"');
  const [, box, digits, rest = ""] = match;
  if (box !== section.box) return fail(`an item under ${section.title} is "- [${section.box}]"`);

  const [text = "", ...fields] = rest.split(SEPARATOR);
  if (!text.trim()) return fail("the item has no text");
  if (tooLong(text)) return fail(`the text is over ${MAX_TEXT} characters`);

  // Takes the next field when it has this name.
  const optional = (name: string): Day | undefined => {
    if (!fields[0]?.startsWith(`${name} `)) return undefined;
    const value = (fields.shift() as string).slice(name.length + 1);
    return isDay(value) ? value : fail(`"${value}" is not a day`);
  };
  const required = (name: string): Day => optional(name) ?? fail(`expected "${name} YYYY-MM-DD"`);

  const since = required("since");
  const kept = optional("kept");
  const base = { number: Number(digits), text, since, ...(kept ? { kept } : {}) };
  const item: Item =
    section.state === "open"
      ? { ...base, state: "open" }
      : section.state === "dated"
        ? { ...base, state: "dated", until: required("until") }
        : section.state === "done"
          ? { ...base, state: "done", done: required("done") }
          : { ...base, state: "dropped", dropped: required("dropped") };
  if (fields.length > 0) return fail(`"${fields[0]}" does not belong here`);
  return item;
}
