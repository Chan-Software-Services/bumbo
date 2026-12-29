import { describe, expect, it } from "vitest";
import { fakeDoor, type Raised } from "../../src/door/fake.ts";
import { addAt, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home, pick, press, receipt, said, submit } from "../support/daniel.ts";

// Every time is Taipei's, the home's zone.
const at = (day: number, time: string) => `2026-12-${day}T${time}+08:00`;

describe("the brief", () => {
  it("is posted at 08:00 with its thread, its selects and its buttons", async () => {
    const dir = home();
    addAt(dir, at(17, "12:00"), ["Oil the gate", "Press the leaves"]);
    const clock = fakeClock(at(18, "07:59"));
    const { door } = await start(dir, clock);

    await clock.advanceTo(at(18, "08:00"));

    const options = [
      { value: "1", label: "1. Oil the gate" },
      { value: "2", label: "2. Press the leaves" },
    ];
    expect(door.posts("brief")).toMatchObject([
      {
        text: [
          "**Fri 18 Dec** · Asia/Taipei",
          "**To-do** (2 open)",
          "1. Oil the gate · since Thu 17 Dec",
          "2. Press the leaves · since Thu 17 Dec",
        ].join("\n"),
        components: [
          { kind: "select", placeholder: "Mark done…", multiple: true, options },
          { kind: "select", placeholder: "Drop…", multiple: true, options },
          { kind: "button", label: "Add" },
          { kind: "button", label: "Date…" },
        ],
      },
    ]);
    expect(await door.recentOwnPosts("brief", 2)).toMatchObject([{ threadId: expect.any(String) }]);
    expect(door.calls.filter(({ name }) => name === "startThread")).toMatchObject([
      { args: [expect.anything(), "Fri 18 Dec"] },
    ]);
    expect(texts(door.posts("needsYou"))).toEqual([]);
  });

  it("says an empty list has nothing on it", async () => {
    const { door } = await start(home(), fakeClock(at(18, "08:00")));

    expect(door.posts("brief")).toMatchObject([
      {
        text: "**Fri 18 Dec** · Nothing on your list.",
        components: [
          { kind: "button", label: "Add" },
          { kind: "button", label: "Date…" },
        ],
      },
    ]);
  });
});

describe("the brief's controls", () => {
  it("add in a box that takes as long a text as the door's boxes do", async () => {
    const { door } = await start(home(), fakeClock(at(18, "08:00")), {
      door: fakeDoor({ fieldLength: 300 }),
    });

    expect((await press(door, "brief:add")).uses).toMatchObject([
      { name: "openModal", args: [{ fields: [{ id: "items", maxLength: 300 }] }] },
    ]);
  });

  it("add, mark done, drop and date, each with its receipt and the brief edited", async () => {
    const dir = home();
    addAt(dir, at(17, "12:00"), ["Oil the gate"]);
    const clock = fakeClock(at(18, "08:00"));
    const { door } = await start(dir, clock);
    const brief = () => texts(door.posts("brief"));

    expect((await press(door, "brief:add")).uses).toMatchObject([
      {
        name: "openModal",
        args: [{ customId: "brief:add", fields: [{ id: "items", style: "paragraph" }] }],
      },
    ]);
    const added = await submit(door, "brief:add", { items: "Birdseed\n\n Stamps \nSoap\n" });
    expect(said(added)).toEqual(receipt("Added 2. Birdseed", "Added 3. Stamps", "Added 4. Soap"));
    expect(brief()).toEqual([
      [
        "**Fri 18 Dec** · Asia/Taipei",
        "**To-do** (4 open)",
        "1. Oil the gate · since Thu 17 Dec",
        "2. Birdseed · since Fri 18 Dec",
        "3. Stamps · since Fri 18 Dec",
        "4. Soap · since Fri 18 Dec",
      ].join("\n"),
    ]);

    expect(said(await pick(door, "brief:done", "2", "3"))).toEqual(
      receipt("Done: 2. Birdseed", "Done: 3. Stamps"),
    );
    expect(said(await pick(door, "brief:drop", "4"))).toEqual(receipt("Dropped: 4. Soap"));
    expect(brief()).toEqual([
      "**Fri 18 Dec** · Asia/Taipei\n**To-do** (1 open)\n1. Oil the gate · since Thu 17 Dec",
    ]);

    expect((await press(door, "brief:date")).uses).toMatchObject([
      {
        name: "openModal",
        args: [{ customId: "brief:date", fields: [{ id: "number" }, { id: "day" }] }],
      },
    ]);
    const dated = await submit(door, "brief:date", { number: "1", day: "tomorrow" });
    expect(said(dated)).toEqual(receipt("Dated: 1. Oil the gate → Sat 19 Dec"));
    expect(brief()).toEqual([
      "**Fri 18 Dec** · Asia/Taipei\n**Dated**: 1. Oil the gate → Sat 19 Dec",
    ]);
    expect(door.posts("brief")[0]?.components).toMatchObject([
      { label: "Add" },
      { label: "Date…" },
    ]);

    await clock.advanceTo(at(19, "08:00"));
    expect(brief().at(-1)).toBe(
      "**Sat 19 Dec** · Asia/Taipei\n**To-do** (1 open)\n1. Oil the gate · since Thu 17 Dec",
    );
  });
});

describe("a list too long for the brief", () => {
  const many = (count: number, length: number) =>
    Array.from({ length: count }, (_, i) => `Item ${i + 1} `.padEnd(length, "x"));

  // What a change or a question was answered with, after its defer: one text per message.
  const followUps = ({ uses }: Raised) =>
    uses.filter(({ name }) => name === "followUp").map(({ args }) => String(args[0]));

  it("shows the items that fit, and `/todo list` answers with them all", async () => {
    const dir = home();
    addAt(dir, at(17, "12:00"), many(22, 100));
    const { door } = await start(dir, fakeClock(at(18, "08:00")));

    // Each line is 123 or 124 characters with its newline, so fifteen fit in 2,000.
    const [brief] = door.posts("brief");
    const lines = brief?.text.split("\n") ?? [];
    expect(lines).toHaveLength(2 + 15 + 1);
    expect(lines.at(-2)).toMatch(/^15\. Item 15 x+ · since Thu 17 Dec$/);
    expect(lines.at(-1)).toBe("…and 7 more: /todo list");

    const answer = followUps(await command(door, "todo", "list"));
    expect(answer.every((text) => text.length <= 2000)).toBe(true);
    expect(answer.join("\n").split("\n").slice(1)).toEqual(
      many(22, 100).map((text, i) => `${i + 1}. ${text} · since Thu 17 Dec`),
    );
  });

  it("names every item of a full Add box in its receipt", async () => {
    const { door } = await start(home(), fakeClock(at(18, "08:00")));

    const answer = followUps(await submit(door, "brief:add", { items: many(20, 195).join("\n") }));

    expect(answer.every((text) => text.length <= 2000)).toBe(true);
    expect(answer.join("\n").split("\n")).toEqual(
      many(20, 195).map((text, i) => `Added ${i + 1}. ${text}`),
    );
  });

  it("picks from the 25 oldest and says how to reach the rest", async () => {
    const dir = home();
    addAt(dir, at(17, "12:00"), many(26, 0));
    const { door } = await start(dir, fakeClock(at(18, "08:00")));

    const [brief] = door.posts("brief");
    expect(brief?.text.split("\n").slice(-2)).toEqual([
      "26. Item 26 · since Thu 17 Dec",
      "Items past 25: use /todo done <n>",
    ]);
    const [done, drop] = brief?.components ?? [];
    for (const select of [done, drop]) {
      expect(select).toMatchObject({ kind: "select", options: { length: 25 } });
    }
  });
});

describe("a card number typed into Add", () => {
  it("is masked in the brief and the receipt", async () => {
    const { door } = await start(home(), fakeClock(at(18, "08:00")));

    const added = await submit(door, "brief:add", { items: "Pay 4111 1111 1111 1111" });

    expect(said(added)).toEqual(receipt("Added 1. Pay •••• 1111"));
    expect(texts(door.posts("brief"))).toEqual([
      "**Fri 18 Dec** · Asia/Taipei\n**To-do** (1 open)\n1. Pay •••• 1111 · since Fri 18 Dec",
    ]);
  });
});
