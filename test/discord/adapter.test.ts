import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DiscordDoorOptions, discordDoor } from "../../src/door/discord/discord.ts";
import type { DoorEvent } from "../../src/door/port.ts";
import { type FakeDiscord, type FakeServer, fakeDiscord } from "./fake-discord.ts";
import {
  buttonInteraction,
  commandInteraction,
  DANIEL,
  INTERACTION_TOKEN,
  modalInteraction,
  selectInteraction,
} from "./interactions.ts";

// The Discord door against a stand-in for Discord on this machine: nothing here reaches Discord.
let discord: FakeDiscord;
const doors: { close(): Promise<void> }[] = [];

beforeEach(async () => {
  discord = await fakeDiscord();
});

afterEach(async () => {
  for (const door of doors.splice(0)) await door.close();
  await discord.close();
});

function open(more: Partial<DiscordDoorOptions> = {}) {
  const saved: unknown[] = [];
  const door = discordDoor({
    token: discord.token,
    rest: discord.api,
    settings: { channels: {} },
    save: (found) => void saved.push(found),
    ...more,
  });
  doors.push(door);
  return { door, saved };
}

const nothing = async () => {};

/**
 * A door connected to a server with the four channels, and the events that reach its listener.
 * `first` sets the server up as the door is to find it.
 */
async function connected(first: (server: FakeServer) => void = () => {}) {
  const server = discord.server();
  first(server);
  const { door } = open();
  const events: DoorEvent[] = [];
  await door.connect(async (event) => void events.push(event));
  return {
    door,
    server,
    where: {
      applicationId: discord.applicationId,
      guildId: server.guildId,
      channelId: server.channels.needsYou,
    },
    /** The next event, of the kind the test expects. */
    async next<K extends DoorEvent["kind"]>(
      kind: K,
      timeout = 1000,
    ): Promise<Extract<DoorEvent, { kind: K }>> {
      await vi.waitFor(() => expect(events).not.toEqual([]), { timeout });
      const event = events.shift();
      if (event?.kind !== kind) throw new Error(`A ${event?.kind} event arrived, not a ${kind}`);
      return event as Extract<DoorEvent, { kind: K }>;
    },
  };
}

/** When a message was written, as Discord has it. */
const writtenAt = (channelId: string, id: string) =>
  new Date(discord.messages(channelId).find((each) => each.id === id)?.timestamp ?? "");

/** What the door sent in answer to interactions: these requests alone carry no token of the bot's. */
const answers = () =>
  discord.requests.filter((request) => /^\/(interactions|webhooks)\//.test(request.path));

const SUPPRESS_EMBEDS = 4;
const EPHEMERAL = 64;

describe("the Discord door's start", () => {
  it("finds its server and the four channels by name, and saves their ids", async () => {
    const server = discord.server();
    discord.channel(server.guildId, "general");
    const { door, saved } = open();

    await door.connect(nothing);

    expect(saved).toEqual([server]);
    const ref = await door.post("needsYou", { text: "[test] Found." });
    expect(ref.channelId).toBe(server.channels.needsYou);
    expect(discord.messages(server.channels.needsYou).map((message) => message.content)).toEqual([
      "[test] Found.",
    ]);
  });

  it("uses the ids an earlier start saved, and saves nothing", async () => {
    const guildId = discord.guild();
    const channels = {
      brief: discord.channel(guildId, "renamed-brief"),
      needsYou: discord.channel(guildId, "renamed-needs-you"),
      chat: discord.channel(guildId, "renamed-chat"),
      activity: discord.channel(guildId, "renamed-activity"),
    };
    const { door, saved } = open({ settings: { guildId, channels } });

    await door.connect(nothing);

    expect(saved).toEqual([]);
    expect((await door.post("brief", { text: "[test] Kept." })).channelId).toBe(channels.brief);
  });

  it("stops when the bot is in no server, saying so", async () => {
    const { door } = open();

    await expect(door.connect(nothing)).rejects.toThrow(
      "Discord login failed: The bot is in no server: invite it to Bumbo's with the link `bumbo invite-url` prints.",
    );
  });

  it("stops when the bot is in two servers, saying so", async () => {
    discord.server();
    discord.server();
    const { door } = open();

    await expect(door.connect(nothing)).rejects.toThrow(
      "The bot is in 2 servers, and Bumbo serves one alone: take it out of every other.",
    );
  });

  it("stops when the server lacks one of the four channels, naming it", async () => {
    const guildId = discord.guild();
    for (const name of ["brief", "chat", "activity"]) discord.channel(guildId, name);
    const { door, saved } = open();

    await expect(door.connect(nothing)).rejects.toThrow("The server has no #needs-you channel.");
    expect(saved).toEqual([]);
  });

  it("fails with Discord's reason when the token is not taken", async () => {
    discord.server();
    const { door } = open({ token: "made-up-wrong-token" });

    await expect(door.connect(nothing)).rejects.toThrow(
      /^Discord login failed: An invalid token was provided\.$/,
    );
  });
});

describe("the Discord door's connection", () => {
  it("says in the log when Discord ends it for good, and why, without the token", async () => {
    discord.server();
    const { door } = open();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await door.connect(nothing);

    discord.hangUp(4004);

    await vi.waitFor(() => {
      expect(said).toHaveBeenCalledWith("Discord: the connection is gone for good (close 4004).");
      expect(said).toHaveBeenCalledWith("Discord: Authentication failed");
    });
    expect(said.mock.calls.flat().join("\n")).not.toContain(discord.token);
    said.mockRestore();
  });

  it("fails a start that a close cuts short, and leaves no connection", async () => {
    const gatewayAsked = /^\/gateway\/bot$/;
    discord.server();
    discord.slow("GET", gatewayAsked, 200);
    const { door } = open();
    const start = door.connect(nothing);
    start.catch(() => {});
    await vi.waitFor(() =>
      expect(discord.requests.some(({ path }) => gatewayAsked.test(path))).toBe(true),
    );

    await door.close();

    await expect(start).rejects.toThrow("The Discord door was closed while it connected.");
    expect(discord.open).toBe(0);
    await expect(door.post("chat", { text: "[test] Late" })).rejects.toThrow(
      "The Discord door is not connected.",
    );
  });

  it("closes while a start waits on a gateway that does not answer, and that start still fails", async () => {
    discord.server();
    discord.greets = false;
    const { door } = open();
    const start = door.connect(nothing);
    start.catch(() => {});
    await vi.waitFor(() => expect(discord.open).toBe(1));

    const closed = await Promise.race([
      door.close().then(() => "closed"),
      new Promise((resolve) => setTimeout(resolve, 1000, "still closing")),
    ]);
    expect(closed).toBe("closed");

    vi.spyOn(console, "error").mockImplementation(() => {});
    discord.hangUp(4004);
    await expect(start).rejects.toThrow();
    expect(discord.open).toBe(0);
  });
});

describe("what someone does in Discord", () => {
  it("hands on a command with its subcommand, its options and who used it", async () => {
    const { where, next } = await connected();

    discord.dispatch(
      "INTERACTION_CREATE",
      commandInteraction(where, "todo", "date", [
        { name: "number", type: 4, value: 33 },
        { name: "day", type: 3, value: "friday" },
      ]),
    );

    const { respond, ...event } = await next("command");
    expect(event).toEqual({
      kind: "command",
      userId: DANIEL,
      name: "todo",
      subcommand: "date",
      options: { number: 33, day: "friday" },
    });
  });

  it("hands on a select's chosen values", async () => {
    const { where, server, next } = await connected();
    discord.say(server.channels.needsYou, "[test] Which are done?");
    const [message] = discord.messages(server.channels.needsYou);
    if (!message) throw new Error("no message");

    discord.dispatch(
      "INTERACTION_CREATE",
      selectInteraction(where, message, "test-done", ["22", "33"]),
    );

    const { respond, ...event } = await next("select");
    expect(event).toEqual({
      kind: "select",
      userId: DANIEL,
      customId: "test-done",
      values: ["22", "33"],
    });
  });

  it("hands on a button press", async () => {
    const { where, server, next } = await connected();
    discord.say(server.channels.needsYou, "[test] Keep it?");
    const [message] = discord.messages(server.channels.needsYou);
    if (!message) throw new Error("no message");

    discord.dispatch("INTERACTION_CREATE", buttonInteraction(where, message, "test-keep"));

    const { respond, ...event } = await next("button");
    expect(event).toEqual({ kind: "button", userId: DANIEL, customId: "test-keep" });
  });

  it("hands on a form with what its fields held", async () => {
    const { where, next } = await connected();

    discord.dispatch(
      "INTERACTION_CREATE",
      modalInteraction(where, "test-add", { text: "Buy twine", day: "" }),
    );

    const { respond, ...event } = await next("modal");
    expect(event).toEqual({
      kind: "modal",
      userId: DANIEL,
      customId: "test-add",
      fields: { text: "Buy twine", day: "" },
    });
  });
});

describe("what someone writes in Discord", () => {
  it("hands on a message in #chat as a top-level one, with who wrote it", async () => {
    const { server, next } = await connected();

    const id = discord.say(server.channels.chat, "[test] Add buy twine", { by: discord.someone });

    expect(await next("message")).toEqual({
      kind: "message",
      userId: discord.someone.id,
      ref: { channelId: server.channels.chat, messageId: id },
      at: writtenAt(server.channels.chat, id),
      text: "[test] Add buy twine",
      topLevel: true,
    });
  });

  it("hands on a message in a thread there was before the door connected", async () => {
    let threadId = "";
    const { next } = await connected((server) => {
      const brief = discord.say(server.channels.brief, "[test] Today");
      threadId = discord.thread(server.channels.brief, brief);
    });

    const id = discord.say(threadId, "[test] Drop 22", { by: discord.someone });

    expect(await next("message")).toEqual({
      kind: "message",
      userId: discord.someone.id,
      ref: { channelId: threadId, messageId: id },
      at: writtenAt(threadId, id),
      text: "[test] Drop 22",
      topLevel: false,
    });
  });

  it("hands on a message in a thread started since", async () => {
    const { server, next } = await connected();
    const asked = discord.say(server.channels.chat, "[test] Add buy twine", {
      by: discord.someone,
    });
    await next("message");

    const threadId = discord.thread(server.channels.chat, asked);
    const id = discord.say(threadId, "[test] On Friday", { by: discord.someone });

    expect(await next("message")).toEqual({
      kind: "message",
      userId: discord.someone.id,
      ref: { channelId: threadId, messageId: id },
      at: writtenAt(threadId, id),
      text: "[test] On Friday",
      topLevel: false,
    });
  });

  it("lets go what the bot wrote, what Discord wrote and what is written elsewhere", async () => {
    let general = "";
    const { door, server, next } = await connected((server) => {
      general = discord.channel(server.guildId, "general");
    });
    const by = discord.someone;

    await door.post("chat", { text: "[test] The bot's own" });
    discord.say(server.channels.chat, "", { by, type: 18 });
    discord.say(server.channels.brief, "[test] Top-level in #brief", { by });
    discord.say(general, "[test] In another channel", { by });
    discord.thread(general, discord.say(general, "[test] Elsewhere", { by }), { by });
    discord.say(discord.threads()[0]?.id ?? "", "[test] In a thread elsewhere", { by });
    const id = discord.say(server.channels.chat, "[test] The one that counts", { by });

    expect((await next("message")).ref.messageId).toBe(id);
  });
});

describe("what was written while the Discord door did not listen", () => {
  const SINCE = new Date("2026-11-02T08:00:00Z");
  const BEFORE = "2026-11-02T07:00:00.000Z";
  const texts = async (door: ReturnType<typeof discordDoor>, since = SINCE) =>
    (await door.writtenSince(since)).map(({ text }) => text);

  it("lists what was written in #chat and in the threads, oldest first, each with what it is", async () => {
    const by = discord.someone;
    const { door, server } = await connected();
    const { chat, brief } = server.channels;
    discord.say(chat, "[test] Before the time asked for", { by, at: BEFORE });
    const own = discord.say(brief, "[test] Today");
    const theirs = discord.say(chat, "[test] Add buy twine", { by });
    const ours = discord.thread(brief, own);
    const drop = discord.say(ours, "[test] Drop 22", { by });
    const answer = discord.say(ours, "[test] Dropped.");
    discord.say(chat, "[test] A post of Bumbo's");
    discord.say(chat, "", { by, type: 6 });
    const thread = discord.thread(chat, theirs, { by });
    const friday = discord.say(thread, "[test] On Friday", { by });

    expect(await door.writtenSince(SINCE)).toEqual([
      {
        ref: { channelId: chat, messageId: theirs },
        at: writtenAt(chat, theirs),
        userId: by.id,
        text: "[test] Add buy twine",
        edited: false,
        topLevel: true,
        own: false,
        threadId: thread,
        ours: false,
      },
      {
        ref: { channelId: ours, messageId: drop },
        at: writtenAt(ours, drop),
        userId: by.id,
        text: "[test] Drop 22",
        edited: false,
        topLevel: false,
        own: false,
        ours: true,
      },
      {
        ref: { channelId: ours, messageId: answer },
        at: writtenAt(ours, answer),
        userId: expect.any(String),
        text: "[test] Dropped.",
        edited: false,
        topLevel: false,
        own: true,
        ours: true,
      },
      {
        ref: { channelId: thread, messageId: friday },
        at: writtenAt(thread, friday),
        userId: by.id,
        text: "[test] On Friday",
        edited: false,
        topLevel: false,
        own: false,
        ours: false,
      },
    ]);
  });

  it("reads past the hundred messages that Discord lists at once, in #chat and in a thread", async () => {
    const by = discord.someone;
    const { door, server } = await connected();
    const { chat } = server.channels;
    const many = Array.from({ length: 230 }, (_, i) => `[test] Note ${i}`);
    for (const text of many) discord.say(chat, text, { by });
    const thread = discord.thread(chat, discord.say(chat, "[test] The last", { by }));
    const more = Array.from({ length: 120 }, (_, i) => `[test] Reply ${i}`);
    for (const text of more) discord.say(thread, text, { by });

    expect(await texts(door)).toEqual([...many, "[test] The last", ...more]);
  });

  it("reads the archived threads of every page, and none outside the four channels", async () => {
    discord.archivedPage = 2;
    const by = discord.someone;
    const { door, server } = await connected();
    const { activity } = server.channels;
    const inThread = (channelId: string, text: string, at?: string) => {
      const more = { archived: true, ...(at && { at }) };
      const thread = discord.thread(channelId, discord.say(channelId, "[test] Start"), more);
      discord.say(thread, text, { by, ...(at && { at }) });
      return thread;
    };
    const old = inThread(activity, "[test] Long ago", BEFORE);
    const wanted = [1, 2, 3, 4, 5].map((n) => `[test] In thread ${n}`);
    for (const text of wanted) inThread(activity, text);
    inThread(discord.channel(server.guildId, "general"), "[test] Elsewhere");

    expect(await texts(door)).toEqual(wanted);
    // A thread that was archived before the time asked for is not read at all.
    expect(discord.requests.filter(({ path }) => path.includes(`/${old}/messages`))).toEqual([]);
  });

  it("lists what was written between the login and the end of the start", async () => {
    const server = discord.server();
    const { door } = open();
    const events: DoorEvent[] = [];
    discord.loggedIn = () => {
      discord.say(server.channels.chat, "[test] Add buy twine", { by: discord.someone });
    };
    await door.connect(async (event) => void events.push(event));

    // discord.js may hand it on as well, once the start is over: the engine takes it in once.
    expect(await texts(door)).toEqual(["[test] Add buy twine"]);
    expect(events.every(({ kind }) => kind === "message")).toBe(true);
  });

  it("lets go a thread that was deleted meanwhile, and fails when anything else is not read", async () => {
    const by = discord.someone;
    const { door, server } = await connected();
    const { chat } = server.channels;
    const thread = discord.thread(chat, discord.say(chat, "[test] Add buy twine", { by }));
    discord.say(thread, "[test] On Friday", { by });
    const messages = new RegExp(`^/channels/${thread}/messages`);

    discord.fail("GET", messages, 403, 1);
    await expect(door.writtenSince(SINCE)).rejects.toThrow();
    const release = discord.hold("GET", messages);
    const listing = texts(door);
    await vi.waitFor(() =>
      expect(discord.requests.filter(({ path }) => messages.test(path))).toHaveLength(2),
    );
    await fetch(`${discord.api}/v10/channels/${thread}`, {
      method: "DELETE",
      headers: { authorization: `Bot ${discord.token}` },
    });
    release();
    expect(await listing).toEqual(["[test] Add buy twine"]);

    discord.fail("GET", /threads\/archived/, 403, 1);
    await expect(door.writtenSince(SINCE)).rejects.toThrow();
    discord.fail("GET", /threads\/active/, 403, 1);
    await expect(door.writtenSince(SINCE)).rejects.toThrow();
  });

  it("hands on what a connection that resumes is sent again, and says of no gap", async () => {
    const by = discord.someone;
    const { server, next } = await connected();
    const { chat } = server.channels;

    discord.hangUp(4000);
    discord.say(chat, "[test] While it was away", { by });
    expect((await next("message")).text).toBe("[test] While it was away");
    discord.say(chat, "[test] Once it was back", { by });
    expect((await next("message")).text).toBe("[test] Once it was back");
  });

  it("says that there is a gap when it could not resume, before anything written later", async () => {
    const by = discord.someone;
    const { door, server, next } = await connected();
    const { chat } = server.channels;
    discord.resumes = false;
    discord.loggedIn = () => void discord.say(chat, "[test] As it came back", { by });

    discord.hangUp(4000);
    discord.say(chat, "[test] While it was away", { by });

    // discord.js leaves over five seconds between two logins.
    expect(await next("gap", 15_000)).toEqual({ kind: "gap" });
    expect((await next("message")).text).toBe("[test] As it came back");
    expect(await texts(door)).toEqual(["[test] While it was away", "[test] As it came back"]);
  });
});

describe("an answer through the Discord door", () => {
  const callback = `/interactions/700000000000000001/${INTERACTION_TOKEN}/callback`;

  async function command() {
    const all = await connected();
    discord.dispatch(
      "INTERACTION_CREATE",
      commandInteraction(all.where, "todo", "add", [{ name: "text", type: 3, value: "Buy twine" }]),
    );
    return { ...all, event: await all.next("command") };
  }

  it("acks with a reply only its reader sees, without previews or pings", async () => {
    const { event } = await command();

    await event.respond.ack("[test] Added 33. Buy twine <@100000000000000002>", {
      ephemeral: true,
    });

    expect(answers()).toMatchObject([
      {
        method: "POST",
        path: callback,
        body: {
          type: 4,
          data: {
            content: "[test] Added 33. Buy twine <@100000000000000002>",
            flags: SUPPRESS_EMBEDS | EPHEMERAL,
            allowed_mentions: { parse: [] },
          },
        },
      },
    ]);
  });

  it("acks with a reply everyone sees", async () => {
    const { event } = await command();

    await event.respond.ack("[test] Walked.", { ephemeral: false });

    expect(answers()).toMatchObject([
      { body: { type: 4, data: { content: "[test] Walked.", flags: SUPPRESS_EMBEDS } } },
    ]);
  });

  it("defers, then gives the first follow-up as the deferred reply and the rest after it", async () => {
    const { event } = await command();
    const webhook = `/webhooks/${discord.applicationId}/${INTERACTION_TOKEN}`;

    await event.respond.defer({ ephemeral: true });
    await event.respond.followUp("[test] One.");
    await event.respond.followUp("[test] Two.");

    expect(answers()).toMatchObject([
      { method: "POST", path: callback, body: { type: 5, data: { flags: EPHEMERAL } } },
      {
        method: "PATCH",
        path: `${webhook}/messages/@original`,
        body: { content: "[test] One.", flags: SUPPRESS_EMBEDS, allowed_mentions: { parse: [] } },
      },
      {
        method: "POST",
        path: webhook,
        body: {
          content: "[test] Two.",
          flags: SUPPRESS_EMBEDS | EPHEMERAL,
          allowed_mentions: { parse: [] },
        },
      },
    ]);
  });

  it("defers in everyone's sight", async () => {
    const { event } = await command();

    await event.respond.defer({ ephemeral: false });
    await event.respond.followUp("[test] One.");
    await event.respond.followUp("[test] Two.");

    const [deferred, , second] = answers();
    expect(deferred?.body).toEqual({ type: 5, data: { flags: 0 } });
    expect(second?.body).toMatchObject({ content: "[test] Two.", flags: SUPPRESS_EMBEDS });
  });

  it("opens a form", async () => {
    const { event } = await command();

    await event.respond.openModal({
      customId: "test-add",
      title: "[test] Add an item",
      fields: [
        { id: "text", label: "What", style: "short", required: true, maxLength: 200 },
        { id: "note", label: "Note", style: "paragraph", required: false, maxLength: 1000 },
      ],
    });

    expect(answers()).toEqual([
      {
        method: "POST",
        path: callback,
        body: {
          type: 9,
          data: {
            custom_id: "test-add",
            title: "[test] Add an item",
            components: [
              {
                type: 1,
                components: [
                  {
                    type: 4,
                    custom_id: "text",
                    label: "What",
                    style: 1,
                    required: true,
                    max_length: 200,
                  },
                ],
              },
              {
                type: 1,
                components: [
                  {
                    type: 4,
                    custom_id: "note",
                    label: "Note",
                    style: 2,
                    required: false,
                    max_length: 1000,
                  },
                ],
              },
            ],
          },
        },
      },
    ]);
  });

  it("answers a select, a button and a form each on its own interaction", async () => {
    const { where, server, next } = await connected();
    discord.say(server.channels.needsYou, "[test] Which?");
    const [message] = discord.messages(server.channels.needsYou);
    if (!message) throw new Error("no message");

    discord.dispatch("INTERACTION_CREATE", selectInteraction(where, message, "test-done", ["22"]));
    await (await next("select")).respond.ack("[test] Done: 22.", { ephemeral: true });
    discord.dispatch("INTERACTION_CREATE", buttonInteraction(where, message, "test-keep"));
    await (await next("button")).respond.openModal({
      customId: "test-why",
      title: "Why",
      fields: [],
    });
    discord.dispatch(
      "INTERACTION_CREATE",
      modalInteraction(where, "test-why", { why: "Still due" }),
    );
    await (await next("modal")).respond.defer({ ephemeral: true });

    expect(answers().map(({ path, body }) => [path, (body as { type: number }).type])).toEqual([
      [`/interactions/700000000000000002/${INTERACTION_TOKEN}/callback`, 4],
      [`/interactions/700000000000000003/${INTERACTION_TOKEN}/callback`, 9],
      [`/interactions/700000000000000004/${INTERACTION_TOKEN}/callback`, 5],
    ]);
  });

  it("goes on handing events on after a listener fails on one", async () => {
    const server = discord.server();
    const { door } = open();
    const seen: string[] = [];
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await door.connect(async (event) => {
      seen.push(event.kind);
      if (seen.length === 1) throw new Error("made to fail");
    });
    const where = {
      applicationId: discord.applicationId,
      guildId: server.guildId,
      channelId: server.channels.chat,
    };

    discord.dispatch("INTERACTION_CREATE", modalInteraction(where, "test-one", {}));
    discord.dispatch("INTERACTION_CREATE", modalInteraction(where, "test-two", {}));

    await vi.waitFor(() => expect(seen).toEqual(["modal", "modal"]));
    expect(said).toHaveBeenCalledWith("A Discord event failed: made to fail");
    said.mockRestore();
  });
});

describe("what the Discord door sends", () => {
  it("puts the message's link at the end of its text, on a post and on an edit", async () => {
    const { door, server } = await connected();
    const { chat, needsYou } = server.channels;
    const link = { channelId: chat, messageId: "1000000000000000099" };
    const url = `https://discord.com/channels/${server.guildId}/${chat}/${link.messageId}`;

    const ref = await door.post("needsYou", { text: "[test] The first is", link });
    expect(discord.messages(needsYou).at(-1)?.content).toBe(`[test] The first is ${url}`);
    await door.edit(ref, { text: "[test] It is", link });
    expect(discord.messages(needsYou).at(-1)?.content).toBe(`[test] It is ${url}`);
  });

  it("tells the thread there is when someone else started one on the message", async () => {
    const { door, server } = await connected();
    const { chat } = server.channels;
    const ref = { channelId: chat, messageId: discord.say(chat, "[test] Add buy twine") };
    const there = discord.thread(chat, ref.messageId, { by: discord.someone });

    expect(await door.startThread(ref, "[test] A thread")).toBe(there);
    discord.fail("POST", /threads$/, 403, 1);
    await expect(door.startThread(ref, "[test] A thread")).rejects.toThrow();
  });

  /** What the door asked Discord to change. */
  const sent = () => discord.requests.filter((request) => request.method !== "GET");

  it("posts text with its selects and buttons, a select on a row of its own", async () => {
    const { door, server } = await connected();

    const ref = await door.post("needsYou", {
      text: "[test] Which are done? <@100000000000000001>",
      suppressEmbeds: true,
      allowedMentions: { users: ["100000000000000001"] },
      components: [
        {
          kind: "select",
          customId: "test-done",
          placeholder: "Done",
          multiple: true,
          options: [
            { value: "22", label: "22. Buy twine" },
            { value: "33", label: "33. Call the vet" },
          ],
        },
        {
          kind: "select",
          customId: "test-day",
          placeholder: "Day",
          options: [
            { value: "fri", label: "Friday" },
            { value: "sat", label: "Saturday" },
          ],
        },
        { kind: "button", customId: "test-keep", label: "Keep", style: "primary" },
        { kind: "button", customId: "test-later", label: "Later", style: "secondary" },
        { kind: "button", customId: "test-done-all", label: "All done", style: "success" },
        { kind: "button", customId: "test-drop", label: "Drop", style: "danger" },
      ],
    });

    expect(sent()).toEqual([
      {
        method: "POST",
        path: `/channels/${server.channels.needsYou}/messages`,
        body: {
          content: "[test] Which are done? <@100000000000000001>",
          flags: SUPPRESS_EMBEDS,
          allowed_mentions: { parse: [], users: ["100000000000000001"] },
          components: [
            {
              type: 1,
              components: [
                {
                  type: 3,
                  custom_id: "test-done",
                  placeholder: "Done",
                  min_values: 1,
                  max_values: 2,
                  options: [
                    { value: "22", label: "22. Buy twine" },
                    { value: "33", label: "33. Call the vet" },
                  ],
                },
              ],
            },
            {
              type: 1,
              components: [
                {
                  type: 3,
                  custom_id: "test-day",
                  placeholder: "Day",
                  min_values: 1,
                  max_values: 1,
                  options: [
                    { value: "fri", label: "Friday" },
                    { value: "sat", label: "Saturday" },
                  ],
                },
              ],
            },
            {
              type: 1,
              components: [
                { type: 2, custom_id: "test-keep", label: "Keep", style: 1 },
                { type: 2, custom_id: "test-later", label: "Later", style: 2 },
                { type: 2, custom_id: "test-done-all", label: "All done", style: 3 },
                { type: 2, custom_id: "test-drop", label: "Drop", style: 4 },
              ],
            },
          ],
        },
      },
    ]);
    expect(ref).toEqual({
      channelId: server.channels.needsYou,
      messageId: discord.messages(server.channels.needsYou)[0]?.id,
    });
  });

  it("puts a sixth button on a row of its own, since Discord shows five to a row", async () => {
    const { door } = await connected();
    const buttons = ["a", "b", "c", "d", "e", "f"].map((name) => ({
      kind: "button" as const,
      customId: `test-${name}`,
      label: name,
      style: "secondary" as const,
    }));

    await door.post("activity", { text: "[test] Six", components: buttons });

    const body = sent()[0]?.body as { components: { components: unknown[] }[] };
    expect(body.components.map((row) => row.components.length)).toEqual([5, 1]);
  });

  it("edits a post, taking away the components the new one does not have", async () => {
    const { door, server } = await connected();
    const ref = await door.post("needsYou", {
      text: "[test] Keep it?",
      components: [{ kind: "button", customId: "test-keep", label: "Keep", style: "primary" }],
    });

    await door.edit(ref, { text: "[test] Kept.", suppressEmbeds: true });

    expect(sent()[1]).toEqual({
      method: "PATCH",
      path: `/channels/${server.channels.needsYou}/messages/${ref.messageId}`,
      body: {
        content: "[test] Kept.",
        flags: SUPPRESS_EMBEDS,
        allowed_mentions: { parse: [], users: [] },
        components: [],
      },
    });
  });

  it("starts a thread on a post that Discord puts away after a day, and replies in it", async () => {
    const { door, server } = await connected();
    const ref = await door.post("brief", { text: "[test] Today" });

    const threadId = await door.startThread(ref, "[test] Monday");
    await door.typing(threadId);
    const reply = await door.reply(threadId, { text: "[test] Done: 22.", suppressEmbeds: true });

    expect(sent().slice(1)).toEqual([
      {
        method: "POST",
        path: `/channels/${server.channels.brief}/messages/${ref.messageId}/threads`,
        body: { name: "[test] Monday", auto_archive_duration: 1440 },
      },
      { method: "POST", path: `/channels/${threadId}/typing`, body: undefined },
      {
        method: "POST",
        path: `/channels/${threadId}/messages`,
        body: {
          content: "[test] Done: 22.",
          flags: SUPPRESS_EMBEDS,
          allowed_mentions: { parse: [], users: [] },
          components: [],
        },
      },
    ]);
    expect(discord.threads().map((thread) => thread.id)).toEqual([threadId]);
    expect(reply).toEqual({ channelId: threadId, messageId: discord.messages(threadId)[1]?.id });
  });

  it("finds its own latest posts in a channel, newest first, with the thread on each", async () => {
    const { door, server } = await connected();
    const { activity } = server.channels;
    const oldest = discord.say(activity, "[test] Oldest");
    const older = discord.say(activity, "[test] Older");
    for (let each = 0; each < 120; each += 1) {
      discord.say(activity, "[test] Someone's", { by: discord.someone });
    }
    discord.say(activity, "", { type: 18 });
    const newest = discord.say(activity, "[test] Newest");
    const threadId = discord.thread(activity, older);

    expect(await door.recentOwnPosts("activity", 2)).toEqual([
      { ref: { channelId: activity, messageId: newest }, text: "[test] Newest" },
      { ref: { channelId: activity, messageId: older }, text: "[test] Older", threadId },
    ]);
    expect(await door.recentOwnPosts("activity", 10)).toMatchObject([
      { text: "[test] Newest" },
      { text: "[test] Older" },
      { ref: { channelId: activity, messageId: oldest } },
    ]);
    expect(await door.recentOwnPosts("brief", 3)).toEqual([]);
  });

  it("registers its commands in its own server alone, in place of what was there", async () => {
    const { door, server } = await connected();
    discord.leaveCommand(server.guildId, "left-over");

    await door.registerCommands([
      {
        name: "test-todo",
        description: "Made-up items",
        subcommands: [
          {
            name: "date",
            description: "Gives an item a day",
            options: [
              { name: "number", description: "Which item", type: "integer", required: true },
              { name: "day", description: "Which day", type: "string", required: false },
            ],
          },
          { name: "list", description: "Lists them", options: [] },
        ],
      },
      {
        name: "test-harness",
        description: "Made-up harness",
        subcommands: [
          {
            name: "set",
            description: "Picks one",
            options: [
              {
                name: "name",
                description: "Which",
                type: "string",
                required: true,
                choices: ["opencode", "claude-code"],
              },
            ],
          },
        ],
      },
    ]);

    expect(sent()).toEqual([
      {
        method: "PUT",
        path: `/applications/${discord.applicationId}/guilds/${server.guildId}/commands`,
        body: [
          {
            type: 1,
            name: "test-todo",
            description: "Made-up items",
            options: [
              {
                type: 1,
                name: "date",
                description: "Gives an item a day",
                options: [
                  { type: 4, name: "number", description: "Which item", required: true },
                  { type: 3, name: "day", description: "Which day", required: false },
                ],
              },
              { type: 1, name: "list", description: "Lists them", options: [] },
            ],
          },
          {
            type: 1,
            name: "test-harness",
            description: "Made-up harness",
            options: [
              {
                type: 1,
                name: "set",
                description: "Picks one",
                options: [
                  {
                    type: 3,
                    name: "name",
                    description: "Which",
                    required: true,
                    choices: [
                      { name: "opencode", value: "opencode" },
                      { name: "claude-code", value: "claude-code" },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);
    expect(
      discord.commands(server.guildId).map((command) => (command as { name: string }).name),
    ).toEqual(["test-todo", "test-harness"]);
  });

  it("says it is not connected when it is used before its start or after its end", async () => {
    discord.server();
    const { door } = open();

    await expect(door.post("chat", { text: "[test] Early" })).rejects.toThrow(
      "The Discord door is not connected.",
    );
    await door.connect(nothing);
    await door.close();
    await expect(door.typing("1000000000000000099")).rejects.toThrow(
      "The Discord door is not connected.",
    );
  });
});

describe("an event raised at the Discord door", () => {
  it("hands on a raised gap as it is", async () => {
    discord.server();
    const { door } = open();
    const got: DoorEvent[] = [];
    await door.connect(async (event) => void got.push(event));

    expect(await door.raise({ kind: "gap" })).toEqual({ uses: [] });
    expect(got).toEqual([{ kind: "gap" }]);
  });

  it("reaches the listener with a respond that records its use, and sends Discord nothing", async () => {
    discord.server();
    const { door } = open();
    const got: DoorEvent[] = [];
    await door.connect(async (event) => {
      got.push(event);
      if (event.kind !== "button") return;
      await event.respond.defer({ ephemeral: true });
      await event.respond.followUp("[test] Kept.");
      await event.respond.openModal({ customId: "test-why", title: "Why", fields: [] });
    });
    const before = discord.requests.length;

    const { uses } = await door.raise({ kind: "button", userId: DANIEL, customId: "test-keep" });

    expect(got).toMatchObject([{ kind: "button", userId: DANIEL, customId: "test-keep" }]);
    expect(uses).toEqual([
      { name: "defer", args: [{ ephemeral: true }] },
      { name: "followUp", args: ["[test] Kept."] },
      { name: "openModal", args: [{ customId: "test-why", title: "Why", fields: [] }] },
    ]);
    expect(discord.requests).toHaveLength(before);
  });

  it("hands on a raised message as it is", async () => {
    const server = discord.server();
    const { door } = open();
    const got: DoorEvent[] = [];
    await door.connect(async (event) => void got.push(event));
    const message = {
      kind: "message" as const,
      userId: DANIEL,
      ref: { channelId: server.channels.chat, messageId: "1000000000000000099" },
      at: new Date("2026-11-02T09:00:00Z"),
      text: "[test] Add buy twine",
      topLevel: true,
    };

    expect(await door.raise(message)).toEqual({ uses: [] });
    expect(got).toEqual([message]);
  });

  it("fails when the listener does, since whoever raised it is there to be told", async () => {
    discord.server();
    const { door } = open();
    await door.connect(async () => {
      throw new Error("made to fail");
    });

    await expect(
      door.raise({ kind: "select", userId: DANIEL, customId: "test-done", values: ["1"] }),
    ).rejects.toThrow("made to fail");
  });
});
