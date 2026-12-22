import { describe, expect, it } from "vitest";
import { openHome } from "../../src/home/home.ts";
import { parseDayFile } from "../../src/todo/format.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { type FakeClock, fakeClock } from "../support/clock.ts";
import { BUMBO, commits, freshHome, git, read } from "../support/home.ts";

// Noon on Friday the 18th in Taipei.
const NOON = "2026-12-18T04:00:00Z";

function todoAt(now: string = NOON): {
  home: string;
  clock: FakeClock;
  todo: ReturnType<typeof openTodo>;
} {
  const home = freshHome();
  const clock = fakeClock(now);
  return { home, clock, todo: openTodo(openHome(home), clock.now) };
}

describe("adding", () => {
  it("writes today's file and commits it", () => {
    const { home, todo } = todoAt();

    const added = todo.add(["Oil the gate", "order: Birdseed"]);

    expect(added.map((item) => [item.number, item.text])).toEqual([
      [1, "Oil the gate"],
      [2, "order: Birdseed"],
    ]);
    expect(read(home, "todo/2026-12-18.md")).toBe(`# To-do: Fri 2026-12-18

Day: 2026-12-18
Zone: Asia/Taipei
Next: 3

## Open

- [ ] 1. Oil the gate · since 2026-12-18
- [ ] 2. order: Birdseed · since 2026-12-18

## Dated

## Done

## Dropped
`);
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: add 1, 2`);
    expect(git(home, "status", "--porcelain")).toBe("");
  });

  it.each([
    ["Tea · green", "Tea - green"],
    ["Tea ·", "Tea -"],
    ["· tea · · milk", "- tea - - milk"],
    ["  Tea\n  and\tmilk ", "Tea and milk"],
    ["12·5 mm bit", "12·5 mm bit"],
  ])("stores %j as %j, on one line", (typed, stored) => {
    const { home, todo } = todoAt();

    todo.add([typed]);

    expect(parseDayFile(read(home, "todo/2026-12-18.md")).items[0]?.text).toBe(stored);
  });

  it("takes a text of 200 characters", () => {
    const { todo } = todoAt();

    expect(todo.add(["🧹".repeat(200)])).toHaveLength(1);
  });

  it.each([
    ["x".repeat(201), "An item is at most 200 characters."],
    [" \n ", "An item needs a text."],
  ])("refuses the whole list when one text will not do", (text, reason) => {
    const { home, todo } = todoAt();

    expect(() => todo.add(["Oil the gate", text])).toThrow(reason);
    expect(todo.read().items).toEqual([]);
    expect(commits(home)).toEqual([`${BUMBO}: home: create`]);
  });
});

describe("changing items", () => {
  it("ticks open and dated items, and says which numbers it left", () => {
    const { home, todo } = todoAt();
    todo.add(["Oil the gate", "Email the choir", "Glue"]);
    todo.date(2, "2026-12-27");

    const change = todo.done([2, 1, 9, 1]);

    expect(change.changed.map((item) => item.number)).toEqual([2, 1]);
    expect(change.skipped).toEqual([9]);
    expect(read(home, "todo/2026-12-18.md")).toContain(`## Dated

## Done

- [x] 2. Email the choir · since 2026-12-18 · done 2026-12-18
- [x] 1. Oil the gate · since 2026-12-18 · done 2026-12-18

## Dropped
`);
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: done 2, 1`);
  });

  it("drops an item", () => {
    const { home, todo } = todoAt();
    todo.add(["Oil the gate", "Glue"]);

    todo.drop([2]);

    expect(read(home, "todo/2026-12-18.md")).toContain(
      "## Dropped\n\n- [-] 2. Glue · since 2026-12-18 · dropped 2026-12-18\n",
    );
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: drop 2`);
  });

  it("keeps an open item where it is in the list", () => {
    const { home, todo } = todoAt();
    todo.add(["Oil the gate", "Glue"]);

    todo.keep([1]);

    expect(read(home, "todo/2026-12-18.md")).toContain(
      "## Open\n\n- [ ] 1. Oil the gate · since 2026-12-18 · kept 2026-12-18\n- [ ] 2. Glue",
    );
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: keep 1`);
  });

  it("changes nothing for a closed item, and keeps only an open one", () => {
    const { home, todo } = todoAt();
    todo.add(["Oil the gate", "Email the choir"]);
    todo.done([1]);
    todo.date(2, "tomorrow");
    const before = commits(home);

    expect(todo.done([1])).toEqual({ changed: [], skipped: [1] });
    expect(todo.drop([1])).toEqual({ changed: [], skipped: [1] });
    expect(todo.date(1, "tomorrow")).toEqual({ changed: [], skipped: [1] });
    expect(todo.keep([1, 2])).toEqual({ changed: [], skipped: [1, 2] });
    expect(commits(home)).toEqual(before);
  });
});
