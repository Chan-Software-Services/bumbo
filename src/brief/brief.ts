// The day's brief: the open and dated items, as many as one message holds, in code's words.
import { type GuardOptions, outboundScan } from "../door/guard.ts";
import type { DoorTraits, Message, SelectMenu } from "../door/port.ts";
import { shortDay } from "../todo/dates.ts";
import { type DayFile, type Item, openOldestFirst } from "../todo/format.ts";
import { writeId } from "./ids.ts";

export interface BriefFacts extends GuardOptions {
  /** Your zone, which may be newer than the one the day's file was written in. */
  zone: string;
  /** How many cards wait in `#needs-you`. */
  openCards: number;
  /** The line that marks a morning brief posted after noon. */
  late?: string;
}

const firstLine = (day: string): string => `**${shortDay(day)}** · `;

/** Whether a post of Bumbo's own is that day's brief. */
export const isBriefOf = (day: string, text: string): boolean => text.startsWith(firstLine(day));

// Scanned before anything is measured or cut: a cut could split a number the scan looks for.
const scanner = (guard: GuardOptions) => (text: string) => outboundScan(text, guard);

/** The open items, oldest first, and the lines a list writes for them and for the dated ones. */
function listed(file: DayFile, clean: (text: string) => string) {
  const open = openOldestFirst(file.items);
  const openLines = open.map((item) =>
    clean(`${item.number}. ${item.text} · since ${shortDay(item.since)}`),
  );
  const dated = file.items
    .flatMap((item) => (item.state === "dated" ? [item] : []))
    .sort((a, b) => a.until.localeCompare(b.until) || a.number - b.number)
    .map((item) => clean(`${item.number}. ${item.text} → ${shortDay(item.until)}`));
  return { open, openLines, dated };
}

/** The text with as many items as a message of `limit` characters holds, which is told how many it leaves out. */
function fitted(
  open: string[],
  dated: string[],
  limit: number,
  text: (open: string[], dated: string[], left: number) => string,
): string {
  let openShown = open.length;
  let datedShown = dated.length;
  const left = () => open.length - openShown + dated.length - datedShown;
  const render = () => text(open.slice(0, openShown), dated.slice(0, datedShown), left());
  // The open items are what a list is for, so the dated ones give way first.
  while (openShown + datedShown > 0 && render().length > limit) {
    if (datedShown > 0) datedShown -= 1;
    else openShown -= 1;
  }
  return render();
}

const heading = (open: string[]): string => `**To-do** (${open.length} open)`;
const datedLine = (dated: string[]): string => `**Dated**: ${dated.join(" · ")}`;

export function briefMessage(file: DayFile, facts: BriefFacts): Message {
  const { zone, openCards, late, traits } = facts;
  const clean = scanner(facts);
  const { open, openLines, dated } = listed(file, clean);
  const empty = open.length === 0 && dated.length === 0;

  const text = fitted(openLines, dated, traits.messageLength, (shownOpen, shownDated, left) => {
    const lines = [`${firstLine(file.day)}${empty ? "Nothing on your list." : zone}`];
    if (late) lines.push(late);
    if (open.length > 0) lines.push(heading(openLines));
    lines.push(...shownOpen);
    if (left > 0) lines.push(`…and ${left} more: /todo list`);
    if (open.length > traits.selectOptions) {
      lines.push(`Items past ${traits.selectOptions}: use /todo done <n>`);
    }
    if (shownDated.length > 0) lines.push(datedLine(shownDated));
    if (openCards > 0) {
      lines.push(`**Needs you**: ${openCards} ${openCards === 1 ? "card" : "cards"} in #needs-you`);
    }
    return lines.join("\n");
  });
  return { text, components: components(open, clean, traits) };
}

/** The whole list, as `/todo list` answers with it. */
export function listText(file: DayFile, guard: GuardOptions): string {
  const { openLines, dated } = listed(file, scanner(guard));
  const lines = openLines.length > 0 ? [heading(openLines), ...openLines] : [];
  if (dated.length > 0) lines.push(datedLine(dated));
  return lines.length > 0 ? lines.join("\n") : "Nothing on your list.";
}

function components(
  open: Item[],
  clean: (text: string) => string,
  { selectOptions, optionLength }: DoorTraits,
): Message["components"] {
  const options = open.slice(0, selectOptions).map((item) => ({
    value: String(item.number),
    label: cut(clean(`${item.number}. ${item.text}`), optionLength),
  }));
  const select = (action: "done" | "drop", placeholder: string): SelectMenu => ({
    kind: "select",
    customId: writeId({ of: "brief", action }),
    placeholder,
    multiple: true,
    options,
  });
  return [
    // A select with nothing to pick is left out.
    ...(options.length > 0 ? [select("done", "Mark done…"), select("drop", "Drop…")] : []),
    {
      kind: "button",
      customId: writeId({ of: "brief", action: "add" }),
      label: "Add",
      style: "primary",
    },
    {
      kind: "button",
      customId: writeId({ of: "brief", action: "date" }),
      label: "Date…",
      style: "secondary",
    },
  ];
}

// Never between the two halves of one character.
function cut(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
