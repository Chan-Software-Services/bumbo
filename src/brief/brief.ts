// The day's brief: the open and dated items, as many as one message holds, in code's words.
import { LIMIT, outboundScan } from "../door/guard.ts";
import type { Message, SelectMenu } from "../door/port.ts";
import { shortDay } from "../todo/dates.ts";
import type { DayFile, Item } from "../todo/format.ts";

// A select of Discord's holds 25 options, each with a label of 100 characters.
const OPTIONS = 25;
const LABEL = 100;

export interface BriefFacts {
  /** Your zone, which may be newer than the one the day's file was written in. */
  zone: string;
  /** How many cards wait in `#needs-you`. */
  openCards: number;
  /** The brief's time, when a morning brief was posted after noon. */
  downAt?: string;
  danielUserId: string;
}

const firstLine = (day: string): string => `**${shortDay(day)}** · `;

/** Whether a post of Bumbo's own is that day's brief. */
export const isBriefOf = (day: string, text: string): boolean => text.startsWith(firstLine(day));

// Scanned before anything is measured or cut: a cut could split a number the scan looks for.
const scanner = (danielUserId: string) => (text: string) => outboundScan(text, { danielUserId });

/** The open items, oldest first, and the lines a list writes for them and for the dated ones. */
function listed(file: DayFile, clean: (text: string) => string) {
  const open = file.items
    .filter((item) => item.state === "open")
    .sort((a, b) => a.since.localeCompare(b.since) || a.number - b.number);
  const openLines = open.map((item) =>
    clean(`${item.number}. ${item.text} · since ${shortDay(item.since)}`),
  );
  const dated = file.items
    .flatMap((item) => (item.state === "dated" ? [item] : []))
    .sort((a, b) => a.until.localeCompare(b.until) || a.number - b.number)
    .map((item) => clean(`${item.number}. ${item.text} → ${shortDay(item.until)}`));
  return { open, openLines, dated };
}

/** The text with as many items as one message holds, and how many it leaves out. */
function fitted(
  open: string[],
  dated: string[],
  text: (open: string[], dated: string[], left: number) => string,
): { text: string; left: number } {
  let openShown = open.length;
  let datedShown = dated.length;
  const left = () => open.length - openShown + dated.length - datedShown;
  const render = () => text(open.slice(0, openShown), dated.slice(0, datedShown), left());
  // The open items are what a list is for, so the dated ones give way first.
  while (openShown + datedShown > 0 && render().length > LIMIT) {
    if (datedShown > 0) datedShown -= 1;
    else openShown -= 1;
  }
  return { text: render(), left: left() };
}

const heading = (open: string[]): string => `**To-do** (${open.length} open)`;
const datedLine = (dated: string[]): string => `**Dated**: ${dated.join(" · ")}`;

export function briefMessage(file: DayFile, facts: BriefFacts): Message {
  const { zone, openCards, downAt, danielUserId } = facts;
  const clean = scanner(danielUserId);
  const { open, openLines, dated } = listed(file, clean);
  const empty = open.length === 0 && dated.length === 0;
  // `/todo list` is one message too, so it is named only when it shows them all.
  const rest = list(file, danielUserId).left === 0 ? ": /todo list" : ` in todo/${file.day}.md`;

  const { text } = fitted(openLines, dated, (shownOpen, shownDated, left) => {
    const lines = [`${firstLine(file.day)}${empty ? "Nothing on your list." : zone}`];
    if (downAt) lines.push(`(late: Bumbo was down at ${downAt})`);
    if (open.length > 0) lines.push(heading(openLines));
    lines.push(...shownOpen);
    if (left > 0) lines.push(`…and ${left} more${rest}`);
    if (open.length > OPTIONS) lines.push(`Items past ${OPTIONS}: use /todo done <n>`);
    if (shownDated.length > 0) lines.push(datedLine(shownDated));
    if (openCards > 0) {
      lines.push(`**Needs you**: ${openCards} ${openCards === 1 ? "card" : "cards"} in #needs-you`);
    }
    return lines.join("\n");
  });
  return { text, components: components(open, clean) };
}

/** The list, as many items as one message holds, as `/todo list` answers with it. */
export function listText(file: DayFile, danielUserId: string): string {
  return list(file, danielUserId).text;
}

function list(file: DayFile, danielUserId: string): { text: string; left: number } {
  const { openLines, dated } = listed(file, scanner(danielUserId));
  if (openLines.length + dated.length === 0) return { text: "Nothing on your list.", left: 0 };
  return fitted(openLines, dated, (shownOpen, shownDated, left) => {
    const lines = openLines.length > 0 ? [heading(openLines), ...shownOpen] : [];
    if (shownDated.length > 0) lines.push(datedLine(shownDated));
    // One answer holds no more, so the rest is left to the day's file.
    if (left > 0) lines.push(`…and ${left} more in todo/${file.day}.md`);
    return lines.join("\n");
  });
}

function components(open: Item[], clean: (text: string) => string): Message["components"] {
  const options = open.slice(0, OPTIONS).map((item) => ({
    value: String(item.number),
    label: cut(clean(`${item.number}. ${item.text}`), LABEL),
  }));
  const select = (customId: string, placeholder: string): SelectMenu => ({
    kind: "select",
    customId,
    placeholder,
    multiple: true,
    options,
  });
  return [
    // Discord takes no select without an option.
    ...(options.length > 0
      ? [select("brief:done", "Mark done…"), select("brief:drop", "Drop…")]
      : []),
    { kind: "button", customId: "brief:add", label: "Add", style: "primary" },
    { kind: "button", customId: "brief:date", label: "Date…", style: "secondary" },
  ];
}

// Never between the two halves of one character.
function cut(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
