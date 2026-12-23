import { describe, expect, it } from "vitest";
import { openHome } from "../../src/home/home.ts";
import { threeDayItems } from "../../src/todo/rules.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { fakeClock } from "../support/clock.ts";
import { BUMBO, commits, freshHome, read, write } from "../support/home.ts";

// Noon in Taipei on a day of December 2026.
const noon = (day: number) => `2026-12-${day}T04:00:00Z`;

function todoOn(day: number) {
  const home = freshHome();
  const clock = fakeClock(noon(day));
  const handle = openHome(home);
  return { home, clock, todo: openTodo(handle, clock.now), list: () => handle.list("todo") };
}

describe("the day end", () => {
  it("carries open items into the new day's file and leaves closed ones behind", () => {
    const { home, clock, todo } = todoOn(18);
    todo.add(["Oil the gate", "Email the choir", "Glue"]);
    todo.done([2]);
    todo.drop([3]);
    const yesterday = read(home, "todo/2026-12-18.md");

    clock.set(noon(19));

    expect(todo.endDay()).toBe(true);
    expect(read(home, "todo/2026-12-19.md")).toBe(`# To-do: Sat 2026-12-19

Day: 2026-12-19
Zone: Asia/Taipei
Next: 4

## Open

- [ ] 1. Oil the gate · since 2026-12-18

## Dated

## Done

## Dropped
`);
    expect(read(home, "todo/2026-12-18.md")).toBe(yesterday);
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: carry 1`);
  });

  it("brings a dated item back on its day, kept that day", () => {
    const { home, clock, todo } = todoOn(18);
    todo.add(["Email the choir"]);
    todo.date(1, "2026-12-20");

    clock.set(noon(19));
    todo.endDay();
    expect(read(home, "todo/2026-12-19.md")).toContain(
      "## Dated\n\n- [>] 1. Email the choir · since 2026-12-18 · until 2026-12-20\n",
    );

    clock.set(noon(20));
    todo.endDay();
    expect(read(home, "todo/2026-12-20.md")).toContain(
      "## Open\n\n- [ ] 1. Email the choir · since 2026-12-18 · kept 2026-12-20\n\n## Dated\n\n",
    );
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: carry 1`);
  });

  it("writes one new file however many days were missed", () => {
    const { home, clock, todo, list } = todoOn(18);
    todo.add(["Oil the gate", "Email the choir"]);
    todo.date(2, "2026-12-19");

    clock.set(noon(22));

    expect(todo.endDay()).toBe(true);
    expect(todo.endDay()).toBe(false);
    expect(list()).toEqual(["2026-12-18.md", "2026-12-22.md"]);
    expect(read(home, "todo/2026-12-22.md")).toContain(
      "- [ ] 1. Oil the gate · since 2026-12-18\n- [ ] 2. Email the choir · since 2026-12-18 · kept 2026-12-22\n",
    );
  });

  it("writes the new day's file even when nothing is carried", () => {
    const { home, clock, todo, list } = todoOn(18);
    todo.add(["Oil the gate"]);
    todo.done([1]);

    clock.set(noon(19));
    todo.endDay();

    expect(list()).toEqual(["2026-12-18.md", "2026-12-19.md"]);
    expect(commits(home)[0]).toBe(`${BUMBO}: todo: carry`);
    expect(todo.add(["Glue"])[0]?.number).toBe(2);
  });

  it("does nothing in a home with no day file", () => {
    const { todo, list } = todoOn(18);

    expect(todo.endDay()).toBe(false);
    expect(list()).toEqual([]);
  });

  it("shows today without writing it", () => {
    const { clock, todo, list } = todoOn(18);
    todo.add(["Oil the gate"]);

    clock.set(noon(19));

    expect(todo.read()).toMatchObject({ day: "2026-12-19", items: [{ number: 1 }] });
    expect(list()).toEqual(["2026-12-18.md"]);
  });

  it("ends the day before a change that comes after it", () => {
    const { home, clock, todo } = todoOn(18);
    todo.add(["Oil the gate"]);
    const yesterday = read(home, "todo/2026-12-18.md");

    clock.set(noon(19));
    todo.done([1]);

    expect(read(home, "todo/2026-12-18.md")).toBe(yesterday);
    expect(read(home, "todo/2026-12-19.md")).toContain("· done 2026-12-19\n");
    expect(commits(home).slice(0, 2)).toEqual([
      `${BUMBO}: todo: done 1`,
      `${BUMBO}: todo: carry 1`,
    ]);
  });

  it("keeps the day when a zone switch would send it back", () => {
    const home = freshHome();
    // 02:00 on the 19th in Taipei, which is still the 18th in Vancouver.
    const clock = fakeClock("2026-12-18T18:00:00Z");
    openTodo(openHome(home), clock.now).add(["Oil the gate"]);
    write(home, "settings/bumbo.json", '{ "zone": "America/Vancouver" }\n');
    const handle = openHome(home);
    const todo = openTodo(handle, clock.now);

    expect(todo.endDay()).toBe(false);
    expect(todo.read().day).toBe("2026-12-19");
    todo.add(["Glue"]);

    expect(handle.list("todo")).toEqual(["2026-12-19.md"]);
    expect(read(home, "todo/2026-12-19.md")).toContain("Zone: America/Vancouver\n");
    expect(() => todo.date(1, "2026-12-19")).toThrow("Pick a day after today.");
  });
});

describe("the three-day rule", () => {
  const due = (todo: ReturnType<typeof todoOn>["todo"]) =>
    threeDayItems(todo.read()).map((item) => item.number);

  it("asks about an item two days after it was added, and two days after it was kept", () => {
    const { clock, todo } = todoOn(13);
    todo.add(["Oil the gate"]);

    clock.set(noon(14));
    expect(due(todo)).toEqual([]);
    clock.set(noon(15));
    expect(due(todo)).toEqual([1]);

    todo.keep([1]);
    expect(due(todo)).toEqual([]);
    clock.set(noon(16));
    expect(due(todo)).toEqual([]);
    clock.set(noon(17));
    expect(due(todo)).toEqual([1]);
  });

  it("counts from the later of since and kept, as a hand edit may leave them", () => {
    const { home, todo } = todoOn(18);
    todo.add(["Oil the gate"]);
    const file = "todo/2026-12-18.md";
    write(
      home,
      file,
      read(home, file).replace("since 2026-12-18", "since 2026-12-17 · kept 2026-12-10"),
    );

    expect(due(todo)).toEqual([]);
  });

  it("asks about open items only", () => {
    const { clock, todo } = todoOn(13);
    todo.add(["Oil the gate", "Email the choir", "Glue", "Tea"]);
    todo.done([1]);
    todo.drop([2]);
    todo.date(3, "2026-12-30");

    clock.set(noon(15));

    expect(due(todo)).toEqual([4]);
  });
});
