import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { addAt, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home, press, receipt, said, submit } from "../support/daniel.ts";

// Every time is Taipei's, the home's zone.
const at = (day: number, time: string) => `2026-12-${day}T${time}+08:00`;

const QUESTION = "**1. Oil the gate** has been open 3 days, since Wed 16 Dec.";

/** A home whose "1. Oil the gate" is on its third day on the 18th, and "2. Stamps" on its second. */
function thirdDay() {
  const dir = home();
  addAt(dir, at(16, "12:00"), ["Oil the gate"]);
  addAt(dir, at(17, "12:00"), ["Stamps"]);
  return dir;
}

describe("the three-day card", () => {
  it("is posted after the brief on the third day", async () => {
    const clock = fakeClock(at(18, "07:59"));
    const { door } = await start(thirdDay(), clock);

    await clock.advanceTo(at(18, "08:00"));

    expect(door.posts("needsYou")).toMatchObject([
      {
        text: QUESTION,
        components: [
          { kind: "button", label: "Keep", style: "secondary" },
          { kind: "button", label: "Drop", style: "danger" },
          { kind: "button", label: "Date…", style: "secondary" },
        ],
      },
    ]);
    const posted = door.calls
      .filter(({ name }) => name === "post")
      .map(({ args }) => args[0])
      .filter((channel) => channel !== "activity");
    expect(posted).toEqual(["brief", "needsYou"]);
    expect(door.posts("brief")[0]?.text.split("\n").at(-1)).toBe(
      "**Needs you**: 1 card in #needs-you",
    );
  });

  it("is rewritten as its receipt when Keep is pressed", async () => {
    const { door } = await start(thirdDay(), fakeClock(at(18, "08:00")));

    const kept = await press(door, "card:keep:1:2026-12-18");

    expect(said(kept)).toEqual(receipt("Kept: 1. Oil the gate"));
    expect(door.posts("needsYou")).toMatchObject([{ text: "Kept on Fri 18 Dec.", components: [] }]);
    expect(texts(door.posts("brief"))[0]).not.toContain("Needs you");
  });

  it("turns void at the day's end and is asked again the next day", async () => {
    const clock = fakeClock(at(18, "08:00"));
    const { door } = await start(thirdDay(), clock);

    await clock.advanceTo(at(19, "00:00"));
    expect(door.posts("needsYou")).toMatchObject([
      { text: "No answer; asked again tomorrow.", components: [] },
    ]);

    await clock.advanceTo(at(19, "08:00"));
    expect(texts(door.posts("needsYou"))).toEqual([
      "No answer; asked again tomorrow.",
      "**1. Oil the gate** has been open 4 days, since Wed 16 Dec.",
      "**2. Stamps** has been open 3 days, since Thu 17 Dec.",
    ]);
    expect(door.posts("brief").at(-1)?.text.split("\n").at(-1)).toBe(
      "**Needs you**: 2 cards in #needs-you",
    );
  });

  it("is rewritten as its receipt when Drop is pressed", async () => {
    const { door } = await start(thirdDay(), fakeClock(at(18, "08:00")));

    const dropped = await press(door, "card:drop:1:2026-12-18");

    expect(said(dropped)).toEqual(receipt("Dropped: 1. Oil the gate"));
    expect(door.posts("needsYou")).toMatchObject([
      { text: "Dropped on Fri 18 Dec.", components: [] },
    ]);
  });

  it("opens a box for the day when Date is pressed, and dates the item from it", async () => {
    const { door } = await start(thirdDay(), fakeClock(at(18, "08:00")));

    const pressed = await press(door, "card:date:1:2026-12-18");
    expect(said(pressed)).toMatchObject([
      ["openModal", { customId: "card-date:1:2026-12-18", fields: [{ id: "day" }] }],
    ]);
    const dated = await submit(door, "card-date:1:2026-12-18", { day: "2026-12-21" });

    expect(said(dated)).toEqual(receipt("Dated: 1. Oil the gate → Mon 21 Dec"));
    expect(door.posts("needsYou")).toMatchObject([
      { text: "Dated to Mon 21 Dec.", components: [] },
    ]);
  });

  it("is rewritten when its item is closed by a command", async () => {
    const { door } = await start(thirdDay(), fakeClock(at(18, "08:00")));

    await command(door, "todo", "done", { numbers: "1" });

    expect(door.posts("needsYou")).toMatchObject([{ text: "Done on Fri 18 Dec.", components: [] }]);
    expect(texts(door.posts("brief"))[0]).not.toContain("Needs you");
  });

  it("takes one answer when two of its buttons are pressed together", async () => {
    const { door } = await start(thirdDay(), fakeClock(at(18, "08:00")));

    const [kept, dropped] = await Promise.all([
      press(door, "card:keep:1:2026-12-18"),
      press(door, "card:drop:1:2026-12-18"),
    ]);

    expect(said(kept)).toEqual(receipt("Kept: 1. Oil the gate"));
    expect(said(dropped)).toEqual(receipt("This card is out of date."));
    expect(door.posts("needsYou")).toMatchObject([{ text: "Kept on Fri 18 Dec.", components: [] }]);
    expect(texts(door.posts("brief"))[0]).toContain("1. Oil the gate · since Wed 16 Dec");
  });

  it("is out of date once its day is over, before a sweep has voided it", async () => {
    const clock = fakeClock(at(18, "23:59"));
    const { door } = await start(thirdDay(), clock);
    clock.set(at(19, "00:00"));

    const dropped = await press(door, "card:drop:1:2026-12-18");
    const dated = await submit(door, "card-date:1:2026-12-18", { day: "2026-12-21" });

    expect(said(dropped)).toEqual([["ack", "This card is out of date."]]);
    expect(said(dated)).toEqual([["ack", "This card is out of date."]]);
    expect(said(await command(door, "todo", "list"))[1]?.[1]).toContain("1. Oil the gate");
  });

  it("answers a press and `/todo list` with why the to-do cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = thirdDay();
    const { door } = await start(dir, fakeClock(at(18, "08:00")));
    writeFileSync(join(dir, "todo", "2026-12-18.md"), "not a day file\n");

    const kept = await press(door, "card:keep:1:2026-12-18");
    const listed = await command(door, "todo", "list");

    for (const answered of [kept, listed]) {
      expect(said(answered)).toMatchObject([
        ["defer", { ephemeral: true }],
        ["followUp", expect.stringContaining("I can't read todo/2026-12-18.md line")],
      ]);
    }
  });

  it("turns void although its day's file can no longer be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = thirdDay();
    const clock = fakeClock(at(18, "23:58"));
    const { door } = await start(dir, clock);
    const { edit } = door;
    door.edit = async () => {
      throw new Error("Discord is down");
    };
    await clock.advanceTo(at(19, "00:00"));

    writeFileSync(join(dir, "todo", "2026-12-18.md"), "not a day file\n");
    door.edit = edit;
    await clock.advanceTo(at(19, "00:02"));

    expect(door.posts("needsYou")).toMatchObject([
      { text: "No answer; asked again tomorrow.", components: [] },
    ]);
  });

  it("turns void at the day's end although another card cannot be edited", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = home();
    addAt(dir, at(16, "12:00"), ["Oil the gate", "Glue"]);
    const clock = fakeClock(at(18, "08:00"));
    const { door } = await start(dir, clock);
    const posts = await door.recentOwnPosts("needsYou", 2);
    const stuck = posts.find(({ text }) => text.includes("1. Oil the gate"));
    const { edit } = door;
    door.edit = async (ref, message) => {
      if (ref.messageId === stuck?.ref.messageId) throw new Error("Unknown Message");
      await edit(ref, message);
    };
    await command(door, "todo", "done", { numbers: "1" });

    await clock.advanceTo(at(19, "00:01"));

    expect(door.posts("needsYou")[1]).toMatchObject({
      text: "No answer; asked again tomorrow.",
      components: [],
    });
    expect(texts(door.posts("activity"))).toContain("Ran the day end for Sat 2026-12-19.");

    await clock.advanceTo(at(19, "08:00"));
    expect(door.posts("brief").at(-1)?.text.split("\n").at(-1)).toBe(
      "**Needs you**: 1 card in #needs-you",
    );
  });

  it("says it is out of date to a press after its answer, and changes nothing", async () => {
    const { door } = await start(thirdDay(), fakeClock(at(18, "08:00")));
    await press(door, "card:keep:1:2026-12-18");

    const again = await press(door, "card:drop:1:2026-12-18");

    expect(said(again)).toEqual([["ack", "This card is out of date."]]);
    expect(texts(door.posts("brief"))[0]).toContain("1. Oil the gate · since Wed 16 Dec");
  });
});
