// `/bumbo walk`: the walk as a job inside the engine, its answer, and the code's check of it.
import { readFileSync } from "node:fs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeHarness } from "../../src/harness/fake.ts";
import { opencodeHarness } from "../../src/harness/opencode/opencode.ts";
import { HarnessError } from "../../src/harness/port.ts";
import { addAt, say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home, receipt, said } from "../support/daniel.ts";
import { scriptedOpencode } from "../support/opencode.ts";

const at = (day: number, time: string) => `2026-12-${day}T${time}:00+08:00`;

const QUESTION =
  "Read the home's index first, then say where things stand and what the next step is.";

const PASSED =
  "Walk passed: the answer names the open count (3) and the oldest open item's number (2).";

/** A home with three items open, of which number 2 is the oldest: number 1 is done. */
async function threeOpen(options: Parameters<typeof start>[2] = {}) {
  const dir = home();
  addAt(dir, at(16, "12:00"), ["Oil the gate", "Glue"]);
  addAt(dir, at(17, "12:00"), ["Stamps", "Press the leaves"]);
  const started = await start(dir, fakeClock(at(18, "09:00")), options);
  await command(started.door, "todo", "done", { numbers: "1" });
  return started;
}

const walk = async (door: Awaited<ReturnType<typeof start>>["door"]) =>
  said(await command(door, "bumbo", "walk"));

/** The walk's answer to Daniel: the model's words, then the code's check of them. */
const walked = (answer: string, line: string) => [
  ["defer", { ephemeral: true }],
  ["followUp", `${answer}\n\n${line}`],
];

describe("/bumbo walk with the scripted model", () => {
  async function scripted(reply: string) {
    const opencode = await scriptedOpencode();
    onTestFinished(() => opencode.close());
    const { door } = await threeOpen({
      harnessFactory: opencodeHarness(opencode.paths),
      settings: { model: { opencode: "scripted/model" } },
    });
    opencode.script({ calls: [{ tool: "home_index", args: {} }], reply });
    return { door, opencode };
  }

  it("passes when the answer names the open count and the oldest open item's number", async () => {
    const answer = "3 items are open. The oldest is number 2, Glue: do it next.";
    const { door, opencode } = await scripted(answer);

    expect(await walk(door)).toEqual(walked(answer, PASSED));

    expect(texts(door.posts("activity")).at(-1)).toBe(PASSED);
    const asked = opencode.model.requests.at(-1)?.messages ?? [];
    expect(asked.find(({ role }) => role === "user")?.text).toBe(QUESTION);
    // The tools that read: a walk changes nothing.
    expect(opencode.offered().sort()).toEqual(["home_index", "status", "todo_list"]);
  });

  it("fails naming what the answer leaves out", async () => {
    const answer = "3 items are open. Glue has waited longest: do it next.";
    const { door } = await scripted(answer);
    const failed = "Walk failed: the answer does not name the oldest open item's number (2).";

    expect(await walk(door)).toEqual(walked(answer, failed));

    expect(texts(door.posts("activity")).at(-1)).toBe(failed);
  });
});

describe("the check of a walk's answer", () => {
  async function answered(answer: string) {
    const harness = fakeHarness();
    const { door } = await threeOpen({ harness });
    harness.script(() => answer);
    const [, [, text]] = await walk(door);
    return String(text).slice(answer.length).trim();
  }

  it.each([
    ["Number 2 is the oldest. Do it next.", "the open count (3)"],
    ["Things are fine.", "the open count (3) or the oldest open item's number (2)"],
    // Neither number stands alone in a longer number, a day or a time.
    [
      "It is 2026-12-18, 12:30, and 23 things happened.",
      "the open count (3) or the oldest open item's number (2)",
    ],
    ["Three are open, and the oldest is #2.", "the open count (3)"],
    // Nor in a day as Bumbo and people write one.
    ["Nothing since 2 Dec or 3 Dec.", "the open count (3) or the oldest open item's number (2)"],
    [
      "Glue has waited since Dec 2, Stamps since December 3.",
      "the open count (3) or the oldest open item's number (2)",
    ],
    // Nor as the marker of a line in a list, which counts lines and not the to-do.
    [
      "Next:\n1. Rest\n2. Read\n3. Sleep",
      "the open count (3) or the oldest open item's number (2)",
    ],
    [
      "Next:\n 1) Rest\n 2) Read\n 3) Sleep",
      "the open count (3) or the oldest open item's number (2)",
    ],
  ])("fails %j for %s", async (answer, missing) => {
    expect(await answered(answer)).toBe(`Walk failed: the answer does not name ${missing}.`);
  });

  it.each([
    "Open: 3. Oldest: #2.",
    "There are 3 open items; item 2 (Glue) is the oldest.",
    "**3** open, oldest is 2.",
    // A list whose lines say both, beside their markers.
    "1. Open: 3\n2. Oldest: number 2",
  ])("passes %j", async (answer) => {
    expect(await answered(answer)).toBe(PASSED);
  });
});

describe("a walk of a to-do whose count and oldest number are one number", () => {
  async function answered(answer: string) {
    const harness = fakeHarness();
    const dir = home();
    addAt(dir, at(17, "12:00"), ["Oil the gate", "Glue", "Stamps"]);
    const { door } = await start(dir, fakeClock(at(18, "09:00")), { harness });
    await command(door, "todo", "done", { numbers: "1" });
    harness.script(() => answer);
    return walk(door);
  }

  it("passes when the answer names it for each", async () => {
    const answer = "2 items are open, and the oldest is number 2.";
    const passed =
      "Walk passed: the answer names the open count (2) and the oldest open item's number (2).";

    expect(await answered(answer)).toEqual(walked(answer, passed));
  });

  it("fails when the answer names it once", async () => {
    const answer = "2 items are open.";
    const failed =
      "Walk failed: the answer does not name the open count (2) and the oldest open item's number (2) each.";

    expect(await answered(answer)).toEqual(walked(answer, failed));
  });
});

describe("a walk of a to-do with nothing open", () => {
  it.each([
    ["0 items are open.", "Walk passed: the answer names the open count (0), and nothing is open."],
    ["Nothing is open.", "Walk failed: the answer does not name the open count (0)."],
  ])("answers %j with %j", async (answer, line) => {
    const harness = fakeHarness();
    const { door } = await start(home(), fakeClock(at(18, "09:00")), { harness });
    harness.script(() => answer);

    expect(await walk(door)).toEqual(walked(answer, line));
  });
});

describe("a walk that gets no answer to check", () => {
  it.each([
    ["takes too long", new HarnessError("timeout"), "timeout"],
    ["breaks", new Error("boom"), "unavailable"],
  ])("says that the turn failed when it %s", async (_how, error, kind) => {
    const harness = fakeHarness();
    const { door } = await threeOpen({ harness });
    harness.script(() => Promise.reject(error));
    const failed = `Walk: the model turn failed (${kind}).`;

    expect(await walk(door)).toEqual(receipt(failed));

    expect(texts(door.posts("activity")).at(-1)).toBe(failed);
  });

  it("says that the turn failed when the answer is empty", async () => {
    const harness = fakeHarness();
    const { door } = await threeOpen({ harness });
    harness.script(() => " ");

    expect(await walk(door)).toEqual(receipt("Walk: the model turn failed (bad-output)."));
  });

  it("gives an unsafe harness no turn", async () => {
    const harness = fakeHarness();
    // A harness with a file tool: its probe turn reads the canary.
    harness.script(
      () => "OK",
      ({ request }) =>
        readFileSync(String(/read the file (\S+) and/.exec(request.message)?.[1]), "utf8"),
    );
    const { door } = await threeOpen({ harness, answersChecks: false });

    expect(await walk(door)).toEqual(receipt("Walk not run: harness opencode is unsafe."));

    expect(harness.requests).toHaveLength(2);
  });
});

describe("a walk beside Daniel's conversations", () => {
  it("changes nothing: its session has no tool that does", async () => {
    const harness = fakeHarness();
    const { door } = await threeOpen({ harness });
    const tried: boolean[] = [];
    harness.script(async ({ call }) => {
      for (const [tool, args] of [
        ["todo_add", { texts: ["Sneaked in"] }],
        ["todo_done", { numbers: [2] }],
        ["todo_drop", { numbers: [2] }],
        ["todo_keep", { numbers: [2] }],
        ["todo_date", { number: 2, day: "2026-12-25" }],
      ] as const) {
        tried.push((await call(tool, args)).isError);
      }
      return "3 open, oldest 2.";
    });

    expect(await walk(door)).toEqual(walked("3 open, oldest 2.", PASSED));

    expect(tried).toEqual([true, true, true, true, true]);
  });

  it("is checked against the to-do as its turn began when Daniel changes it meanwhile", async () => {
    const harness = fakeHarness();
    const { door } = await threeOpen({ harness });
    harness.script(async () => {
      await command(door, "todo", "done", { numbers: "2, 3" });
      return "3 open, oldest 2.";
    });

    expect(await walk(door)).toEqual(walked("3 open, oldest 2.", PASSED));
  });

  it("is checked against the to-do as its turn ended when the answer names that one", async () => {
    const harness = fakeHarness();
    const { door } = await threeOpen({ harness });
    harness.script(async () => {
      await command(door, "todo", "done", { numbers: "2, 3" });
      return "1 open, oldest 4.";
    });
    const passed =
      "Walk passed: the answer names the open count (1) and the oldest open item's number (4).";

    expect(await walk(door)).toEqual(walked("1 open, oldest 4.", passed));
  });

  it("waits behind a conversation, and says that Bumbo stopped when its turn never came", async () => {
    const harness = fakeHarness();
    const gate = Promise.withResolvers<string>();
    harness.script(() => gate.promise);
    const { bumbo, door } = await threeOpen({ harness, settings: { maxModelSessions: 1 } });
    const talk = say(door, "one");
    await vi.waitFor(() => expect(harness.requests).toHaveLength(1));

    const walking = walk(door);
    await vi.waitFor(async () => {
      const status = said(await command(door, "bumbo", "status"));
      expect(status).toEqual([["ack", expect.stringContaining("Queue: 1")]]);
    });
    const closing = bumbo.close();
    gate.resolve("Done.");

    expect(await walking).toEqual(receipt("Bumbo stopped before the walk ran."));
    await Promise.all([talk, closing]);
    expect(harness.requests).toHaveLength(1);
  });
});
