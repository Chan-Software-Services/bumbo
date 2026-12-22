import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { fakeClock } from "../support/clock.ts";
import { BUMBO, commits, freshHome, git, read, write } from "../support/home.ts";

const NOON = "2026-12-18T04:00:00Z";
const FILE = "todo/2026-12-18.md";

const support = (name: string) => fileURLToPath(new URL(`../support/${name}`, import.meta.url));

function homeWithVacuum() {
  const home = freshHome();
  const clock = fakeClock(NOON);
  const todo = openTodo(openHome(home), clock.now);
  todo.add(["Oil the gate"]);
  return { home, clock, todo };
}

describe("a write that is killed before its rename", () => {
  it("leaves the old file whole, and the next start commits nothing", () => {
    const { home } = homeWithVacuum();
    const before = read(home, FILE);
    const history = commits(home);

    const child = spawnSync(
      process.execPath,
      ["--import", support("kill-at-rename.ts"), support("add-item.ts"), home, NOON, "Glue"],
      { encoding: "utf8" },
    );

    expect(child.stderr).toBe("");
    expect(child.signal).toBe("SIGKILL");
    expect(read(home, FILE)).toBe(before);
    expect(readdirSync(join(home, "todo")).sort()).toEqual([`.2026-12-18.md.tmp`, "2026-12-18.md"]);
    expect(read(home, "todo/.2026-12-18.md.tmp")).toContain("- [ ] 2. Glue");

    const todo = openTodo(openHome(home), fakeClock(NOON).now);
    expect(commits(home)).toEqual(history);
    todo.add(["Tea"]);
    expect(read(home, FILE)).toContain("- [ ] 2. Tea");
    expect(git(home, "status", "--porcelain")).toBe("");
  });
});

describe("a hand edit of the day file", () => {
  it("is honoured when it parses", () => {
    const { home, todo } = homeWithVacuum();
    write(home, FILE, read(home, FILE).replace("Oil the gate", "Oil the gate hinge"));

    todo.add(["Glue"]);

    expect(read(home, FILE)).toContain("- [ ] 1. Oil the gate hinge · since 2026-12-18\n");
  });

  it("to yesterday's file is committed with the day end", () => {
    const { home, clock, todo } = homeWithVacuum();
    write(home, FILE, read(home, FILE).replace("Oil the gate", "Oil the gate hinge"));
    clock.set("2026-12-19T04:00:00Z");

    todo.endDay();

    expect(git(home, "status", "--porcelain")).toBe("");
    expect(git(home, "show", `HEAD:${FILE}`)).toContain("Oil the gate hinge");
  });

  const refusal =
    "I can't read todo/2026-12-18.md line 9: " +
    'this is not an item: "- [ ] <number>. <text> · since YYYY-MM-DD". ' +
    "Fix it or revert it with git in the home.";

  it.each([
    ["add", (todo: ReturnType<typeof openTodo>) => todo.add(["Glue"])],
    ["an add of nothing", (todo: ReturnType<typeof openTodo>) => todo.add([" "])],
    ["done", (todo: ReturnType<typeof openTodo>) => todo.done([1])],
    ["drop", (todo: ReturnType<typeof openTodo>) => todo.drop([1])],
    ["keep", (todo: ReturnType<typeof openTodo>) => todo.keep([1])],
    ["date", (todo: ReturnType<typeof openTodo>) => todo.date(1, "tomorrow")],
    ["the day end", (todo: ReturnType<typeof openTodo>) => todo.endDay()],
    ["reading", (todo: ReturnType<typeof openTodo>) => todo.read()],
  ])("that breaks a line refuses %s, naming the file and the line", (_, attempt) => {
    const { home, clock, todo } = homeWithVacuum();
    write(home, FILE, read(home, FILE).replace("- [ ] 1. Oil the gate", "- [ ] Oil the gate"));
    const broken = read(home, FILE);
    clock.set("2026-12-19T04:00:00Z");

    expect(() => attempt(todo)).toThrow(refusal);
    expect(read(home, FILE)).toBe(broken);
    expect(readdirSync(join(home, "todo"))).toEqual(["2026-12-18.md"]);
  });

  it("is committed at the next start, and still refuses", () => {
    const { home } = homeWithVacuum();
    write(home, FILE, read(home, FILE).replace("- [ ] 1. Oil the gate", "- [ ] Oil the gate"));

    const todo = openTodo(openHome(home), fakeClock(NOON).now);

    expect(commits(home)[0]).toBe(`${BUMBO}: recover: uncommitted change found at start`);
    expect(() => todo.add(["Glue"])).toThrow(refusal);
  });

  it("works again once it is reverted", () => {
    const { home, todo } = homeWithVacuum();
    write(home, FILE, "not a day file\n");
    expect(() => todo.add(["Glue"])).toThrow("I can't read todo/2026-12-18.md line 1: ");

    git(home, "checkout", "-q", "--", FILE);
    todo.add(["Glue"]);

    expect(read(home, FILE)).toContain("- [ ] 2. Glue");
  });

  it("refuses a file whose day is not its name's", () => {
    const { home, todo } = homeWithVacuum();
    write(home, "todo/2026-12-19.md", read(home, FILE));

    expect(() => todo.add(["Glue"])).toThrow(
      "I can't read todo/2026-12-19.md line 3: the day is not the file's name.",
    );
  });
});

describe("a commit that fails", () => {
  const failed = "The home's git commit failed, so nothing was written";

  // The first lock stops git from staging, the second from committing what it staged.
  it.each([".git/index.lock", ".git/refs/heads/main.lock"])(
    "leaves the list as it was under %s",
    (lock) => {
      const { home, todo } = homeWithVacuum();
      const before = read(home, FILE);
      write(home, lock, "");

      expect(() => todo.add(["Glue"])).toThrow(failed);
      expect(() => todo.add(["Glue"])).toThrow(failed);
      expect(read(home, FILE)).toBe(before);

      rmSync(join(home, lock));
      expect(git(home, "status", "--porcelain")).toBe("");
      todo.add(["Tea"]);
      expect(read(home, FILE)).toContain("- [ ] 2. Tea");
    },
  );

  it("leaves no new day file at the day end", () => {
    const { home, clock, todo } = homeWithVacuum();
    write(home, ".git/refs/heads/main.lock", "");
    clock.set("2026-12-19T04:00:00Z");

    expect(() => todo.endDay()).toThrow(failed);
    expect(readdirSync(join(home, "todo"))).toEqual(["2026-12-18.md"]);
    rmSync(join(home, ".git/refs/heads/main.lock"));
    expect(git(home, "status", "--porcelain")).toBe("");
  });

  it.each([".git/index.lock", ".git/HEAD.lock", ".git/refs/heads/main.lock"])(
    "for a %s that a killed git left works again after the next start",
    (lock) => {
      const { home } = homeWithVacuum();
      write(home, lock, "");
      write(home, "SOUL.md", "Edited while Bumbo was down.\n");

      const todo = openTodo(openHome(home), fakeClock(NOON).now);
      todo.add(["Glue"]);

      expect(commits(home).slice(0, 2)).toEqual([
        `${BUMBO}: todo: add 2`,
        `${BUMBO}: recover: uncommitted change found at start`,
      ]);
      expect(git(home, "status", "--porcelain")).toBe("");
    },
  );
});
