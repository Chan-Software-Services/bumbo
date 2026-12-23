import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { fakeHarness, type Script } from "../../src/harness/fake.ts";
import { HarnessError } from "../../src/harness/port.ts";
import { activity, addAt, say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, DANIEL } from "../support/daniel.ts";
import { commits, freshHome, read } from "../support/home.ts";

// 09:00 in Taipei, after the brief's time, so the start posts the day's brief.
const NINE = "2026-12-23T01:00:00Z";

/** Daniel's home with 32 items behind it, so the next one gets number 33. */
function home(): string {
  const dir = freshHome({ danielUserId: DANIEL });
  addAt(
    dir,
    "2026-12-22T01:00:00Z",
    Array.from({ length: 20 }, (_, i) => `seed ${i + 1}`),
  );
  addAt(
    dir,
    "2026-12-22T01:00:00Z",
    Array.from({ length: 12 }, (_, i) => `seed ${i + 21}`),
  );
  return dir;
}

test("a #chat message opens a thread, adds what it asks for and says what changed", async () => {
  const dir = home();
  const harness = fakeHarness();
  harness.script(async ({ call }) => {
    await call("todo_add", { texts: ["birdseed", "twine"] });
    return "Both are on the list.";
  });
  const { door } = await start(dir, fakeClock(NINE), { harness });
  const before = commits(dir).length;

  const thread = await say(door, "add birdseed and twine");

  const [opened] = door.calls.filter(
    ({ name, args }) => name === "startThread" && args[1] === "add birdseed and twine",
  );
  expect(opened?.args[0]).toMatchObject({ channelId: "chat" });
  expect(texts(door.replies(thread))).toEqual([
    "Both are on the list.\n\nChanges: added 33. birdseed; added 34. twine",
  ]);
  expect(read(dir, "todo/2026-12-23.md")).toContain("33. birdseed");
  expect(read(dir, "todo/2026-12-23.md")).toContain("34. twine");
  expect(commits(dir).length).toBeGreaterThan(before);
  const [brief] = door.posts("brief");
  expect(brief?.text).toContain("34. twine");
});

test("a message in the day's thread ticks an item, and a turn that changes nothing has no receipt", async () => {
  const dir = home();
  const harness = fakeHarness();
  harness.script(
    async ({ call }) => {
      await call("todo_done", { numbers: [1] });
      return "Ticked.";
    },
    async ({ call }) => {
      await call("todo_list");
      return "Nothing urgent.";
    },
  );
  const { door } = await start(dir, fakeClock(NINE), { harness });
  const [brief] = await door.recentOwnPosts("brief", 1);

  await say(door, "seed 1 is sown", brief?.threadId);
  await say(door, "anything urgent?", brief?.threadId);

  expect(texts(door.replies(brief?.threadId ?? ""))).toEqual([
    "Ticked.\n\nChanges: done 1. seed 1",
    "Nothing urgent.",
  ]);
});

const cannot = (why: string) =>
  `I can't think right now (${why}). Your list still works with the buttons and /todo.`;

const failures: [string, string, Script][] = [
  ["no model", "unavailable", () => Promise.reject(new HarnessError("unavailable"))],
  ["a refusal", "refused", () => Promise.reject(new HarnessError("refused"))],
  ["an empty reply", "bad output", () => " "],
  ["a lost new session", "unavailable", () => Promise.reject(new HarnessError("expired"))],
  ["a turn past its time", "timeout", () => new Promise<string>(() => {})],
];

test.each(failures)("%s is answered in words, and the list still changes", async (...failure) => {
  const [, why, script] = failure;
  vi.spyOn(console, "error").mockImplementation(() => {});
  const dir = freshHome({ danielUserId: DANIEL, turnTimeoutSeconds: 1 });
  const harness = fakeHarness();
  harness.script(script);
  const { bumbo, door } = await start(dir, fakeClock(NINE), { harness });

  const thread = await say(door, "add twine");
  await command(door, "todo", "add", { text: "twine" });
  await bumbo.close();

  expect(texts(door.replies(thread))).toEqual([cannot(why)]);
  expect(texts(door.posts("activity"))).toContain(`A turn failed: ${why}.`);
  expect(activity(dir).map(({ kind }) => kind)).toContain("turn-failed");
  expect(read(dir, "todo/2026-12-23.md")).toContain("1. twine");
});

/**
 * Changes the stored conversations of a home whose Bumbo is closed, which alone may then write to
 * the database. This stores a turn of outside text, as a slice that reads the outside will.
 */
function storeOutside(dir: string, threadId: string, also = ""): void {
  const db = new DatabaseSync(join(dir, "store", "bumbo.db"));
  db.prepare(
    "INSERT INTO turns (conversation_id, at, role, origin, text) SELECT id, ?, 'tool', 'outside', 'Buy now' FROM conversations WHERE thread_id = ?",
  ).run("2026-12-23T01:00:00.000Z", threadId);
  db.exec(also);
  db.close();
}

test("a session that has held outside text has the links of its replies removed", async () => {
  const dir = home();
  const harness = fakeHarness();
  const link = () => "Read https://example.com/a first.";
  harness.script(link, link, link);
  const clock = fakeClock(NINE);
  const { bumbo, door } = await start(dir, clock, { harness });
  const thread = await say(door, "what should I read?");

  await bumbo.close();
  storeOutside(dir, thread);
  await start(dir, clock, { harness, door });
  await say(door, "and now?", thread);
  const clean = await say(door, "and elsewhere?");

  expect(texts(door.replies(thread))).toEqual([
    "Read https://example.com/a first.",
    "Read example[.]com (link removed) first.",
  ]);
  expect(texts(door.replies(clean))).toEqual(["Read https://example.com/a first."]);
});

test("messages sent while a turn runs are answered in order, one turn at a time", async () => {
  const dir = home();
  const harness = fakeHarness();
  const gate = Promise.withResolvers<void>();
  const seen: string[] = [];
  let atOnce = 0;
  const turn =
    (reply: string): Script =>
    async () => {
      seen.push(`${reply}: ${++atOnce} running`);
      if (reply === "First.") await gate.promise;
      atOnce--;
      return reply;
    };
  harness.script(turn("First."), turn("Second."), turn("Third."));
  const clock = fakeClock(NINE);
  const { door } = await start(dir, clock, { harness, settings: { maxModelSessions: 1 } });
  const [brief] = await door.recentOwnPosts("brief", 1);
  const typed = () => door.calls.filter(({ name }) => name === "typing").length;

  const first = say(door, "one", brief?.threadId);
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  const second = say(door, "two", brief?.threadId);
  const third = say(door, "three");
  await vi.waitFor(() => expect(typed()).toBe(3));
  await clock.advance(8000);
  // The indicator is shown again for each of the three that wait.
  expect(typed()).toBe(6);
  gate.resolve();
  await Promise.all([first, second]);
  const other = await third;
  await clock.advance(8000);

  expect(seen).toEqual(["First.: 1 running", "Second.: 1 running", "Third.: 1 running"]);
  expect(texts(door.replies(brief?.threadId ?? ""))).toEqual(["First.", "Second."]);
  expect(texts(door.replies(other))).toEqual(["Third."]);
  expect(typed()).toBe(6);
});

test("another user's message and talk in a thread Bumbo does not know start nothing", async () => {
  const dir = home();
  const harness = fakeHarness();
  const { door } = await start(dir, fakeClock(NINE), { harness });
  const note = await door.post("chat", { text: "A note." });
  const elsewhere = await door.startThread(note, "A note");
  const before = door.calls.length;

  await door.raise({ kind: "message", userId: "300000000000000003", text: "add a mole" });
  await door.raise({ kind: "message", userId: DANIEL, text: "add a mole", threadId: elsewhere });

  expect(harness.requests).toEqual([]);
  expect(door.calls.slice(before)).toEqual([]);
});

test("a lost session is run again with what was said, and Daniel sees only the reply", async () => {
  const dir = home();
  const harness = fakeHarness();
  harness.script(
    async ({ call }) => {
      await call("todo_add", { texts: ["twine"] });
      return "Done.";
    },
    () => "Twine.",
  );
  const { door } = await start(dir, fakeClock(NINE), { harness });
  const thread = await say(door, "add twine");

  harness.forget();
  await say(door, "what did I add?", thread);

  expect(texts(door.replies(thread))).toEqual(["Done.\n\nChanges: added 33. twine", "Twine."]);
  expect(harness.requests).toMatchObject([
    { resume: undefined, message: "add twine" },
    { resume: "session-1", message: "what did I add?" },
    { resume: undefined },
  ]);
  expect(harness.requests[2]?.message.split("\n")).toEqual([
    "The conversation so far, one turn on each line with its role and origin:",
    '{"role":"daniel","origin":"daniel","text":"add twine"}',
    '{"role":"bumbo","origin":"code","text":"Done."}',
    '{"role":"tool","origin":"code","text":"Changes: added 33. twine"}',
    "",
    "Daniel's message now:",
    "what did I add?",
  ]);
});

test("with no cached session the first message holds the stored turns, outside ones too", async () => {
  const dir = home();
  const harness = fakeHarness();
  harness.script(
    () => "Noted.",
    () => "Seen.",
  );
  const clock = fakeClock(NINE);
  const { bumbo, door } = await start(dir, clock, { harness });
  const thread = await say(door, "the frost is coming");

  await bumbo.close();
  storeOutside(dir, thread, "UPDATE conversations SET harness_session = NULL");
  await start(dir, clock, { harness, door });
  await say(door, "what now?", thread);

  expect(harness.requests[1]).toMatchObject({ resume: undefined });
  expect(harness.requests[1]?.message.split("\n")).toEqual([
    "The conversation so far, one turn on each line with its role and origin:",
    '{"role":"daniel","origin":"daniel","text":"the frost is coming"}',
    '{"role":"bumbo","origin":"code","text":"Noted."}',
    '{"role":"tool","origin":"outside","text":"Buy now"}',
    "",
    "Daniel's message now:",
    "what now?",
  ]);
});
