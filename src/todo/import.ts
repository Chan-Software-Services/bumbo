import { type Day, isDay } from "./dates.ts";
import { cleanText, type Item } from "./format.ts";
import { Refusal } from "./refusal.ts";

export interface Imported {
  items: Item[];
  /** Lines of the list that are neither an item nor a group's label, so were not imported. */
  skipped: string[];
}

const NUMBERED = /^\d+\.\s+(.*)$/;
const CARRIED = /\s*\(carried over since [A-Za-z]+ (\d{2}-\d{2})([^()]*)\)$/;

/**
 * Reads the list the assistant kept by hand: the numbered lines under `## Open`, up to the next
 * heading. A line ending in `:` labels the items under it, and `(carried over since Mon 12-14)`
 * says when an item was added. Items are numbered from 1 in file order.
 */
export function parseHandKept(content: string, today: Day): Imported {
  const lines = content.split("\n").map((line) => line.trim());
  const open = lines.indexOf("## Open");
  if (open < 0) throw new Refusal('There is no "## Open" section to import.');

  const items: Item[] = [];
  const skipped: string[] = [];
  let label = "";
  for (let at = open + 1; at < lines.length; at += 1) {
    const line = lines[at] as string;
    if (line.startsWith("##")) break;
    const numbered = NUMBERED.exec(line);
    if (numbered) {
      items.push(readItem(numbered[1] as string, label, items.length + 1, today, at + 1));
    } else if (line.endsWith(":")) {
      const name = line.slice(0, -1).replace(/^things to /i, "");
      label = `${name.toLowerCase()}: `;
    } else if (line) {
      skipped.push(line);
    }
  }
  if (items.length === 0) throw new Refusal('There is no numbered line under "## Open".');
  return { items, skipped };
}

function readItem(written: string, label: string, number: number, today: Day, line: number): Item {
  const refuse = (reason: string): never => {
    throw new Refusal(`Line ${line}: ${reason}`);
  };
  const carried = CARRIED.exec(written);
  let since = today;
  if (carried) {
    // The year the list leaves out is the latest one that does not put the day after today.
    const year = Number(today.slice(0, 4));
    since =
      [year, year - 1].map((y) => `${y}-${carried[1]}`).find((day) => isDay(day) && day <= today) ??
      refuse(`"${carried[1]}" is not a day.`);
  }
  const kept = /\bkept\b/i.test(carried?.[2] ?? "") ? { kept: today } : {};
  try {
    const text = cleanText(label + (carried ? written.slice(0, carried.index) : written));
    return { number, text, state: "open", since, ...kept };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return refuse(error.message);
  }
}
