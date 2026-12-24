import { cpSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { fakeHarness, type Script } from "../../src/harness/fake.ts";
import { HarnessError } from "../../src/harness/port.ts";
import { activity, addAt, say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, DANIEL } from "../support/daniel.ts";
import { commits, emptyDir, freshHome, read } from "../support/home.ts";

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

/** The stored turns of a thread of a home whose Bumbo is closed. */
function storedTurns(dir: string, threadId: string): string[] {
  const db = new DatabaseSync(join(dir, "store", "bumbo.db"));
  const rows = db
    .prepare(
      "SELECT turns.text FROM turns JOIN conversations ON conversations.id = conversation_id WHERE thread_id = ? ORDER BY turns.id",
    )
    .all(threadId);
  db.close();
  return rows.map(({ text }) => String(text));
}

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
  harness.script(
    link,
    async ({ call }) => {
      await call("todo_add", { texts: ["twine"] });
      return link();
    },
    link,
    link,
  );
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
    "Read example[.]com (link removed) first.\n\nChanges: added 33. twine",
  ]);
  expect(texts(door.replies(clean))).toEqual(["Read https://example.com/a first."]);
  harness.forget();
  await say(door, "what did I add?", thread);
  // What a tainted session wrote may be the outside's words, so its receipt is not code's alone.
  expect(harness.requests.at(-1)?.message).toContain(
    '{"role":"tool","origin":"outside","text":"Changes: added 33. twine"}',
  );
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
  const { bumbo, door } = await start(dir, clock, { harness, settings: { maxModelSessions: 1 } });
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
  await bumbo.close();
  // What Daniel says is stored as it arrives, ahead of the answer it waits behind.
  expect(storedTurns(dir, brief?.threadId ?? "")).toEqual(["one", "two", "First.", "Second."]);
});

test("a message still waiting when Bumbo stops is answered at its next start", async () => {
  const dir = home();
  const harness = fakeHarness();
  const gate = Promise.withResolvers<void>();
  harness.script(
    async () => {
      await gate.promise;
      return "First.";
    },
    () => "Second.",
  );
  const clock = fakeClock(NINE);
  const { bumbo, door } = await start(dir, clock, { harness });
  const [brief] = await door.recentOwnPosts("brief", 1);
  const thread = brief?.threadId ?? "";

  const first = say(door, "one", thread);
  await vi.waitFor(() => expect(harness.requests).toHaveLength(1));
  const second = say(door, "two", thread);
  await vi.waitFor(() =>
    expect(door.calls.filter(({ name }) => name === "typing")).toHaveLength(2),
  );
  const closed = bumbo.close();
  gate.resolve();
  await Promise.all([closed, first, second]);
  // The stop waits for the turn that runs and starts no other.
  expect(harness.requests).toHaveLength(1);

  await start(dir, clock, { harness, door });
  await vi.waitFor(() => expect(texts(door.replies(thread))).toEqual(["First.", "Second."]));
  expect(harness.requests[1]).toMatchObject({ resume: "session-1", message: "two" });
});

/** Leaves the jobs of a home whose Bumbo is closed as a process that died in the middle of them. */
function cutOff(dir: string, also = ""): void {
  const db = new DatabaseSync(join(dir, "store", "bumbo.db"));
  db.exec(`UPDATE jobs SET state = 'running'; ${also}`);
  db.close();
}

test("a turn cut off by a crash is answered with an apology, and not run again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const dir = home();
  const harness = fakeHarness();
  harness.script(
    () => "Noted.",
    () => "Again.",
  );
  const clock = fakeClock(NINE);
  const { bumbo, door } = await start(dir, clock, { harness });
  const thread = await say(door, "add twine");
  await bumbo.close();
  // As a process that died in the middle of the turn leaves it.
  cutOff(dir, "DELETE FROM turns WHERE role != 'daniel'");

  const again = await start(dir, clock, { harness, door });
  await vi.waitFor(() =>
    expect(texts(door.replies(thread))).toEqual(["Noted.", cannot("unavailable")]),
  );
  expect(harness.requests).toHaveLength(1);
  // The session may hold half of the turn, so the next one starts another.
  await say(door, "and now?", thread);
  expect(harness.requests[1]).toMatchObject({ resume: undefined });
  await again.bumbo.close();
  expect(activity(dir).map(({ kind }) => kind)).toContain("turn-failed");
});

const addsTwine: Script = async ({ call }) => {
  await call("todo_add", { texts: ["twine"] });
  return "Noted.";
};

test("an answer stored before a crash is posted with its receipt, and no apology", async () => {
  const dir = home();
  const harness = fakeHarness();
  harness.script(addsTwine);
  const clock = fakeClock(NINE);
  const { bumbo, door } = await start(dir, clock, { harness });
  const thread = await say(door, "add twine");
  await bumbo.close();
  // As a process that died once the answer was stored, before the thread had it for certain.
  cutOff(dir);

  const again = await start(dir, clock, { harness, door });
  const answer = "Noted.\n\nChanges: added 33. twine";
  await vi.waitFor(() => expect(texts(door.replies(thread))).toEqual([answer, answer]));
  await again.bumbo.close();

  expect(harness.requests).toHaveLength(1);
  expect(storedTurns(dir, thread)).toEqual(["add twine", "Noted.", "Changes: added 33. twine"]);
  expect(activity(dir).map(({ kind }) => kind)).not.toContain("turn-failed");
});

test("a turn cut off after it changed the list says what it changed, to Daniel and the replay", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const dir = home();
  const died = emptyDir();
  const harness = fakeHarness();
  harness.script(
    async ({ call }) => {
      await call("todo_add", { texts: ["twine"] });
      // The home as a process that died here leaves it: the tool's change made, and no answer yet.
      cpSync(dir, died, { recursive: true });
      return "Noted.";
    },
    () => "Twine.",
  );
  const clock = fakeClock(NINE);
  const { bumbo, door } = await start(dir, clock, { harness });
  const thread = await say(door, "add twine");
  await bumbo.close();

  await start(died, clock, { harness, door });
  const apology = `${cannot("unavailable")}\n\nChanges: added 33. twine`;
  await vi.waitFor(() => expect(texts(door.replies(thread)).at(-1)).toBe(apology));
  expect(harness.requests).toHaveLength(1);
  await say(door, "what did I add?", thread);

  expect(harness.requests[1]?.message.split("\n")).toEqual([
    "The conversation so far, one turn on each line with its role and origin:",
    '{"role":"daniel","origin":"daniel","text":"add twine"}',
    `{"role":"bumbo","origin":"code","text":${JSON.stringify(cannot("unavailable"))}}`,
    '{"role":"tool","origin":"code","text":"Changes: added 33. twine"}',
    "",
    "Daniel's message now:",
    "what did I add?",
  ]);
});

test("a message whose thread or answer cannot be posted leaves a line in #activity", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const dir = home();
  const harness = fakeHarness();
  const { bumbo, door } = await start(dir, fakeClock(NINE), { harness });
  const [brief] = await door.recentOwnPosts("brief", 1);
  harness.script(() => {
    // The line in #activity and the answer in the thread.
    door.failNext(2);
    return Promise.reject(new HarnessError("refused"));
  });

  await say(door, "add twine", brief?.threadId);
  door.failNext(1);
  await door.raise({ kind: "message", userId: DANIEL, text: "add a mole" });
  await bumbo.close();

  expect(harness.requests).toHaveLength(1);
  const kinds = activity(dir).map(({ kind }) => String(kind));
  expect(kinds.filter((kind) => kind.endsWith("-failed"))).toEqual([
    "turn-failed",
    "reply-failed",
    "thread-failed",
  ]);
});

test("a turn that failed leaves no session to resume, on any harness", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const harness = fakeHarness();
  harness.script(
    () => "Noted.",
    () => Promise.reject(new HarnessError("refused")),
    () => "Twine.",
  );
  const { door } = await start(home(), fakeClock(NINE), { harness });
  const thread = await say(door, "the frost is coming");
  await say(door, "and twine", thread);
  await say(door, "what did I say?", thread);

  expect(harness.requests[2]).toMatchObject({ resume: undefined });
  expect(harness.requests[2]?.message).toContain('"text":"and twine"');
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
