import { describe, expect, it } from "vitest";
import type { CommandSpec } from "../../src/door/port.ts";
import { addAt, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home, receipt, said } from "../support/daniel.ts";
import { commits, read } from "../support/home.ts";

// Every time is Taipei's, the home's zone.
const at = (day: number, time: string) => `2026-12-${day}T${time}+08:00`;

describe("the slash commands", () => {
  it("are registered at the start, under the spec's names and options", async () => {
    const { door } = await start(home(), fakeClock(at(18, "08:00")));

    const [registered, ...again] = door.calls.filter(({ name }) => name === "registerCommands");
    expect(again).toEqual([]);
    const commands = registered?.args[0] as CommandSpec[];
    expect(
      commands.flatMap(({ name, subcommands }) =>
        subcommands.map((sub) =>
          [`/${name} ${sub.name}`, ...sub.options.map((option) => option.name)].join(" "),
        ),
      ),
    ).toEqual([
      "/todo add text",
      "/todo done numbers",
      "/todo drop numbers",
      "/todo keep numbers",
      "/todo date number day",
      "/todo list",
      "/zone set zone",
      "/harness set name",
      "/bumbo status",
      "/bumbo walk",
    ]);
  });

  it("add, mark done, keep, date, drop and list the to-do", async () => {
    const { door } = await start(home(), fakeClock(at(18, "08:00")));
    const todo = (subcommand: string, options?: Record<string, string | number>) =>
      command(door, "todo", subcommand, options);

    for (const [number, text] of ["Birdseed", "Stamps", "Soap", "Oil the gate"].entries()) {
      expect(said(await todo("add", { text }))).toEqual(receipt(`Added ${number + 1}. ${text}`));
    }
    expect(said(await todo("done", { numbers: "1, 9" }))).toEqual(
      receipt("Done: 1. Birdseed", "Nothing open under 9."),
    );
    expect(said(await todo("keep", { numbers: "2" }))).toEqual(receipt("Kept: 2. Stamps"));
    expect(said(await todo("date", { number: 3, day: "2026-12-27" }))).toEqual(
      receipt("Dated: 3. Soap → Sun 27 Dec"),
    );
    expect(said(await todo("drop", { numbers: "2" }))).toEqual(receipt("Dropped: 2. Stamps"));
    expect(said(await todo("done", { numbers: "two" }))).toEqual(
      receipt("I can't read those numbers: use them like 3, 5."),
    );
    expect(said(await todo("date", { number: 4, day: "2026-12-18" }))).toEqual(
      receipt("Pick a day after today."),
    );

    const list = [
      "**To-do** (1 open)",
      "4. Oil the gate · since Fri 18 Dec",
      "**Dated**: 3. Soap → Sun 27 Dec",
    ].join("\n");
    expect((await todo("list")).uses).toMatchObject([
      { name: "ack", args: [list, { ephemeral: true }] },
    ]);
    expect(texts(door.posts("brief"))).toEqual([`**Fri 18 Dec** · Asia/Taipei\n${list}`]);
  });

  it("say where Bumbo stands, and that two are still to come", async () => {
    const { door } = await start(home(), fakeClock(at(18, "08:00")));

    const status = [
      "Release: dev",
      "Harness: opencode",
      "Model: claude-agent/sonnet",
      "Last self-check: none yet",
      "Queue: 0",
    ].join("\n");
    expect((await command(door, "bumbo", "status")).uses).toMatchObject([
      { name: "ack", args: [status, { ephemeral: true }] },
    ]);
    for (const [name, subcommand, options] of [
      ["harness", "set", { name: "claude-code" }],
      ["bumbo", "walk", {}],
    ] as const) {
      expect((await command(door, name, subcommand, options)).uses).toMatchObject([
        { name: "ack", args: ["Not available yet.", { ephemeral: true }] },
      ]);
    }
  });

  it("set the zone, and an earlier date there keeps the day", async () => {
    const dir = home();
    addAt(dir, at(17, "12:00"), ["Oil the gate"]);
    const clock = fakeClock(at(18, "08:00"));
    const { door } = await start(dir, clock);
    const zone = (name: string) => command(door, "zone", "set", { zone: name });
    const firstLines = () => texts(door.posts("brief")).map((text) => text.split("\n")[0]);

    expect(said(await zone("Mars/Olympus"))).toEqual(
      receipt("I don't know the zone Mars/Olympus: use a name like Asia/Taipei."),
    );
    expect(said(await zone("Asia/Tokyo"))).toEqual(receipt("Zone: Asia/Tokyo."));
    expect(firstLines()).toEqual(["**Fri 18 Dec** · Asia/Tokyo"]);

    expect(said(await zone("Asia/Taipei"))).toEqual(receipt("Zone: Asia/Taipei."));

    // At 02:00 on the 19th in Taipei it is still the 18th in Los Angeles. It stands in for
    // Vancouver, whose winter offset differs between releases of the zone data.
    await clock.advanceTo(at(19, "02:00"));
    expect(said(await zone("America/Los_Angeles"))).toEqual(receipt("Zone: America/Los_Angeles."));
    expect(JSON.parse(read(dir, "settings/bumbo.json"))).toMatchObject({
      zone: "America/Los_Angeles",
      danielUserId: expect.any(String),
    });
    expect(commits(dir)[0]).toMatch(/: settings: set zone$/);

    await command(door, "todo", "add", { text: "Soap" });
    expect((await command(door, "todo", "list")).uses[0]?.args[0]).toBe(
      "**To-do** (2 open)\n1. Oil the gate · since Thu 17 Dec\n2. Soap · since Sat 19 Dec",
    );
    expect(firstLines()).toEqual(["**Fri 18 Dec** · Asia/Taipei"]);

    await clock.advanceTo("2026-12-19T07:59-08:00");
    expect(firstLines()).toHaveLength(1);
    await clock.advanceTo("2026-12-19T08:00-08:00");
    expect(firstLines()).toEqual([
      "**Fri 18 Dec** · Asia/Taipei",
      "**Sat 19 Dec** · America/Los_Angeles",
    ]);
  });
});
