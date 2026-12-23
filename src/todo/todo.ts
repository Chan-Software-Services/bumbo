import type { Home } from "../home/home.ts";
import { type Day, dayIn, parseDate } from "./dates.ts";
import {
  carriedFields,
  cleanText,
  type DayFile,
  DayFileError,
  type Item,
  type ItemState,
  parseDayFile,
  writeDayFile,
} from "./format.ts";
import { type Imported, parseHandKept } from "./import.ts";
import { Refusal } from "./refusal.ts";
import { carryTo } from "./rules.ts";

export interface Change {
  /** The items as they are now. */
  changed: Item[];
  /** The numbers asked for that no item could take the change under. */
  skipped: number[];
}

export type Todo = ReturnType<typeof openTodo>;

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.md$/;

const LIVE: ItemState[] = ["open", "dated"];

/**
 * The to-do in a home. The latest day file is the truth, read anew each time, so a hand edit that
 * parses is honoured; one that does not makes every call here but `readDay` throw a `Refusal`
 * naming the line.
 * A day is today in the settings' zone, and never earlier than the latest file's. While `trusted`
 * says that the clock is not to be believed, the day stays the latest file's.
 */
export function openTodo(home: Home, clock: () => Date, trusted = () => true) {
  const today = (): Day => dayIn(home.settings.zone, clock());

  const dayFiles = (): string[] => home.list("todo").filter((entry) => DAY_FILE.test(entry));

  function latest(): DayFile | undefined {
    const name = dayFiles().sort().at(-1);
    if (!name) return undefined;
    const path = `todo/${name}`;
    try {
      const file = parseDayFile(home.read(path));
      if (`${file.day}.md` !== name) throw new DayFileError(3, "the day is not the file's name");
      return file;
    } catch (error) {
      if (!(error instanceof DayFileError)) throw error;
      throw new Refusal(
        `I can't read ${path} line ${error.line}: ${error.reason}. ` +
          "Fix it or revert it with git in the home.",
      );
    }
  }

  const pathOf = (day: Day): string => `todo/${day}.md`;

  function save(file: DayFile, verb: string, items: Item[], also: string[] = []): void {
    const numbers = items.map((item) => item.number).join(", ");
    const message = `todo: ${verb} ${numbers}`.trimEnd();
    home.write(pathOf(file.day), writeDayFile(file), message, also);
  }

  /** The to-do as of today. It writes nothing. */
  function read(): DayFile {
    const file = latest();
    const { zone } = home.settings;
    const day = today();
    if (!file) return { day, zone, next: 1, items: [] };
    return trusted() && day > file.day ? carryTo(file, day, zone) : file;
  }

  /**
   * Writes today's file when the latest one is an earlier day's, one file however many days were
   * missed. A home with no day file gets none, so that the import can still fill it.
   */
  function endDay(): boolean {
    const file = latest();
    const day = today();
    if (!file || !trusted() || day <= file.day) return false;
    const next = carryTo(file, day, home.settings.zone);
    const carried = next.items.filter((item) => item.state === "open");
    // A hand edit of the day that is ending would otherwise stay uncommitted until the next start.
    save(next, "carry", carried, [pathOf(file.day)]);
    return true;
  }

  // Ends the day if it is due, then edits today's items and saves what changed.
  function edit(verb: string, change: (file: DayFile) => Item[]): Item[] {
    endDay();
    const file = { ...read(), zone: home.settings.zone };
    const changed = change(file);
    if (changed.length > 0) save(file, verb, changed);
    return changed;
  }

  function editNumbers(
    verb: string,
    numbers: number[],
    states: ItemState[],
    apply: (item: Item, day: Day) => Item,
  ): Change {
    const skipped: number[] = [];
    const changed = edit(verb, (file) =>
      [...new Set(numbers)].flatMap((number) => {
        const at = file.items.findIndex((i) => i.number === number && states.includes(i.state));
        const item = file.items[at];
        if (!item) {
          skipped.push(number);
          return [];
        }
        const next = apply(item, file.day);
        // An item that changes state goes to the end of its new section.
        if (next.state === item.state) file.items[at] = next;
        else file.items.push(...file.items.splice(at, 1).map(() => next));
        return [next];
      }),
    );
    return { changed, skipped };
  }

  return {
    read,
    endDay,

    /** An earlier day's record, or nothing when it is gone or cannot be read. */
    readDay(day: Day): DayFile | undefined {
      if (!dayFiles().includes(`${day}.md`)) return undefined;
      try {
        return parseDayFile(home.read(pathOf(day)));
      } catch (error) {
        if (!(error instanceof DayFileError)) throw error;
        return undefined;
      }
    },

    add(texts: string[]): Item[] {
      // A file that does not parse is what to say first: until it is mended, nothing can be added.
      latest();
      const cleaned = texts.map(cleanText);
      return edit("add", (file) =>
        cleaned.map((text) => {
          const item: Item = { number: file.next, text, state: "open", since: file.day };
          file.next += 1;
          file.items.push(item);
          return item;
        }),
      );
    },

    done(numbers: number[]): Change {
      return editNumbers("done", numbers, LIVE, (item, day) => ({
        ...carriedFields(item),
        state: "done",
        done: day,
      }));
    },

    drop(numbers: number[]): Change {
      return editNumbers("drop", numbers, LIVE, (item, day) => ({
        ...carriedFields(item),
        state: "dropped",
        dropped: day,
      }));
    },

    keep(numbers: number[]): Change {
      return editNumbers("keep", numbers, ["open"], (item, day) => ({ ...item, kept: day }));
    },

    /** Fills a home that has no day file from the list the assistant kept by hand. */
    import(content: string): Imported {
      if (latest()) {
        throw new Refusal("The home already has a day file, so nothing was imported.");
      }
      const imported = parseHandKept(content, today());
      edit("import", (file) => {
        file.items = imported.items;
        file.next = imported.items.length + 1;
        return imported.items;
      });
      return imported;
    },

    /** Puts an item away until a day after today, written in any way `parseDate` reads. */
    date(number: number, written: string): Change {
      const until = parseDate(written, read().day);
      return editNumbers("date", [number], LIVE, (item) => ({
        ...carriedFields(item),
        state: "dated",
        until,
      }));
    },
  };
}
