import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { fakeClock } from "../support/clock.ts";
import { BUMBO, commits, freshHome, read, write } from "../support/home.ts";

const HAND_KEPT = readFileSync(new URL("../fixtures/hand-kept-today.md", import.meta.url), "utf8");

function emptyTodo() {
  const home = freshHome();
  const todo = openTodo(openHome(home), fakeClock("2026-12-18T04:00:00Z").now);
  return { home, todo };
}

describe("importing the hand-kept list", () => {
  it("writes its open items as today's file, numbered in file order", () => {
    const { home, todo } = emptyTodo();

    const imported = todo.import(HAND_KEPT);

    expect(read(home, "todo/2026-12-18.md")).toBe(`# To-do: Fri 2026-12-18

Day: 2026-12-18
Zone: Asia/Taipei
Next: 8

## Open

- [ ] 1. Water the fern · since 2026-12-18
- [ ] 2. Email the choir · since 2026-12-14
- [ ] 3. Renew the library card · since 2026-12-15 · kept 2026-12-18
- [ ] 4. Sharpen the skates · since 2025-12-28
- [ ] 5. order: Birdseed · since 2026-12-18
- [ ] 6. order: Light bulbs - warm ones (E27) · since 2026-12-18
- [ ] 7. errands: Return the parcel · since 2026-12-18

## Dated

## Done

## Dropped
`);
    expect(imported.items).toEqual(todo.read().items);
    expect(imported.skipped).toEqual(["the hallway takes two"]);
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: import 1, 2, 3, 4, 5, 6, 7`);
  });

  it("reads a carried note that holds parentheses", () => {
    const { todo } = emptyTodo();

    const { items } = todo.import(
      "## Open\n\n1. Glue (carried over since Mon 12-14, kept (again))\n",
    );

    expect(items).toEqual([
      { number: 1, text: "Glue", state: "open", since: "2026-12-14", kept: "2026-12-18" },
    ]);
  });

  it("refuses a home that already has a day file", () => {
    const { home, todo } = emptyTodo();
    todo.add(["Glue"]);
    const before = read(home, "todo/2026-12-18.md");

    expect(() => todo.import(HAND_KEPT)).toThrow(
      "The home already has a day file, so nothing was imported.",
    );
    expect(read(home, "todo/2026-12-18.md")).toBe(before);
  });

  it("refuses a home whose day file cannot be read", () => {
    const { home, todo } = emptyTodo();
    write(home, "todo/2026-12-01.md", "scribbles\n");

    expect(() => todo.import(HAND_KEPT)).toThrow("I can't read todo/2026-12-01.md line 1: ");
  });

  it.each([
    ["no Open section", "## Done\n\n1. Oil the gate\n", 'There is no "## Open" section to import.'],
    ["nothing numbered", "## Open\n\nsoon\n", 'There is no numbered line under "## Open".'],
    [
      "a day that does not exist",
      "## Open\n\n1. Oil the gate (carried over since Mon 02-30)\n",
      'Line 3: "02-30" is not a day.',
    ],
    [
      "a text over 200 characters",
      `## Open\n\n1. Oil the gate\n2. ${"x".repeat(201)}\n`,
      "Line 4: An item is at most 200 characters.",
    ],
  ])("writes nothing for a file with %s", (_name, content, reason) => {
    const { home, todo } = emptyTodo();

    expect(() => todo.import(content)).toThrow(reason);
    expect(commits(home)).toEqual([`${BUMBO}: home: create`]);
  });
});
