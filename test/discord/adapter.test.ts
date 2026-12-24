import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DiscordDoorOptions, discordDoor } from "../../src/door/discord/discord.ts";
import type { DoorEvent } from "../../src/door/port.ts";
import { type FakeDiscord, fakeDiscord } from "./fake-discord.ts";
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

/** A door connected to a server with the four channels, and the events that reach its listener. */
async function connected() {
  const home = discord.home();
  const { door } = open();
  const events: DoorEvent[] = [];
  await door.connect(async (event) => void events.push(event));
  return {
    door,
    home,
    where: {
      applicationId: discord.applicationId,
      guildId: home.guildId,
      channelId: home.channels.needsYou,
    },
    /** The next event, of the kind the test expects. */
    async next<K extends DoorEvent["kind"]>(kind: K): Promise<Extract<DoorEvent, { kind: K }>> {
      await vi.waitFor(() => expect(events).not.toEqual([]));
      const event = events.shift();
      if (event?.kind !== kind) throw new Error(`A ${event?.kind} event arrived, not a ${kind}`);
      return event as Extract<DoorEvent, { kind: K }>;
    },
  };
}

/** What the door sent in answer to interactions: these requests alone carry no token of the bot's. */
const answers = () =>
  discord.requests.filter((request) => /^\/(interactions|webhooks)\//.test(request.path));

const SUPPRESS_EMBEDS = 4;
const EPHEMERAL = 64;

describe("the Discord door's start", () => {
  it("finds its server and the four channels by name, and saves their ids", async () => {
    const home = discord.home();
    discord.channel(home.guildId, "general");
    const { door, saved } = open();

    await door.connect(nothing);

    expect(saved).toEqual([home]);
    const ref = await door.post("needsYou", { text: "[test] Found." });
    expect(ref.channelId).toBe(home.channels.needsYou);
    expect(discord.messages(home.channels.needsYou).map((message) => message.content)).toEqual([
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
      "The bot is in no server: invite it to Bumbo's with the link `bumbo invite-url` prints.",
    );
  });

  it("stops when the bot is in two servers, saying so", async () => {
    discord.home();
    discord.home();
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
    discord.home();
    const { door } = open({ token: "made-up-wrong-token" });

    await expect(door.connect(nothing)).rejects.toThrow("An invalid token was provided.");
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
    const { where, home, next } = await connected();
    discord.say(home.channels.needsYou, "[test] Which are done?");
    const [message] = discord.messages(home.channels.needsYou);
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
    const { where, home, next } = await connected();
    discord.say(home.channels.needsYou, "[test] Keep it?");
    const [message] = discord.messages(home.channels.needsYou);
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
    const { where, home, next } = await connected();
    discord.say(home.channels.needsYou, "[test] Which?");
    const [message] = discord.messages(home.channels.needsYou);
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
    const home = discord.home();
    const { door } = open();
    const seen: string[] = [];
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await door.connect(async (event) => {
      seen.push(event.kind);
      if (seen.length === 1) throw new Error("made to fail");
    });
    const where = {
      applicationId: discord.applicationId,
      guildId: home.guildId,
      channelId: home.channels.chat,
    };

    discord.dispatch("INTERACTION_CREATE", modalInteraction(where, "test-one", {}));
    discord.dispatch("INTERACTION_CREATE", modalInteraction(where, "test-two", {}));

    await vi.waitFor(() => expect(seen).toEqual(["modal", "modal"]));
    expect(said).toHaveBeenCalledWith("A Discord event failed: made to fail");
    said.mockRestore();
  });
});

describe("an event raised at the Discord door", () => {
  it("reaches the listener with a respond that records its use, and sends Discord nothing", async () => {
    discord.home();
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
    const home = discord.home();
    const { door } = open();
    const got: DoorEvent[] = [];
    await door.connect(async (event) => void got.push(event));
    const message = {
      kind: "message" as const,
      userId: DANIEL,
      ref: { channelId: home.channels.chat, messageId: "1000000000000000099" },
      text: "[test] Add buy twine",
      topLevel: true,
    };

    expect(await door.raise(message)).toEqual({ uses: [] });
    expect(got).toEqual([message]);
  });

  it("fails when the listener does, since whoever raised it is there to be told", async () => {
    discord.home();
    const { door } = open();
    await door.connect(async () => {
      throw new Error("made to fail");
    });

    await expect(
      door.raise({ kind: "select", userId: DANIEL, customId: "test-done", values: ["1"] }),
    ).rejects.toThrow("made to fail");
  });
});
