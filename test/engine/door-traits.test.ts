import { expect, test, vi } from "vitest";
import { fakeDoor } from "../../src/door/fake.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { addAt, say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home } from "../support/daniel.ts";

// What Bumbo does on a door that is not like the one it was first written for.

test("a brief leaves out the items past the door's longest message", async () => {
  const dir = home();
  const items = ["Oil the gate", "Press the leaves", "Mend the fence", "Sweep the step"];
  addAt(dir, "2026-12-17T12:00+08:00", items);
  const door = fakeDoor({ messageLength: 160 });
  await start(dir, fakeClock("2026-12-18T08:00+08:00"), { door });

  expect(texts(door.posts("brief"))).toEqual([
    [
      "**Fri 18 Dec** · Asia/Taipei",
      "**To-do** (4 open)",
      "1. Oil the gate · since Thu 17 Dec",
      "2. Press the leaves · since Thu 17 Dec",
      "…and 2 more: /todo list",
    ].join("\n"),
  ]);

  const { uses } = await command(door, "todo", "list");
  const answer = uses.filter(({ name }) => name === "followUp").map(({ args }) => String(args[0]));
  expect(answer.length).toBeGreaterThan(1);
  expect(answer.every((text) => text.length <= 160)).toBe(true);
});

test("a brief's selects hold as many options as the door's do, each as long as it takes", async () => {
  const dir = home();
  addAt(dir, "2026-12-17T12:00+08:00", ["Oil the gate", "Press the leaves", "Mend the fence"]);
  const door = fakeDoor({ selectOptions: 2, optionLength: 12 });
  await start(dir, fakeClock("2026-12-18T08:00+08:00"), { door });

  const [brief] = door.posts("brief");
  expect(brief?.text.split("\n").at(-1)).toBe("Items past 2: use /todo done <n>");
  const options = [
    { value: "1", label: "1. Oil the …" },
    { value: "2", label: "2. Press th…" },
  ];
  expect(brief?.components?.slice(0, 2)).toMatchObject([
    { kind: "select", options },
    { kind: "select", options },
  ]);
});

test("the typing indicator is shown again 2 seconds before the door's ends", async () => {
  const harness = fakeHarness();
  const gate = Promise.withResolvers<void>();
  harness.script(async () => {
    await gate.promise;
    return "Hello.";
  });
  const clock = fakeClock("2026-12-18T09:00+08:00");
  const door = fakeDoor({ typingLasts: 5000 });
  await start(home(), clock, { door, harness });
  const typed = () => door.calls.filter(({ name }) => name === "typing").length;

  const said = say(door, "Hello");
  await vi.waitFor(() => expect(typed()).toBe(1));
  await clock.advance(2999);
  expect(typed()).toBe(1);
  await clock.advance(1);
  expect(typed()).toBe(2);

  gate.resolve();
  await said;
});
