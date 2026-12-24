import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../../src/door/commands.ts";
import { CHANNEL_NAMES, type FakeDiscord, type FakeServer, fakeDiscord } from "./fake-discord.ts";
import { type LiveDoor, openLiveDoor } from "./live.ts";
import { tokenFileIn } from "./token-file.ts";

// The way to the real Discord, tried on a stand-in for Discord on this machine: nothing here
// reaches Discord, and the token is a made-up one in a temporary file.
let discord: FakeDiscord;
let dir: string;
let said: string[];
let refused: string[];
const opened: LiveDoor[] = [];

beforeEach(async () => {
  discord = await fakeDiscord();
  dir = mkdtempSync(join(tmpdir(), "bumbo-live-"));
  said = [];
  refused = [];
});

afterEach(async () => {
  for (const live of opened.splice(0)) await live.door.close();
  await discord.close();
  rmSync(dir, { recursive: true });
  // Whatever a run said or refused with, the token is not in it.
  expect([...said, ...refused].join("\n")).not.toContain(discord.token);
});

/** A token file as Daniel saves it: the token alone on one line, at mode 600. */
const tokenFile = (content = `${discord.token}\n`, mode = 0o600): string =>
  tokenFileIn(dir, content, mode);

/** Keeps what a run refused with, for the look every test ends with, and refuses with it still. */
function kept(error: unknown): never {
  refused.push(String(error instanceof Error ? error.stack : error));
  throw error;
}

async function open(file = tokenFile()): Promise<LiveDoor> {
  const live = await openLiveDoor({
    tokenFile: file,
    rest: discord.api,
    say: (line) => void said.push(line),
  }).catch(kept);
  opened.push(live);
  return live;
}

/** Every message left in the four channels, as `#channel: text`. */
const left = ({ channels }: FakeServer): string[] =>
  Object.entries(channels).flatMap(([key, id]) =>
    discord
      .messages(id)
      .map(({ content }) => `#${CHANNEL_NAMES[key as keyof typeof CHANNEL_NAMES]}: ${content}`),
  );

/** What a refused run did: it asked, and nothing more. */
function onlyAsked(): void {
  expect(discord.requests.filter(({ method }) => method !== "GET")).toEqual([]);
  expect(discord.connections).toBe(0);
}

const NO_TOKEN = (why: string) =>
  `No Bumbo test token at ~/.config/bumbo-test/discord-token (${why}). Before the install, ask the coordinator; after it, there is none.`;

describe("the checks before a live run", () => {
  it("refuses when there is no token file", async () => {
    discord.server();

    await expect(open(join(dir, "discord-token"))).rejects.toThrow(NO_TOKEN("missing"));

    expect(discord.requests).toEqual([]);
    onlyAsked();
  });

  it("refuses a token file that others may read", async () => {
    discord.server();

    await expect(open(tokenFile(`${discord.token}\n`, 0o644))).rejects.toThrow(
      NO_TOKEN("mode 644"),
    );

    expect(discord.requests).toEqual([]);
  });

  it("refuses an empty token file", async () => {
    discord.server();

    await expect(open(tokenFile("\n"))).rejects.toThrow(NO_TOKEN("empty"));

    expect(discord.requests).toEqual([]);
  });

  it("refuses a token Discord no longer takes", async () => {
    discord.server();

    await expect(open(tokenFile("a-made-up-token-that-was-reset\n"))).rejects.toThrow(
      "The Bumbo test token no longer works: it was reset. After the install that is meant (docs/adr/0008); before it, ask the coordinator.",
    );

    // The token this run used is the file's, not the stand-in's, and it is in no output either.
    expect(refused.join("\n")).not.toContain("a-made-up-token-that-was-reset");

    expect(discord.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /users/@me",
    ]);
    onlyAsked();
  });

  it("refuses a bot that is in no server", async () => {
    await expect(open()).rejects.toThrow(
      "The Bumbo test bot is in no server: a live run needs it in Bumbo's.",
    );

    onlyAsked();
  });

  it("refuses a bot that is in two servers", async () => {
    discord.server();
    discord.server();

    await expect(open()).rejects.toThrow(
      "The Bumbo test bot is in 2 servers: a live run needs it in Bumbo's alone.",
    );

    onlyAsked();
  });

  it("refuses a server without one of the four channels", async () => {
    const guildId = discord.guild();
    for (const name of ["brief", "chat", "activity", "general"]) discord.channel(guildId, name);

    await expect(open()).rejects.toThrow(
      "The Bumbo server has no #needs-you channel: a live run needs #brief, #needs-you, #chat and #activity.",
    );

    onlyAsked();
  });

  /** Fills `#activity` with other people's lines, so what was said before is a page further back. */
  function pageOfTalk(channelId: string): void {
    for (let n = 0; n < 100; n += 1) discord.say(channelId, `Talk ${n}`, { by: discord.someone });
  }

  it("refuses once an installed Bumbo has started, however far back", async () => {
    const { channels } = discord.server();
    discord.say(channels.activity, "Bumbo v0.1.0 (abc1234) started", {
      at: "2027-01-05T23:30:00.000-08:00",
    });
    pageOfTalk(channels.activity);
    pageOfTalk(channels.activity);

    await expect(open()).rejects.toThrow(
      "Bumbo is installed (it started as v0.1.0 on 2027-01-06): live tests run only before the install (docs/adr/0008).",
    );

    const reads = discord.requests.filter(({ path }) => path.includes("/messages"));
    expect(reads).toHaveLength(3);
    onlyAsked();
  });

  it("lets a start line of someone else's be", async () => {
    const { channels } = discord.server();
    discord.say(channels.activity, "Bumbo v0.1.0 (abc1234) started", { by: discord.someone });

    await expect(open()).resolves.toBeDefined();
  });

  it("passes a checkout's start line", async () => {
    const { channels } = discord.server();
    discord.say(channels.activity, "Bumbo dev (abc1234) started");

    await expect(open()).resolves.toBeDefined();

    expect(discord.connections).toBe(0);
  });

  it.each([
    ["a 403", 403, "Discord answered 403"],
    ["a 500", 500, "Discord answered 500"],
    ["a dropped connection", "drop", "Discord gave no answer"],
  ] as const)("refuses on %s", async (_, how, why) => {
    const { channels } = discord.server();
    discord.fail("GET", new RegExp(`^/channels/${channels.activity}/messages$`), how);

    await expect(open()).rejects.toThrow(`The live run stopped while reading #activity: ${why}.`);

    onlyAsked();
  });

  it("waits out a rate limit", async () => {
    discord.server();
    const limited = discord.fail("GET", /^\/users\/@me$/, 429, 1);

    await expect(open()).resolves.toBeDefined();

    expect(limited.hits).toBe(1);
  });
});

describe("the clean-up before a live run connects", () => {
  it("takes away what a run of the bot's left, and nothing of anyone else's", async () => {
    const server = discord.server();
    const { guildId, channels } = server;
    discord.say(channels.chat, "Someone's own line.", { by: discord.someone });
    discord.say(channels.brief, "[test] A leftover brief.");
    const day = discord.say(channels.activity, "[test] A leftover day.");
    const thread = discord.thread(channels.activity, day);
    discord.say(thread, "[test] A leftover reply.");
    const older = discord.say(channels.needsYou, "[test] An older card.");
    discord.thread(channels.needsYou, older, { archived: true });
    const asked = discord.say(channels.chat, "Someone's question.", { by: discord.someone });
    discord.thread(channels.chat, asked);
    discord.leaveCommand(guildId, "todo");

    await open();

    expect(left(server)).toEqual(["#chat: Someone's own line.", "#chat: Someone's question."]);
    expect(discord.threads()).toEqual([]);
    expect(discord.commands(guildId)).toEqual([]);
    expect(said).toEqual([]);
    expect(discord.connections).toBe(0);
  });

  it("leaves a thread of someone else's, and one of the bot's outside the four channels", async () => {
    const { guildId, channels } = discord.server();
    const asked = discord.say(channels.chat, "Someone's question.", { by: discord.someone });
    discord.thread(channels.chat, asked, { by: discord.someone, name: "Someone's thread" });
    const shelved = discord.say(channels.chat, "Someone's older question.", {
      by: discord.someone,
    });
    discord.thread(channels.chat, shelved, {
      by: discord.someone,
      archived: true,
      name: "Someone's shelved thread",
    });
    const elsewhere = discord.channel(guildId, "elsewhere");
    const line = discord.say(elsewhere, "A line elsewhere.");
    discord.thread(elsewhere, line, { name: "A thread elsewhere" });

    const live = await open();
    await live.close();

    expect(
      discord
        .threads()
        .map(({ name }) => name)
        .sort(),
    ).toEqual(["A thread elsewhere", "Someone's shelved thread", "Someone's thread"]);
    expect(discord.messages(elsewhere).map(({ content }) => content)).toEqual([
      "A line elsewhere.",
    ]);
    expect(said).toEqual([]);
  });

  it("finds every archived thread, a page at a time", async () => {
    const { channels } = discord.server();
    discord.archivedPage = 1;
    for (const text of ["[test] One.", "[test] Two.", "[test] Three."]) {
      discord.thread(channels.activity, discord.say(channels.activity, text), { archived: true });
    }

    await open();

    expect(discord.threads()).toEqual([]);
  });

  it("spares a thread that holds someone else's reply, and names it", async () => {
    const server = discord.server();
    const day = discord.say(server.channels.activity, "[test] A leftover day.");
    const thread = discord.thread(server.channels.activity, day, {
      name: "[test] A made-up thread",
    });
    discord.say(thread, "[test] A leftover reply.");
    discord.say(thread, "Someone's reply.", { by: discord.someone });

    await open();

    expect(discord.threads().map(({ name }) => name)).toEqual(["[test] A made-up thread"]);
    expect(discord.messages(thread).map(({ content }) => content)).toContain("Someone's reply.");
    expect(said).toEqual([
      'Spared the thread "[test] A made-up thread" in #activity: it holds someone else\'s message.',
    ]);
  });

  it("names a delete that fails, fails the run, and still takes the rest away", async () => {
    const server = discord.server();
    const { guildId, channels } = server;
    const stuck = discord.say(channels.activity, "[test] A stuck post.");
    discord.say(channels.activity, "[test] A leftover post.");
    discord.leaveCommand(guildId, "todo");
    discord.fail("DELETE", new RegExp(`/messages/${stuck}$`), 403);

    await expect(open()).rejects.toThrow(
      'The clean-up could not take away:\n- the message "[test] A stuck post." in #activity (Discord answered 403)',
    );

    expect(left(server)).toEqual(["#activity: [test] A stuck post."]);
    expect(discord.commands(guildId)).toEqual([]);
    expect(discord.connections).toBe(0);
  });

  it("names a thread and the commands it could not take away", async () => {
    const { guildId, channels } = discord.server();
    const day = discord.say(channels.activity, "[test] A leftover day.");
    const thread = discord.thread(channels.activity, day, { name: "[test] A stuck thread" });
    discord.fail("DELETE", new RegExp(`^/channels/${thread}$`), 403);
    discord.fail("PUT", new RegExp(`/guilds/${guildId}/commands$`), 403);

    await expect(open()).rejects.toThrow(
      'The clean-up could not take away:\n- the thread "[test] A stuck thread" in #activity (Discord answered 403)\n- the slash commands (Discord answered 403)',
    );
  });
});

describe("the end of a live run", () => {
  /** A run as far as its first post, with a thread on it and the commands registered. */
  async function run(server: FakeServer): Promise<LiveDoor> {
    const live = await open();
    await live.door.connect(async () => {});
    const ref = await live.door.post("activity", { text: "[test] A made-up day." });
    const thread = await live.door.startThread(ref, "[test] A made-up thread");
    await live.door.reply(thread, { text: "[test] A made-up reply." });
    await live.door.registerCommands(COMMANDS);
    expect(left(server)).toEqual(["#activity: [test] A made-up day."]);
    expect(discord.commands(server.guildId)).toHaveLength(COMMANDS.length);
    return live;
  }

  /** What was asked of Discord since `from`, but for the questions. */
  const changes = (from: number): string[] =>
    discord.requests
      .slice(from)
      .filter(({ method }) => method !== "GET")
      .map(({ method, path }) => `${method} ${path}`);

  it("takes away what the run left", async () => {
    const server = discord.server();
    const live = await run(server);

    await live.close();

    expect(left(server)).toEqual([]);
    expect(discord.threads()).toEqual([]);
    expect(discord.commands(server.guildId)).toEqual([]);
    expect(discord.connections).toBe(1);
  });

  it("looks once more for an installed Bumbo's start, and then takes nothing away", async () => {
    const server = discord.server();
    const live = await run(server);
    discord.say(server.channels.activity, "Bumbo v0.1.0 (abc1234) started", {
      at: "2027-01-05T12:00:00.000Z",
    });
    const from = discord.requests.length;

    await expect(live.close().catch(kept)).rejects.toThrow(
      "Bumbo is installed (it started as v0.1.0 on 2027-01-05): live tests run only before the install (docs/adr/0008).",
    );

    expect(changes(from)).toEqual([]);
    expect(left(server)).toEqual([
      "#activity: [test] A made-up day.",
      "#activity: Bumbo v0.1.0 (abc1234) started",
    ]);
    expect(discord.threads()).toHaveLength(1);
    expect(discord.commands(server.guildId)).toHaveLength(COMMANDS.length);
  });

  it("names what would not go, and fails the run", async () => {
    const server = discord.server();
    const live = await run(server);
    discord.fail("DELETE", /\/messages\/\d+$/, 500);

    await expect(live.close().catch(kept)).rejects.toThrow(
      'The clean-up could not take away:\n- the message "[test] A made-up day." in #activity (Discord answered 500)',
    );
  });

  it("cleans up once, however often it is asked to", async () => {
    const server = discord.server();
    const live = await run(server);
    const from = discord.requests.length;

    await Promise.all([live.close(), live.close()]);
    await live.close();

    expect(changes(from).filter((change) => change.startsWith("PUT"))).toHaveLength(1);
  });

  it("refuses a connect that comes after it", async () => {
    discord.server();
    const live = await open();

    await live.close();

    await expect(live.door.connect(async () => {})).rejects.toThrow(
      "The live door is closed, so it does not connect.",
    );
    expect(discord.open).toBe(0);
    expect(discord.connections).toBe(0);
  });
});
