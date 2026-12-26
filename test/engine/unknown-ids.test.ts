import { describe, expect, it } from "vitest";
import { addAt, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { home, pick, press, said, submit } from "../support/daniel.ts";
import { commits } from "../support/home.ts";

/** A Bumbo with one card asked, so that an id about it is about something that waits. */
async function started() {
  const dir = home();
  addAt(dir, "2026-12-16T12:00+08:00", ["Oil the gate"]);
  const { bumbo, door } = await start(dir, fakeClock("2026-12-18T08:00+08:00"));
  const shown = () => ({
    commits: commits(dir),
    brief: door.posts("brief"),
    cards: door.posts("needsYou"),
  });
  const logged = () => texts(door.posts("activity")).filter((line) => line.startsWith("Did not"));
  return { bumbo, door, shown, logged };
}

const unknown = (what: string) => [["ack", `I don't know that ${what}.`]];

describe("an id Bumbo does not know", () => {
  it.each([
    "brief:shout",
    "card:eat:1:2026-12-18",
    "card:keep:one:2026-12-18",
    "release:undo:v9.9.9",
  ])("answers a press of %s and logs one line", async (id) => {
    const { bumbo, door, shown, logged } = await started();
    const before = shown();

    expect(said(await press(door, id))).toEqual(unknown("button"));

    expect(shown()).toEqual(before);
    expect(logged()).toEqual([`Did not know a press of ${id}.`]);
    await bumbo.close();
  });

  it("answers a pick on a menu and logs one line", async () => {
    const { bumbo, door, shown, logged } = await started();
    const before = shown();

    // A button's id, which no menu of Bumbo's carries.
    expect(said(await pick(door, "brief:add", "1"))).toEqual(unknown("menu"));

    expect(shown()).toEqual(before);
    expect(logged()).toEqual(["Did not know a pick on brief:add."]);
    await bumbo.close();
  });

  it("answers a form and logs one line", async () => {
    const { bumbo, door, shown, logged } = await started();
    const before = shown();

    expect(said(await submit(door, "card-date:1", { day: "tomorrow" }))).toEqual(unknown("form"));

    expect(shown()).toEqual(before);
    expect(logged()).toEqual(["Did not know the box card-date:1."]);
    await bumbo.close();
  });
});
