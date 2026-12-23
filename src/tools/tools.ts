// What a model session can do: read and change the to-do, and read where things stand.
import { z } from "zod";
import { changedWords, type Verb } from "../brief/receipt.ts";
import type { Board } from "../engine/board.ts";
import type { Home } from "../home/home.ts";
import type { Item } from "../todo/format.ts";
import type { Change, Todo } from "../todo/todo.ts";
import type { Part, Tool } from "./server.ts";

export interface ToolDeps {
  home: Home;
  todo: Todo;
  board: Pick<Board, "refresh" | "waitingCards">;
  /** Told each item a tool has changed, in the receipt's words. */
  changed(words: string[]): void;
  /** What the last self-check came to, in one line. */
  lastSelfCheck(): string;
}

const code = (text: string): Part => ({ origin: "code", text });

function stateOf(item: Item): string {
  switch (item.state) {
    case "open":
      return `open since ${item.since}`;
    case "dated":
      return `put away until ${item.until}`;
    default:
      return item.state;
  }
}

/** A text that holds an item's words, which are Daniel's. */
const daniels = (text: string): Part => ({ origin: "daniel", text });

const listed = (item: Item): Part => daniels(`${item.number}. ${item.text} (${stateOf(item)})`);

const numbers = { numbers: z.array(z.int().positive()).min(1) };

export function bumboTools({ home, todo, board, changed, lastSelfCheck }: ToolDeps): Tool[] {
  async function report(verb: Verb, { changed: items, skipped }: Change): Promise<Part[]> {
    const words = items.map((item) => changedWords(verb, item));
    changed(words);
    // The change is made whether or not Discord takes the edit, which is made good later.
    await board.refresh().catch((error: Error) => {
      console.error(`Could not show a change: ${error.message}`);
    });
    return [
      ...words.map(daniels),
      ...skipped.map((number) => code(`Nothing open under ${number}.`)),
    ];
  }

  const onNumbers = (
    name: string,
    description: string,
    verb: Verb,
    change: (chosen: number[]) => Change,
  ): Tool => ({
    name,
    description,
    input: numbers,
    run: (args) => report(verb, change(args.numbers as number[])),
  });

  function status(): Part[] {
    const { day, items } = todo.read();
    const open = items.filter((item) => item.state === "open");
    const [oldest] = open.toSorted(
      (one, other) => one.since.localeCompare(other.since) || one.number - other.number,
    );
    return [
      code(`Day: ${day}`),
      code(`Open items: ${open.length}`),
      ...(oldest ? [code("The oldest open item:"), listed(oldest)] : []),
      code(`Open cards: ${board.waitingCards(day)}`),
      code(lastSelfCheck()),
    ];
  }

  return [
    {
      name: "todo_list",
      description: "The to-do of today, each item with its number and its state.",
      input: {},
      run: () => {
        const { day, items } = todo.read();
        return [code(`The to-do of ${day}, ${items.length} items.`), ...items.map(listed)];
      },
    },
    {
      name: "todo_add",
      description: "Add items that Daniel asked for to the to-do.",
      input: { texts: z.array(z.string()).min(1).max(20) },
      run: (args) => report("Added", { changed: todo.add(args.texts as string[]), skipped: [] }),
    },
    onNumbers("todo_done", "Mark items done.", "Done", (chosen) => todo.done(chosen)),
    onNumbers("todo_drop", "Drop items that will not be done.", "Dropped", (chosen) =>
      todo.drop(chosen),
    ),
    onNumbers("todo_keep", "Keep open items that Daniel was asked about.", "Kept", (chosen) =>
      todo.keep(chosen),
    ),
    {
      name: "todo_date",
      description: "Put an item away until a day after today.",
      input: { number: z.int().positive(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) },
      run: (args) => report("Dated", todo.date(args.number as number, args.day as string)),
    },
    {
      name: "home_index",
      description: "The index of Bumbo's home: each area and what it holds.",
      input: {},
      run: () => [code(home.read("INDEX.md"))],
    },
    {
      name: "status",
      description:
        "Where things stand: the day, the open items, the cards and the last self-check.",
      input: {},
      run: status,
    },
  ];
}
