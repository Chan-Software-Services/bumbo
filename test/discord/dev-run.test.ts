import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { COMMANDS } from "../../src/door/commands.ts";
import { fakeDoor } from "../../src/door/fake.ts";
import type { Message, MessageRef } from "../../src/door/port.ts";
import { texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { DANIEL } from "../support/daniel.ts";
import { commits, emptyDir, read } from "../support/home.ts";
import { scriptedOpencode } from "../support/opencode.ts";
import { type Bench, devRun, liveServer, type Server } from "./dev-run.ts";
import { type CHANNEL_NAMES, fakeDiscord } from "./fake-discord.ts";
import { openLiveDoor } from "./live.ts";
import { tokenFileIn } from "./token-file.ts";

// The dev run's script, tried where nothing reaches Discord. Five and a half minutes before a
// midnight, as the real run is started.
const START = "2026-03-02T15:54:30Z";

/** Somebody in the server who is not Daniel, made up or real. */
const STRANGER = "200000000000000002";

const WRITES = ["post", "reply", "edit", "startThread"];

/** The fake door as the dev run reaches a server: what it reads back is what the door was sent. */
function fakeServer() {
  const door = fakeDoor();
  const sent = new Map<string, Message>();
  const kept = (ref: MessageRef, message: Message): MessageRef => {
    sent.set(ref.messageId, message);
    return ref;
  };
  const server: Server = {
    door: {
      ...door,
      post: async (channel, message) => kept(await door.post(channel, message), message),
      reply: async (threadId, message) => kept(await door.reply(threadId, message), message),
      async edit(ref, message) {
        await door.edit(ref, message);
        kept(ref, message);
      },
    },
    raise: (event) => door.raise(event),
    chat: async (text) => void (await door.raise({ kind: "message", userId: DANIEL, text })),
    async seen({ messageId }) {
      const message = sent.get(messageId);
      if (!message) throw new Error(`Nothing was sent as ${messageId}`);
      return {
        text: message.text,
        suppressEmbeds: message.suppressEmbeds ?? false,
        mentions: message.allowedMentions?.users ?? [],
        components: message.components ?? [],
      };
    },
  };
  return { door, server };
}

it("runs every step on the fake door, where nobody but the made-up Daniel changes anything", async () => {
  const { door, server } = fakeServer();
  const clock = fakeClock(START);
  const opencode = await scriptedOpencode();
  onTestFinished(() => opencode.close());
  const root = emptyDir();
  const home = join(root, "home");
  const lines: string[] = [];

  const written = () => door.calls.filter(({ name }) => WRITES.includes(name)).length;
  const held = () => ({
    commits: commits(home),
    todo: readdirSync(join(home, "todo")).map((file) => read(home, `todo/${file}`)),
    brief: door.posts("brief"),
    needsYou: door.posts("needsYou"),
    chat: door.posts("chat"),
  });

  /** A message and a press from someone else, which are to change nothing. */
  async function strangerActs(): Promise<void> {
    const before = held();
    const writes = written();
    await door.raise({ kind: "message", userId: STRANGER, text: "add a made-up thing" });
    expect(held()).toEqual(before);
    expect(written()).toBe(writes);

    const { uses } = await door.raise({
      kind: "select",
      userId: STRANGER,
      customId: "brief:done",
      values: ["1"],
    });
    expect(uses.map(({ name, args }) => [name, ...args])).toEqual([
      ["ack", "Only Daniel can use Bumbo.", { ephemeral: true }],
    ]);
    expect(held()).toEqual(before);
    // The one thing a refused press leaves is in the log, which names nobody: a line for the first
    // of an hour, and nothing yet for the next.
    expect(written()).toBe(writes + (visits.length === 1 ? 1 : 0));
    expect(texts(door.posts("activity"))).toContain(
      "Refused a pick on brief:done from someone who is not Daniel.",
    );
  }

  /** How many briefs there were each time the stranger acted. */
  const visits: number[] = [];
  const bench: Bench = {
    root,
    clock,
    opencode,
    say: (line) => void lines.push(line),
    async pass(ms) {
      const briefs = door.posts("brief").length;
      if (!visits.includes(briefs)) {
        visits.push(briefs);
        await strangerActs();
      }
      await clock.advance(ms);
    },
  };

  await devRun(server, bench);

  // The stranger acted before the brief was there and after.
  expect(visits).toEqual([0, 1]);

  const log = texts(door.posts("activity"));
  expect(log[0]).toBe("[test] Bumbo dev run: made-up items, deleted when it ends.");
  expect(log).toEqual(
    expect.arrayContaining([
      "Bumbo dev (0000000) started · harness opencode · model scripted/model",
      "Self-check passed.",
      "Posted the brief for Mon 2026-03-02.",
      "Walk passed: the answer names the open count (3) and the oldest open item's number (1).",
      "Ran the day end for Tue 2026-03-03.",
    ]),
  );

  // No post pings: none allows a mention, and none writes one.
  const messages = door.calls
    .filter(({ name }) => ["post", "reply", "edit"].includes(name))
    .map(({ args }) => args[1] as Message);
  expect(messages.length).toBeGreaterThan(8);
  for (const { text, allowedMentions } of messages) {
    expect(allowedMentions).toEqual({ users: [] });
    expect(text).not.toContain("<@");
  }

  // The made-up list as the run left it: 2 ticked, 4 added in #chat, and the next day begun.
  expect(readdirSync(join(home, "todo")).sort()).toEqual(["2026-03-02.md", "2026-03-03.md"]);
  const todo = read(home, "todo/2026-03-03.md");
  expect(todo).toContain("- [ ] 1. Water the fern");
  expect(todo).not.toContain("Return the library books");
  expect(todo).toContain("- [ ] 4. Buy birdseed");

  // What it printed: each post as it was read back, and each answer to what it raised.
  const printed = lines.join("\n");
  expect(printed).toMatch(/\*\*Mon 2 Mar\*\* · \S+\n/);
  expect(printed).toContain("**To-do** (3 open)");
  expect(printed).toContain("2. Return the library books");
  expect(printed).toContain('"customId":"brief:done"');
  expect(printed).toContain("Changes: added 4. Buy birdseed");
  expect(printed).toContain('defer({"ephemeral":true})');
  expect(printed).toContain("Walk passed");
  expect(printed).not.toContain(DANIEL);
  door.check();
}, 120_000);

it("runs on the way to the real Discord, and leaves the server nothing of the bot's", async () => {
  // A stand-in for Discord on this machine, and a made-up token in a temporary file.
  const discord = await fakeDiscord();
  const server = discord.server();
  discord.say(server.channels.chat, "Someone's own line.", { by: discord.someone });
  const lines: string[] = [];
  const say = (line: string) => void lines.push(line);
  const live = await openLiveDoor({
    tokenFile: tokenFileIn(emptyDir(), `${discord.token}\n`),
    rest: discord.api,
    say,
  });
  const opencode = await scriptedOpencode();
  onTestFinished(async () => {
    await opencode.close();
    await live.close();
    await discord.close();
  });
  const clock = fakeClock(START);
  const held = (channel: keyof typeof CHANNEL_NAMES) =>
    discord.messages(server.channels[channel]).map(({ content }) => content);

  await devRun(liveServer(live), {
    root: emptyDir(),
    clock,
    opencode,
    say,
    pass: (ms) => clock.advance(ms),
  });

  // What the server holds once the run is through, and before the door is closed.
  expect(held("brief")).toEqual([expect.stringContaining("**To-do** (3 open)")]);
  expect(held("chat")).toEqual(["Someone's own line.", "add birdseed to my list"]);
  expect(held("activity")).toContain("Ran the day end for Tue 2026-03-03.");
  // The brief's own thread, which nothing was written in, and the chat's.
  expect(discord.threads().map(({ name }) => name)).toEqual([
    "Mon 2 Mar",
    "add birdseed to my list",
  ]);
  expect(discord.commands(server.guildId)).toHaveLength(COMMANDS.length);

  // What the run printed is what the server held: the chat's thread, and its receipt.
  const printed = lines.join("\n");
  expect(printed).toContain(
    'the thread "add birdseed to my list" in #chat, posted:\nBirdseed is on the list.\n\nChanges: added 4. Buy birdseed\n(embeds suppressed, pings 0)',
  );
  expect(printed).toContain('the thread "Mon 2 Mar" in #brief, opened.');
  expect(printed).toContain('"customId":"brief:done"');

  await live.close();

  expect(held("brief")).toEqual([]);
  expect(held("needsYou")).toEqual([]);
  expect(held("chat")).toEqual(["Someone's own line."]);
  expect(held("activity")).toEqual([]);
  expect(discord.threads()).toEqual([]);
  expect(discord.commands(server.guildId)).toEqual([]);
  expect(lines.join("\n")).not.toContain(discord.token);
}, 120_000);
