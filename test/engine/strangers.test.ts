import { describe, expect, it } from "vitest";
import type { FakeDoor, FakeEvent } from "../../src/door/fake.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { activity, addAt, say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { home } from "../support/daniel.ts";
import { commits } from "../support/home.ts";

const OTHER = "200000000000000002";

const events: FakeEvent[] = [
  { kind: "command", userId: OTHER, name: "todo", subcommand: "add", options: { text: "x" } },
  { kind: "button", userId: OTHER, customId: "brief:add" },
  { kind: "select", userId: OTHER, customId: "brief:done", values: ["1"] },
  { kind: "modal", userId: OTHER, customId: "brief:add", fields: { items: "x" } },
];

const refusals = (door: FakeDoor) =>
  texts(door.posts("activity")).filter((line) => line.startsWith("Refused"));

describe("someone who is not Daniel", () => {
  it("is told so, is logged, and changes nothing", async () => {
    const dir = home();
    addAt(dir, "2026-12-17T12:00+08:00", ["Oil the gate"]);
    const { bumbo, door } = await start(dir, fakeClock("2026-12-18T08:00+08:00"));
    const before = { commits: commits(dir), brief: door.posts("brief") };

    for (const event of events) {
      expect((await door.raise(event)).uses).toMatchObject([
        { name: "ack", args: ["Only Daniel can use Bumbo.", { ephemeral: true }] },
      ]);
    }
    await door.raise({ kind: "message", userId: OTHER, text: "hi" });

    expect({ commits: commits(dir), brief: door.posts("brief") }).toEqual(before);
    // The first at once, and the others in the next hour's line.
    const first = "Refused /todo add from someone who is not Daniel.";
    expect(refusals(door)).toEqual([first]);
    await bumbo.close();
    expect(activity(dir).filter(({ kind }) => kind === "refused")).toMatchObject([
      { detail: { userId: OTHER } },
    ]);
  });

  it("gets 50 answers for 50 presses, and #activity one line an hour", async () => {
    const clock = fakeClock("2026-12-18T08:00+08:00");
    const { door } = await start(home(), clock);
    const press = async () => {
      const { uses } = await door.raise({ kind: "button", userId: OTHER, customId: "brief:add" });
      return uses;
    };
    const answers = [];
    for (let made = 0; made < 50; made += 1) answers.push(...(await press()));

    expect(answers).toEqual(
      Array(50).fill(
        expect.objectContaining({
          name: "ack",
          args: ["Only Daniel can use Bumbo.", { ephemeral: true }],
        }),
      ),
    );
    const first = "Refused a press of brief:add from someone who is not Daniel.";
    expect(refusals(door)).toEqual([first]);

    await clock.advance(60 * 60_000);

    const second = "Refused 49 more requests from people who are not Daniel in the last hour.";
    expect(refusals(door)).toEqual([first, second]);

    // That line began an hour of its own.
    await press();
    expect(refusals(door)).toEqual([first, second]);
    await clock.advance(60 * 60_000);
    const third = "Refused 1 more request from people who are not Daniel in the last hour.";
    expect(refusals(door)).toEqual([first, second, third]);
  });

  it("has a line of its own beside a refused tool call's in the same hour", async () => {
    const harness = fakeHarness();
    let url = "";
    harness.script(async ({ request }) => {
      url = request.tools.url;
      return "Asked.";
    });
    const { door } = await start(home(), fakeClock("2026-12-18T08:00+08:00"), { harness });
    await say(door, "what can you do?");

    expect((await fetch(url, { method: "POST" })).status).toBe(401);
    await door.raise({ kind: "button", userId: OTHER, customId: "brief:add" });

    expect(refusals(door)).toEqual([
      "Refused a tool call with no valid token.",
      "Refused a press of brief:add from someone who is not Daniel.",
    ]);
  });
});
