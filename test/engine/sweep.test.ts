import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { activity, addAt, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home } from "../support/daniel.ts";
import { freshHome, read, write } from "../support/home.ts";

// Every time is Taipei's, the home's zone.
const at = (day: number, time: string) => `2026-12-${day}T${time}+08:00`;

const dayFiles = (home: string) => readdirSync(join(home, "todo")).sort();

const NOTHING = "**Fri 18 Dec** · Nothing on your list.";

const firstLines = (messages: { text: string }[]) => texts(messages).map((t) => t.split("\n")[0]);

/** A home whose latest day file is the given day's. */
function homeWithItemsOn(day: number): string {
  const home = freshHome();
  addAt(home, at(day, "12:00"), ["Glue"]);
  return home;
}

describe("the sweep", () => {
  it("writes one day file and posts one brief a day", async () => {
    const home = homeWithItemsOn(17);
    const clock = fakeClock(at(18, "07:00"));
    const { door } = await start(home, clock);

    await clock.advanceTo(at(18, "07:59"));
    expect(door.posts("brief")).toEqual([]);
    await clock.advanceTo(at(18, "08:00"));
    expect(firstLines(door.posts("brief"))).toEqual(["**Fri 18 Dec** · Asia/Taipei"]);
    await clock.advanceTo(at(18, "23:59"));
    expect(dayFiles(home)).toEqual(["2026-12-17.md", "2026-12-18.md"]);
    await clock.advanceTo(at(19, "00:01"));
    expect(dayFiles(home)).toEqual(["2026-12-17.md", "2026-12-18.md", "2026-12-19.md"]);
    await clock.advanceTo(at(20, "09:00"));

    expect(dayFiles(home)).toEqual([
      "2026-12-17.md",
      "2026-12-18.md",
      "2026-12-19.md",
      "2026-12-20.md",
    ]);
    expect(firstLines(door.posts("brief"))).toEqual([
      "**Fri 18 Dec** · Asia/Taipei",
      "**Sat 19 Dec** · Asia/Taipei",
      "**Sun 20 Dec** · Asia/Taipei",
    ]);
  });

  it("writes one day file and posts one brief a day across a clock change", async () => {
    const dir = freshHome({ zone: "America/Los_Angeles" });
    addAt(dir, "2027-03-12T12:00-08:00", ["Glue"]);
    const clock = fakeClock("2027-03-13T07:00-08:00");
    const { door } = await start(dir, clock);
    const briefs = () => door.posts("brief").length;

    // The clocks go from UTC-8 to UTC-7 in the night of 2027-03-14.
    for (const [day, offset] of [
      ["13", "-08:00"],
      ["14", "-07:00"],
      ["15", "-07:00"],
    ]) {
      const before = briefs();
      await clock.advanceTo(`2027-03-${day}T07:59${offset}`);
      expect(briefs()).toBe(before);
      await clock.advanceTo(`2027-03-${day}T08:00${offset}`);
      expect(briefs()).toBe(before + 1);
    }

    expect(firstLines(door.posts("brief"))).toEqual([
      "**Sat 13 Mar** · America/Los_Angeles",
      "**Sun 14 Mar** · America/Los_Angeles",
      "**Mon 15 Mar** · America/Los_Angeles",
    ]);
    expect(dayFiles(dir)).toEqual([
      "2027-03-12.md",
      "2027-03-13.md",
      "2027-03-14.md",
      "2027-03-15.md",
    ]);
  });

  it("posts once however often it runs at 08:00", async () => {
    const home = homeWithItemsOn(17);
    const clock = fakeClock(at(18, "08:00"));
    const { bumbo, door } = await start(home, clock);

    await clock.advance(60_000);
    await bumbo.close();
    await start(home, clock, { door });

    expect(door.posts("brief")).toHaveLength(1);
  });

  it("writes one day file and one late brief at a start two days on", async () => {
    const home = homeWithItemsOn(16);

    const { door } = await start(home, fakeClock(at(18, "13:00")));

    expect(dayFiles(home)).toEqual(["2026-12-16.md", "2026-12-18.md"]);
    expect(texts(door.posts("brief"))).toEqual([
      [
        "**Fri 18 Dec** · Asia/Taipei",
        "(late: Bumbo was down at 08:00)",
        "**To-do** (1 open)",
        "1. Glue · since Wed 16 Dec",
        "**Needs you**: 1 card in #needs-you",
      ].join("\n"),
    ]);
  });

  it("calls a brief posted at noon not yet late", async () => {
    const { door } = await start(freshHome(), fakeClock(at(18, "12:00")));

    expect(texts(door.posts("brief"))).toEqual([NOTHING]);
  });

  it("says only that a brief is late when Discord was down at its time", async () => {
    const clock = fakeClock(at(18, "07:59"));
    const { door } = await start(freshHome(), clock);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const post = door.post;
    door.post = (channel, message) => {
      if (channel === "brief") door.failNext(1);
      return post(channel, message);
    };

    await clock.advanceTo(at(18, "12:00"));
    door.post = post;
    await clock.advance(60_000);

    expect(texts(door.posts("brief"))).toEqual([`${NOTHING}\n(late)`]);
    error.mockRestore();
  });

  it("says only that a brief is late when a zone switch makes it so", async () => {
    const clock = fakeClock(at(18, "02:00"));
    const { door } = await start(home(), clock);

    // 12:00 in Auckland, where this start was at 07:00.
    await clock.advanceTo(at(18, "07:00"));
    await command(door, "zone", "set", { zone: "Pacific/Auckland" });
    await clock.advance(60_000);

    expect(texts(door.posts("brief"))).toEqual([`${NOTHING}\n(late)`]);
  });

  it("goes by the confirmed time of its start to say that it was down", async () => {
    let synchronized = false;
    const clock = fakeClock(at(18, "07:00"), async () => synchronized);
    const { door } = await start(freshHome(), clock);

    clock.set(at(18, "13:00"));
    synchronized = true;
    await clock.advance(5000);

    expect(texts(door.posts("brief"))).toEqual([`${NOTHING}\n(late: Bumbo was down at 08:00)`]);
  });

  it("calls no brief late when the brief's own time is after noon", async () => {
    const home = freshHome({ briefTime: "14:00" });

    const { door } = await start(home, fakeClock(at(18, "14:00")));

    expect(texts(door.posts("brief"))).toEqual([NOTHING]);
  });

  it("takes the settings it is started with over the home's", async () => {
    const clock = fakeClock(at(18, "07:00"));
    const { door } = await start(freshHome(), clock, { settings: { briefTime: "09:00" } });

    await clock.advanceTo(at(18, "08:59"));
    expect(door.posts("brief")).toEqual([]);
    await clock.advanceTo(at(18, "09:00"));

    expect(door.posts("brief")).toHaveLength(1);
  });

  it("fires nothing on the sweep after an 8-hour jump, and everything due on the next", async () => {
    const home = homeWithItemsOn(17);
    const clock = fakeClock(at(18, "23:59:30"));
    const { bumbo, door } = await start(home, clock);
    const before = door.posts("brief").length;

    clock.set(at(19, "07:59:30"));
    await clock.advance(60_000);

    expect(door.posts("brief")).toHaveLength(before);
    expect(dayFiles(home)).not.toContain("2026-12-19.md");
    expect(texts(door.posts("activity")).at(-1)).toBe(
      "The clock jumped forward 480 minutes, so this sweep fired nothing.",
    );

    await clock.advance(60_000);
    expect(door.posts("brief")).toHaveLength(before + 1);
    expect(dayFiles(home)).toContain("2026-12-19.md");
    await bumbo.close();
    expect(activity(home).map((row) => row.kind)).toContain("clock-jump");
  });

  it("does not take a small step of the clock for a jump", async () => {
    const clock = fakeClock(at(18, "07:57"));
    const { door } = await start(freshHome(), clock);

    clock.set(at(18, "07:59"));
    await clock.advance(60_000);

    expect(door.posts("brief")).toHaveLength(1);
  });

  it("writes every start and firing to the activity log and posts a line for each", async () => {
    const home = homeWithItemsOn(17);
    const clock = fakeClock(at(18, "07:59"));
    const { bumbo, door } = await start(home, clock);

    await clock.advance(120_000);

    // The start's self-check goes on beside the sweep, so where its line falls is not said here.
    const lines = texts(door.posts("activity")).filter((line) => line !== "Self-check passed.");
    expect(lines).toEqual([
      "Bumbo dev (0000000) started · harness opencode · model claude-agent/sonnet",
      "Ran the day end for Fri 2026-12-18.",
      "Posted the brief for Fri 2026-12-18.",
    ]);
    await bumbo.close();
    expect(activity(home).filter(({ kind }) => kind !== "self-check")).toEqual([
      { at: "2026-12-17T23:59:00.000Z", kind: "start", detail: {} },
      {
        at: "2026-12-17T23:59:00.000Z",
        kind: "firing",
        detail: { trigger: "day-end", period: "2026-12-18" },
      },
      {
        at: "2026-12-18T00:00:00.000Z",
        kind: "firing",
        detail: { trigger: "brief", period: "2026-12-18" },
      },
    ]);
  });

  it("tries a failed brief again on the next sweep", async () => {
    const clock = fakeClock(at(18, "07:59"));
    const { door } = await start(freshHome(), clock);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    door.failNext(1);
    await clock.advance(60_000);
    expect(door.posts("brief")).toEqual([]);
    await clock.advance(120_000);

    expect(door.posts("brief")).toHaveLength(1);
    expect(error.mock.calls.flat().join()).toContain("brief");
    error.mockRestore();
  });

  it("goes on sweeping after a sweep that failed", async () => {
    const clock = fakeClock(at(18, "07:58"));
    const { bumbo, door } = await start(freshHome(), clock);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    // Of what runs each minute, only the sweep reads this one.
    const monotonic = clock.monotonic;
    clock.monotonic = () => {
      clock.monotonic = monotonic;
      throw new Error("no time to tell");
    };
    await clock.advance(60_000);
    await clock.advance(60_000);

    expect(door.posts("brief")).toHaveLength(1);
    expect(error).toHaveBeenCalledWith("The sweep failed: no time to tell");
    await bumbo.close();
    error.mockRestore();
  });

  it("goes on when the activity line cannot be posted", async () => {
    const home = freshHome();
    const clock = fakeClock(at(18, "07:59"));
    const { bumbo, door } = await start(home, clock);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await clock.advance(30_000);
    // The brief's post succeeds and the line about it does not.
    const post = door.post;
    door.post = (channel, message) => {
      if (channel === "activity") door.failNext(1);
      return post(channel, message);
    };
    await clock.advance(150_000);

    expect(door.posts("brief")).toHaveLength(1);
    await bumbo.close();
    expect(activity(home).at(-1)?.detail).toMatchObject({ trigger: "brief" });
    error.mockRestore();
  });

  it("posts in #needs-you, once, the line it cannot read in the to-do", async () => {
    const home = homeWithItemsOn(17);
    const good = read(home, "todo/2026-12-17.md");
    write(home, "todo/2026-12-17.md", "nonsense\n");
    const clock = fakeClock(at(18, "07:00"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { bumbo, door } = await start(home, clock);

    await clock.advance(300_000);
    await bumbo.close();
    await start(home, clock, { door });

    expect(texts(door.posts("needsYou"))).toEqual([
      expect.stringMatching(/^I can't read todo\/2026-12-17\.md line 1: /),
    ]);

    write(home, "todo/2026-12-17.md", good);
    await clock.advance(60_000);
    expect(dayFiles(home)).toContain("2026-12-18.md");

    // The same line broken again, after a day end that read it, is news again.
    rmSync(join(home, "todo/2026-12-18.md"));
    write(home, "todo/2026-12-17.md", "nonsense\n");
    await clock.advanceTo(at(19, "00:05"));
    const [first, second] = texts(door.posts("needsYou"));
    expect(second).toBe(first);
    error.mockRestore();
  });
});
