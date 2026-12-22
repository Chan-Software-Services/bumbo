import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { commits, freshHome, git, read, testClock, write } from "../support/home.ts";

const BUMBO = "Bumbo <bumbo@localhost>";
const NOON = "2026-12-18T04:00:00Z";
const FILE = "todo/2026-12-18.md";

const support = (name: string) => fileURLToPath(new URL(`../support/${name}`, import.meta.url));

function homeWithVacuum() {
  const home = freshHome();
  const clock = testClock(NOON);
  const todo = openTodo(openHome(home), clock.now);
  todo.add(["Vacuum"]);
  return { home, clock, todo };
}

describe("a write that is killed before its rename", () => {
  it("leaves the old file whole, and the next start commits nothing", () => {
    const { home } = homeWithVacuum();
    const before = read(home, FILE);
    const history = commits(home);

    const child = spawnSync(
      process.execPath,
      ["--import", support("kill-at-rename.ts"), support("add-item.ts"), home, NOON, "Rice"],
      { encoding: "utf8" },
    );

    expect(child.stderr).toBe("");
    expect(child.signal).toBe("SIGKILL");
    expect(read(home, FILE)).toBe(before);
    expect(readdirSync(join(home, "todo")).sort()).toEqual([`.2026-12-18.md.tmp`, "2026-12-18.md"]);
    expect(read(home, "todo/.2026-12-18.md.tmp")).toContain("- [ ] 2. Rice");

    const todo = openTodo(openHome(home), testClock(NOON).now);
    expect(commits(home)).toEqual(history);
    todo.add(["Tea"]);
    expect(read(home, FILE)).toContain("- [ ] 2. Tea");
    expect(git(home, "status", "--porcelain")).toBe("");
  });
});

describe("a hand edit of the day file", () => {
  it("is honoured when it parses", () => {
    const { home, todo } = homeWithVacuum();
    write(home, FILE, read(home, FILE).replace("Vacuum", "Vacuum the stairs"));

    todo.add(["Rice"]);

    expect(read(home, FILE)).toContain("- [ ] 1. Vacuum the stairs · since 2026-12-18\n");
  });

  const refusal =
    "I can't read todo/2026-12-18.md line 9: " +
    'this is not an item: "- [ ] <number>. <text> · since YYYY-MM-DD". ' +
    "Fix it or revert it with git in the home.";

  it.each([
    ["add", (todo: ReturnType<typeof openTodo>) => todo.add(["Rice"])],
    ["done", (todo: ReturnType<typeof openTodo>) => todo.done([1])],
    ["drop", (todo: ReturnType<typeof openTodo>) => todo.drop([1])],
    ["keep", (todo: ReturnType<typeof openTodo>) => todo.keep([1])],
    ["date", (todo: ReturnType<typeof openTodo>) => todo.date(1, "tomorrow")],
    ["the day end", (todo: ReturnType<typeof openTodo>) => todo.endDay()],
    ["reading", (todo: ReturnType<typeof openTodo>) => todo.read()],
  ])("that breaks a line refuses %s, naming the file and the line", (_, attempt) => {
    const { home, clock, todo } = homeWithVacuum();
    write(home, FILE, read(home, FILE).replace("- [ ] 1. Vacuum", "- [ ] Vacuum"));
    const broken = read(home, FILE);
    clock.set("2026-12-19T04:00:00Z");

    expect(() => attempt(todo)).toThrow(refusal);
    expect(read(home, FILE)).toBe(broken);
    expect(readdirSync(join(home, "todo"))).toEqual(["2026-12-18.md"]);
  });

  it("is committed at the next start, and still refuses", () => {
    const { home } = homeWithVacuum();
    write(home, FILE, read(home, FILE).replace("- [ ] 1. Vacuum", "- [ ] Vacuum"));

    const todo = openTodo(openHome(home), testClock(NOON).now);

    expect(commits(home)[0]).toBe(`${BUMBO}: recover: uncommitted change found at start`);
    expect(() => todo.add(["Rice"])).toThrow(refusal);
  });

  it("works again once it is reverted", () => {
    const { home, todo } = homeWithVacuum();
    write(home, FILE, "not a day file\n");
    expect(() => todo.add(["Rice"])).toThrow("I can't read todo/2026-12-18.md line 1: ");

    git(home, "checkout", "-q", "--", FILE);
    todo.add(["Rice"]);

    expect(read(home, FILE)).toContain("- [ ] 2. Rice");
  });

  it("refuses a file whose day is not its name's", () => {
    const { home, todo } = homeWithVacuum();
    write(home, "todo/2026-12-19.md", read(home, FILE));

    expect(() => todo.add(["Rice"])).toThrow(
      "I can't read todo/2026-12-19.md line 3: the day is not the file's name.",
    );
  });
});
