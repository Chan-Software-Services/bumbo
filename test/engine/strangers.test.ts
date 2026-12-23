import { describe, expect, it } from "vitest";
import type { FakeEvent } from "../../src/door/fake.ts";
import { activity, addAt, start, texts } from "../support/bumbo.ts";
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
    const refused = [
      "Refused /todo add from someone who is not Daniel.",
      "Refused a press of brief:add from someone who is not Daniel.",
      "Refused a pick on brief:done from someone who is not Daniel.",
      "Refused the box brief:add from someone who is not Daniel.",
    ];
    expect(texts(door.posts("activity")).filter((line) => line.startsWith("Refused"))).toEqual(
      refused,
    );
    await bumbo.close();
    expect(activity(dir).filter(({ kind }) => kind === "refused")).toMatchObject(
      refused.map(() => ({ detail: { userId: OTHER } })),
    );
  });
});
