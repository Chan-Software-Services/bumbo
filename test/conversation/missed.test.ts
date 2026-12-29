// What Daniel wrote while Bumbo was away: it is answered when Bumbo is back.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import type { MessageRef } from "../../src/door/port.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { RESTORE_MARKER, RESTORED_WINDOW, windowText } from "../../src/store/restored.ts";
import { activity, say, start, texts } from "../support/bumbo.ts";
import { type FakeClock, fakeClock } from "../support/clock.ts";
import { DANIEL } from "../support/daniel.ts";
import { freshHome } from "../support/home.ts";

// 09:00 in Taipei, after the brief's time.
const NINE = "2026-12-23T01:00:00Z";
const MINUTE = 60_000;
const APOLOGY = /^I can't think right now \(unavailable\)/;

/** A home whose Bumbo runs for a test to stop, and a harness that answers `… it is.` to `add …`. */
async function running() {
  const dir = freshHome({ danielUserId: DANIEL });
  const clock = fakeClock(NINE);
  const harness = fakeHarness();
  const answer = async ({ request }: { request: { message: string } }) =>
    `${request.message.split("add ").at(-1)?.trim()} it is.`;
  harness.script(...Array.from({ length: 9 }, () => answer));
  const { bumbo, door } = await start(dir, clock, { harness });
  const write = async (text: string, threadId?: string) => {
    await clock.advance(MINUTE);
    return door.write({ userId: DANIEL, text, threadId });
  };
  return { dir, clock, harness, door, bumbo, write };
}

/** Lets what a start began come to its end, for a test that nothing more is said. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Changes the database of a home whose Bumbo is closed. */
function change(dir: string, sql: string, ...values: string[]): void {
  const db = new DatabaseSync(join(dir, "store", "bumbo.db"));
  db.prepare(sql).run(...values);
  db.close();
}

/** Has a job of a closed Bumbo be one that its stop left, before its answer was stored. */
const UNANSWERED =
  "UPDATE jobs SET state = 'queued', payload = json_remove(payload, '$.answer', '$.changes')";

/** Something that a test holds back until it lets it go. */
function hold() {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  return { held, letGo };
}

/**
 * An update that goes back: `release` runs on the home, then the database is again what it was, with
 * what the updater leaves in it. `window` is false when the updater could not tell it.
 */
async function rolledBack(
  { dir, clock }: { dir: string; clock: FakeClock },
  release: () => Promise<void>,
  window = true,
): Promise<void> {
  const file = join(dir, "store", "bumbo.db");
  const saved = readFileSync(file);
  const from = clock.now();
  await release();
  for (const beside of ["-wal", "-shm"]) rmSync(`${file}${beside}`, { force: true });
  writeFileSync(file, saved);
  const set = "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)";
  change(dir, set, RESTORE_MARKER, "attempt-1");
  if (window) {
    change(dir, set, RESTORED_WINDOW, windowText("attempt-1", { from, to: clock.now() }));
  }
}

/** What Bumbo said on each of the messages in `#chat`, once it has said something on all of them. */
async function threadsOn(door: FakeDoor, refs: MessageRef[]): Promise<string[][]> {
  return Promise.all(
    refs.map(({ messageId }) =>
      vi.waitFor(async () => {
        const listed = await door.writtenSince(new Date(0));
        const thread = listed.find(({ ref }) => ref.messageId === messageId)?.threadId;
        const said = thread ? texts(door.replies(thread)) : [];
        expect(said, `the answer to message ${messageId}`).not.toEqual([]);
        return said;
      }),
    ),
  );
}

test("what Daniel wrote while Bumbo was stopped is answered once it is up, oldest first", async () => {
  const dir = freshHome({ danielUserId: DANIEL });
  const clock = fakeClock(NINE);
  const harness = fakeHarness();
  const { bumbo, door } = await start(dir, clock, { harness });
  await bumbo.close();

  await clock.advance(60_000);
  const first = door.write({ userId: DANIEL, text: "add birdseed" });
  await clock.advance(60_000);
  const second = door.write({ userId: DANIEL, text: "add twine" });
  harness.script(async () => "Birdseed it is.");
  harness.script(async () => "Twine it is.");
  await start(dir, clock, { door, harness });

  const answers = await threadsOn(door, [first, second]);
  expect(answers).toEqual([["Birdseed it is."], ["Twine it is."]]);
});

test("the first start answers nothing that was written before it", async () => {
  const dir = freshHome({ danielUserId: DANIEL });
  const clock = fakeClock(NINE);
  const door = fakeDoor();
  door.now = clock.now;
  door.write({ userId: DANIEL, text: "add birdseed" });
  await clock.advance(MINUTE);
  const { harness } = await start(dir, clock, { door });
  await settled();
  expect(harness.requests).toEqual([]);
});

test("a second start answers nothing twice", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const missed = await write("add birdseed");
  const again = await start(dir, clock, { door, harness });
  await threadsOn(door, [missed]);
  const { ref: live } = await door.raise({ kind: "message", userId: DANIEL, text: "add twine" });
  await again.bumbo.close();
  await start(dir, clock, { door, harness });
  await settled();
  expect(await threadsOn(door, [missed, live as MessageRef])).toEqual([
    ["birdseed it is."],
    ["twine it is."],
  ]);
  expect(harness.requests).toHaveLength(2);
});

test("the same message live and caught up is answered once", async () => {
  const { harness, door, write } = await running();
  const { ref } = await door.raise({ kind: "message", userId: DANIEL, text: "add birdseed" });
  const missed = await write("add twine");
  await door.raise({ kind: "gap" });
  await door.raise({ kind: "gap" });
  expect(await threadsOn(door, [ref as MessageRef, missed])).toEqual([
    ["birdseed it is."],
    ["twine it is."],
  ]);
  expect(harness.requests).toHaveLength(2);
});

test("a message caught up and then handed on live is answered once", async () => {
  const dir = freshHome({ danielUserId: DANIEL });
  const clock = fakeClock(NINE);
  const door = fakeDoor();
  let hand: Parameters<FakeDoor["connect"]>[0] = async () => {};
  const { connect } = door;
  door.connect = (onEvent) => {
    hand = onEvent;
    return connect(onEvent);
  };
  const harness = fakeHarness();
  harness.script(async () => "Noted.");
  await start(dir, clock, { door, harness });
  await clock.advance(MINUTE);
  const ref = door.write({ userId: DANIEL, text: "add birdseed" });
  await door.raise({ kind: "gap" });
  await hand({
    kind: "message",
    userId: DANIEL,
    ref,
    at: clock.now(),
    text: "add birdseed",
    topLevel: true,
  });
  expect(await threadsOn(door, [ref])).toEqual([["Noted."]]);
  expect(harness.requests).toHaveLength(1);
});

test("a crash between the thread and the record: the message is answered in that thread", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const missed = await write("add birdseed");
  await door.startThread(missed, "add birdseed");
  await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [missed])).toEqual([["birdseed it is."]]);
});

test("a crash after it was recorded and before its turn ended: an apology, and no second turn", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const missed = await write("add birdseed");
  const again = await start(dir, clock, { door, harness });
  await threadsOn(door, [missed]);
  await again.bumbo.close();
  change(dir, "UPDATE jobs SET state = 'running'");
  change(dir, "DELETE FROM turns WHERE role != 'daniel'");
  await start(dir, clock, { door, harness });
  await vi.waitFor(async () => expect((await threadsOn(door, [missed]))[0]).toHaveLength(2));
  await settled();
  expect(await threadsOn(door, [missed])).toEqual([
    ["birdseed it is.", expect.stringMatching(APOLOGY)],
  ]);
  expect(harness.requests).toHaveLength(1);
});

test("what Daniel wrote in a thread is answered in it, and only where Bumbo listens", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  const thread = await say(door, "add birdseed");
  await bumbo.close();
  await write("add twine", thread);
  // A thread that Daniel opened by themselves, a stranger and an empty text.
  const alone = await door.startThread(await door.post("activity", { text: "Started." }), "alone");
  await write("add salt", alone);
  door.write({ userId: "someone-else", text: "add pepper" });
  door.write({ userId: DANIEL, text: "  " });
  await start(dir, clock, { door, harness });
  await vi.waitFor(() =>
    expect(texts(door.replies(thread))).toEqual(["birdseed it is.", "twine it is."]),
  );
  await settled();
  expect(harness.requests).toHaveLength(2);
  expect(door.replies(alone)).toEqual([]);
});

test("what arrives while Bumbo catches up is answered after what it missed", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const missed = await write("add birdseed");
  const { writtenSince } = door;
  const { held, letGo: list } = hold();
  door.writtenSince = async (since) => {
    await held;
    return writtenSince(since);
  };
  await start(dir, clock, { door, harness });
  const live = door.raise({ kind: "message", userId: DANIEL, text: "add twine" });
  await settled();
  expect(harness.requests).toEqual([]);
  list();
  const { ref } = await live;
  expect(await threadsOn(door, [missed, ref as MessageRef])).toEqual([
    ["birdseed it is."],
    ["twine it is."],
  ]);
  expect(harness.requests.map(({ message }) => message.includes("twine"))).toEqual([false, true]);
});

test("messages older than a day are told of once, with the first of them linked", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const old = await write("add birdseed");
  await write("add twine");
  await clock.advance(25 * 60 * MINUTE);
  const recent = await write("add salt");
  const { post } = door;
  door.post = async (channel, message) => {
    if (channel === "needsYou") throw new Error("No post");
    return post(channel, message);
  };
  const again = await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [recent])).toEqual([["salt it is."]]);
  const told = () => door.posts("needsYou").filter(({ text }) => text.includes("more than a day"));
  // The post failed, and a later minute tells it.
  await settled();
  expect(told()).toEqual([]);
  door.post = post;
  await clock.advance(MINUTE);
  await vi.waitFor(() => expect(told()).toHaveLength(1));
  expect(told()).toMatchObject([
    {
      allowedMentions: { users: [DANIEL] },
      text:
        `${door.traits.mention(DANIEL)} ` +
        "While I was away you wrote 2 messages that are more than a day old, so I did not answer " +
        "them. Write again what you still need. The first of them:",
      link: old,
    },
  ]);
  await again.bumbo.close();
  await start(dir, clock, { door, harness });
  await settled();
  expect(told()).toHaveLength(1);
  expect(harness.requests).toHaveLength(1);
});

test("messages set aside while Daniel is told of others are told of after them", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const old = await write("add birdseed");
  await clock.advance(25 * 60 * MINUTE);
  const { post, writtenSince } = door;
  const isNotice = ({ text }: { text: string }) => text.includes("more than a day");
  door.post = async (channel, message) => {
    if (isNotice(message)) throw new Error("No post");
    return post(channel, message);
  };
  const again = await start(dir, clock, { door, harness });
  await settled();
  await again.bumbo.close();
  const second = await write("add twine");
  await clock.advance(25 * 60 * MINUTE);

  const listing = hold();
  const posting = hold();
  door.writtenSince = async (since) => {
    await listing.held;
    return writtenSince(since);
  };
  door.post = async (channel, message) => {
    if (isNotice(message)) await posting.held;
    return post(channel, message);
  };
  const starting = start(dir, clock, { door, harness });
  await settled();
  listing.letGo();
  await settled();
  posting.letGo();
  await starting;
  await clock.advance(MINUTE);
  await settled();
  expect(door.posts("needsYou").filter(isNotice)).toMatchObject([
    { text: expect.stringContaining("you wrote a message that is"), link: old },
    { text: expect.stringContaining("you wrote a message that is"), link: second },
  ]);
  expect(harness.requests).toEqual([]);
});

test("in quiet hours old messages are told of once, and their end pings with a short line", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  await write("add birdseed");
  // 23:01 in Taipei on the next day.
  await clock.advance(38 * 60 * MINUTE);
  await start(dir, clock, { door, harness });
  await settled();
  const told = () => door.posts("needsYou").filter(({ text }) => text.includes("more than a day"));
  expect(told()).toHaveLength(1);
  await clock.advance(10 * 60 * MINUTE);
  await settled();
  expect(told()).toHaveLength(1);
  expect(texts(door.posts("needsYou"))).toContainEqual(
    expect.stringContaining("Some of what you wrote was too old to answer."),
  );
});

test("a listing that fails is tried again, then said, and what was missed is still answered", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const missed = await write("add birdseed");
  const { writtenSince } = door;
  let asked = 0;
  door.writtenSince = async () => {
    asked += 1;
    throw new Error("The door is not there");
  };
  const again = await start(dir, clock, { door, harness });
  await vi.waitFor(() => expect(asked).toBe(1));
  for (let tries = 2; tries <= 5; tries += 1) {
    await clock.advance(15_000);
    await vi.waitFor(() => expect(asked).toBeGreaterThanOrEqual(tries));
  }
  await settled();
  // A message that is taken in now does not hide that the one before it is still owed.
  await door.raise({ kind: "message", userId: DANIEL, text: "add twine" });
  door.writtenSince = writtenSince;
  await clock.advance(MINUTE);
  expect(await threadsOn(door, [missed])).toEqual([["birdseed it is."]]);
  await again.bumbo.close();
  expect(activity(dir).filter(({ kind }) => kind === "catch-up-failed")).toHaveLength(1);
});

test("one message whose thread does not open holds up no other, and is answered later", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const stuck = await write("add birdseed");
  const other = await write("add twine");
  const { startThread } = door;
  door.startThread = async (ref, name) => {
    if (ref.messageId === stuck.messageId) throw new Error("No thread");
    return startThread(ref, name);
  };
  const again = await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [other])).toEqual([["twine it is."]]);
  await clock.advance(MINUTE);
  await clock.advance(MINUTE);
  door.startThread = startThread;
  await clock.advance(MINUTE);
  expect(await threadsOn(door, [stuck])).toEqual([["birdseed it is."]]);
  await again.bumbo.close();
  expect(activity(dir).filter(({ kind }) => kind === "thread-failed")).toHaveLength(1);
  expect(texts(door.posts("activity"))).toContainEqual(
    expect.stringContaining("no answer yet: its thread could not be opened. It is tried again"),
  );
});

test("a message that an older release answered in between is not answered again", async () => {
  const { dir, clock, harness, door, bumbo } = await running();
  await clock.advance(MINUTE);
  const { ref } = await door.raise({ kind: "message", userId: DANIEL, text: "add birdseed" });
  await bumbo.close();
  // It stored the turn, and knows of no record of the message.
  change(dir, "DELETE FROM messages");
  await start(dir, clock, { door, harness });
  await settled();
  expect(await threadsOn(door, [ref as MessageRef])).toEqual([["birdseed it is."]]);
  expect(harness.requests).toHaveLength(1);
});

test("a message that Daniel edited after an older release answered it is not answered again", async () => {
  const { dir, clock, harness, door, bumbo } = await running();
  await clock.advance(MINUTE);
  const { ref } = await door.raise({ kind: "message", userId: DANIEL, text: "add birdseed" });
  const [listed] = await door.writtenSince(new Date(0));
  const thread = String(listed?.threadId);
  await clock.advance(MINUTE);
  const reply = await door.raise({
    kind: "message",
    userId: DANIEL,
    text: "add twine",
    threadId: thread,
  });
  await bumbo.close();
  change(dir, "DELETE FROM messages");
  door.rewrite(ref as MessageRef, "add bird seed");
  door.rewrite(reply.ref as MessageRef, "add thick twine");
  // Nobody was there to store this one.
  await clock.advance(MINUTE);
  const missed = door.write({ userId: DANIEL, text: "add slat", threadId: thread });
  door.rewrite(missed, "add salt");
  await start(dir, clock, { door, harness });
  await vi.waitFor(() => expect(door.replies(thread)).toHaveLength(3));
  await settled();
  expect(texts(door.replies(thread))).toEqual(["birdseed it is.", "twine it is.", "salt it is."]);
  expect(harness.requests).toHaveLength(3);
});

test("after a rollback, what an older release stored is not stored or apologised for twice", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await clock.advance(MINUTE);
  const answered = await say(door, "add birdseed");
  const left = await write("add twine");
  await door.raise({ kind: "gap" });
  await threadsOn(door, [left]);
  await bumbo.close();
  const listed = await door.writtenSince(new Date(0));
  const leftThread = String(listed.find(({ ref }) => ref.messageId === left.messageId)?.threadId);
  const unposted = listed.find(({ own, ref }) => own && ref.channelId === leftThread);
  door.remove(unposted?.ref as MessageRef);
  change(dir, "DELETE FROM messages");
  change(dir, `${UNANSWERED} WHERE json_extract(payload, '$.threadId') = ?`, leftThread);
  change(dir, "DELETE FROM turns WHERE text = 'twine it is.'");
  door.rewrite(left, "add thick twine");
  await rolledBack({ dir, clock }, async () => clock.advance(MINUTE), false);
  await start(dir, clock, { door, harness });
  await vi.waitFor(() => expect(door.replies(leftThread)).not.toEqual([]));
  await settled();
  expect(texts(door.replies(leftThread))).toEqual([expect.stringMatching(APOLOGY)]);
  expect(texts(door.replies(answered))).toEqual(["birdseed it is."]);
  expect(harness.requests).toHaveLength(2);
  // Its session has all that was said.
  await say(door, "add rice", answered);
  expect(harness.requests.at(-1)).toMatchObject({ resume: "session-1", message: "add rice" });
});

test("after a rollback, what the release that is gone answered is left as it is", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  const thread = await say(door, "add birdseed");
  await bumbo.close();
  let missed: MessageRef | undefined;
  await rolledBack({ dir, clock }, async () => {
    const failed = await start(dir, clock, { door, harness });
    missed = await write("add twine");
    await door.raise({ kind: "gap" });
    await say(door, "add salt", thread);
    await failed.bumbo.close();
  });
  const after = await write("add pepper");
  await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [missed as MessageRef, after])).toEqual([
    ["twine it is."],
    ["pepper it is."],
  ]);
  expect(texts(door.replies(thread))).toEqual(["birdseed it is.", "salt it is."]);
  expect(harness.requests).toHaveLength(4);
  // The conversation goes on with what was said in it, though its database had lost it.
  await say(door, "add rice", thread);
  expect(harness.requests.at(-1)).toMatchObject({
    resume: undefined,
    message: expect.stringContaining("salt it is."),
  });
});

test("after a rollback, what the release that is gone left unanswered gets an apology and no turn", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  // Bumbo was stopped, and the release that is gone had not run: it is answered as ever.
  const before = await write("add rice");
  await clock.advance(MINUTE);
  const inWindow: MessageRef[] = [];
  await rolledBack({ dir, clock }, async () => {
    inWindow.push(await write("add birdseed"), await write("add twine"));
    await door.startThread(inWindow[1] as MessageRef, "add twine");
    await clock.advance(MINUTE);
  });
  const after = await write("add salt");
  const again = await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [before, ...inWindow, after])).toEqual([
    ["rice it is."],
    [expect.stringMatching(APOLOGY)],
    [expect.stringMatching(APOLOGY)],
    ["salt it is."],
  ]);
  expect(harness.requests).toHaveLength(2);
  await again.bumbo.close();
  // It is told once, though Bumbo starts again.
  const posted = door.calls.filter(({ name }) => name === "reply").length;
  await start(dir, clock, { door, harness });
  await settled();
  expect(door.calls.filter(({ name }) => name === "reply")).toHaveLength(posted);
});

test("after a rollback, one answer to two messages names both as not finished", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  const thread = await say(door, "add birdseed");
  await bumbo.close();
  await rolledBack({ dir, clock }, async () => {
    await write("add twine", thread);
    await write("add salt", thread);
    await door.reply(thread, { text: "Added." });
    await clock.advance(MINUTE);
  });
  await start(dir, clock, { door, harness });
  await vi.waitFor(() => expect(door.replies(thread)).toHaveLength(3));
  expect(door.replies(thread).at(-1)?.text).toMatch(
    /^I can't think right now.*\n\nI did not finish: "add twine", "add salt"\.$/,
  );
  await settled();
  expect(door.replies(thread)).toHaveLength(3);
  expect(harness.requests).toHaveLength(1);
});

test("after a rollback, a message whose thread does not open at first still gets no turn", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  let missed: MessageRef | undefined;
  await rolledBack({ dir, clock }, async () => {
    missed = await write("add birdseed");
    await clock.advance(MINUTE);
  });
  const { startThread } = door;
  door.startThread = async () => {
    door.startThread = startThread;
    throw new Error("No thread");
  };
  await start(dir, clock, { door, harness });
  await settled();
  await clock.advance(MINUTE);
  expect(await threadsOn(door, [missed as MessageRef])).toEqual([[expect.stringMatching(APOLOGY)]]);
  await clock.advance(MINUTE);
  await settled();
  expect(await threadsOn(door, [missed as MessageRef])).toHaveLength(1);
  expect(harness.requests).toEqual([]);
});

test("after a rollback, the answer to a question that was still queued is known to the next turn", async () => {
  const { dir, clock, harness, door, bumbo } = await running();
  await clock.advance(MINUTE);
  const thread = await say(door, "add birdseed");
  await clock.advance(MINUTE);
  await say(door, "add twine", thread);
  await bumbo.close();
  // The saved database had it queued, and the answer in the thread is the release's that is gone.
  change(dir, `${UNANSWERED} WHERE id = (SELECT max(id) FROM jobs)`);
  change(dir, "DELETE FROM turns WHERE text = 'twine it is.'");
  await rolledBack({ dir, clock }, async () => clock.advance(MINUTE));
  await start(dir, clock, { door, harness });
  await settled();
  expect(texts(door.replies(thread))).toEqual(["birdseed it is.", "twine it is."]);
  await say(door, "add salt", thread);
  expect(harness.requests).toHaveLength(3);
  const { resume, message } = harness.requests.at(-1) as { resume?: string; message: string };
  expect(resume).toBeUndefined();
  for (const each of ["add twine", "birdseed it is.", "twine it is."]) {
    expect(message.split(each), each).toHaveLength(2);
  }
});

test("after a rollback, an answer that the saved database has is not stored again", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  await clock.advance(MINUTE);
  const thread = await say(door, "add birdseed");
  await bumbo.close();
  // It was stored and not yet posted.
  change(dir, "UPDATE jobs SET state = 'queued'");
  await rolledBack({ dir, clock }, async () => {
    await write("add twine", thread);
    await door.reply(thread, { text: "twine it is." });
    await clock.advance(MINUTE);
  });
  // The thread has the answers in the order of the questions, both after the second.
  const [first] = (await door.writtenSince(new Date(0))).filter(({ own }) => own);
  door.remove(first?.ref as MessageRef);
  const [second] = (await door.writtenSince(new Date(0))).filter(({ own }) => own);
  door.remove(second?.ref as MessageRef);
  await door.reply(thread, { text: "birdseed it is." });
  await door.reply(thread, { text: "twine it is." });
  await clock.advance(MINUTE);
  await start(dir, clock, { door, harness });
  await settled();
  await say(door, "add salt", thread);
  const message = String(harness.requests.at(-1)?.message);
  expect(message.split("birdseed it is.")).toHaveLength(2);
  expect(message.split("twine it is.")).toHaveLength(2);
});

test("after a rollback, an answer that was split is known to the next turn whole", async () => {
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  let thread = "";
  await rolledBack({ dir, clock }, async () => {
    thread = await door.startThread(await write("add birdseed"), "add birdseed");
    await door.reply(thread, { text: `The first half.${" more".repeat(380)}` });
    await door.reply(thread, { text: "The second half." });
    await clock.advance(MINUTE);
  });
  await start(dir, clock, { door, harness });
  await settled();
  await say(door, "add salt", thread);
  expect(door.replies(thread)).toHaveLength(3);
  const message = String(harness.requests.at(-1)?.message);
  expect(message).toContain("The first half.");
  expect(message).toContain("The second half.");
});

test("a window that cannot be read: each message in doubt gets an apology and no turn", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  const before = await write("add rice");
  await rolledBack({ dir, clock }, async () => {}, false);
  const after = await write("add salt");
  await clock.advance(MINUTE);
  await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [before, after])).toEqual([
    [expect.stringMatching(APOLOGY)],
    [expect.stringMatching(APOLOGY)],
  ]);
  expect(harness.requests).toEqual([]);
});

test("after a rollback, a question that was still queued is not answered a second time", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await clock.advance(MINUTE);
  const { ref } = await door.raise({ kind: "message", userId: DANIEL, text: "add birdseed" });
  const other = await write("add twine");
  await door.raise({ kind: "gap" });
  await bumbo.close();
  // Both were queued when the database was saved, and the release that is gone answered one.
  change(dir, "UPDATE jobs SET state = 'queued'");
  change(dir, "DELETE FROM turns WHERE role != 'daniel'");
  const [answer] = door.calls.filter(({ name }) => name === "reply").slice(-1);
  const twine = String(answer?.args[0]);
  const lists = door.writtenSince;
  door.writtenSince = async (since) =>
    (await lists(since)).filter(({ ref, own }) => !(own && ref.channelId === twine));
  await rolledBack({ dir, clock }, async () => clock.advance(MINUTE));
  await start(dir, clock, { door, harness });
  await vi.waitFor(() => expect(door.replies(twine)).toHaveLength(2));
  await settled();
  door.writtenSince = lists;
  expect(await threadsOn(door, [ref as MessageRef, other])).toEqual([
    ["birdseed it is."],
    ["twine it is.", expect.stringMatching(APOLOGY)],
  ]);
  expect(harness.requests).toHaveLength(2);
});

/** A rollback to a database with two jobs of one thread left: the first has its answer, neither is posted. */
async function twoLeft(posted: string[] = []) {
  const all = await running();
  const { dir, clock, door, bumbo } = all;
  await clock.advance(MINUTE);
  const thread = await say(door, "add birdseed");
  await clock.advance(MINUTE);
  await say(door, "add twine", thread);
  await bumbo.close();
  change(dir, "UPDATE jobs SET state = 'queued'");
  change(dir, `${UNANSWERED} WHERE id = (SELECT max(id) FROM jobs)`);
  change(dir, "DELETE FROM turns WHERE text = 'twine it is.'");
  for (const { own, ref } of await door.writtenSince(new Date(0))) {
    if (own && ref.channelId === thread) door.remove(ref);
  }
  await rolledBack(all, async () => {
    await clock.advance(MINUTE);
    for (const text of posted) await door.reply(thread, { text });
  });
  const shown = [
    "birdseed it is.",
    expect.stringMatching(/^I can't think right now \(unavailable\).*finish: "add twine"\.$/s),
  ];
  return { ...all, thread, shown };
}

test("after a rollback, a stored answer is posted and the next message of its thread gets an apology", async () => {
  const { dir, clock, harness, door, thread, shown } = await twoLeft();
  await start(dir, clock, { door, harness });
  await settled();
  expect(texts(door.replies(thread))).toEqual(shown);
  expect(harness.requests).toHaveLength(2);
});

test("after a rollback, a second start posts neither a stored answer nor its thread's apology again", async () => {
  const { dir, clock, harness, door, thread, shown } = await twoLeft();
  const again = await start(dir, clock, { door, harness });
  await settled();
  await again.bumbo.close();
  await clock.advance(MINUTE);
  await start(dir, clock, { door, harness });
  await settled();
  expect(texts(door.replies(thread))).toEqual(shown);
  expect(harness.requests).toHaveLength(2);
});

test("after a rollback, a stored answer that the thread shows is not posted again", async () => {
  const { dir, clock, harness, door, thread, shown } = await twoLeft(["birdseed it is."]);
  await start(dir, clock, { door, harness });
  await settled();
  expect(texts(door.replies(thread))).toEqual(shown);
  expect(harness.requests).toHaveLength(2);
});

test("after a rollback, a turn queued since is answered by the next start, whatever is still put off", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await clock.advance(MINUTE);
  const thread = await say(door, "add birdseed");
  await bumbo.close();
  let missed: MessageRef | undefined;
  await rolledBack({ dir, clock }, async () => {
    missed = await write("add twine");
    await clock.advance(MINUTE);
  });
  const { startThread } = door;
  door.startThread = async () => {
    throw new Error("No thread");
  };
  const again = await start(dir, clock, { door, harness });
  await clock.advance(MINUTE);
  await say(door, "add salt", thread);
  await again.bumbo.close();
  // The stop came before the turn began.
  change(dir, `${UNANSWERED} WHERE id = (SELECT max(id) FROM jobs)`);
  change(dir, "DELETE FROM turns WHERE text = 'salt it is.'");
  const post = (await door.writtenSince(new Date(0))).find(({ text }) => text === "salt it is.");
  door.remove(post?.ref as MessageRef);
  door.startThread = startThread;

  await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [missed as MessageRef])).toEqual([[expect.stringMatching(APOLOGY)]]);
  await settled();
  expect(texts(door.replies(thread))).toEqual(["birdseed it is.", "salt it is."]);
  expect(harness.requests).toHaveLength(3);
});

test("a rollback's catch-up that fails at first settles what is in doubt when it is tried again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { dir, clock, harness, door, bumbo, write } = await running();
  await bumbo.close();
  let missed: MessageRef | undefined;
  await rolledBack({ dir, clock }, async () => {
    missed = await write("add birdseed");
    await clock.advance(MINUTE);
  });
  const { writtenSince } = door;
  door.writtenSince = async () => {
    throw new Error("The door is not there");
  };
  const again = await start(dir, clock, { door, harness });
  await again.bumbo.close();
  door.writtenSince = writtenSince;
  await start(dir, clock, { door, harness });
  expect(await threadsOn(door, [missed as MessageRef])).toEqual([[expect.stringMatching(APOLOGY)]]);
  expect(harness.requests).toEqual([]);
});
