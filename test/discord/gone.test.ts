import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discordDoor } from "../../src/door/discord/discord.ts";
import { DISCORD } from "../../src/door/discord/kind.ts";
import { type Bumbo, startBumbo } from "../../src/engine/bumbo.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { point } from "../../src/host/link.ts";
import type { GitHubApi } from "../../src/updater/github.ts";
import { readUpdate, writeUpdate } from "../../src/updater/update.ts";
import { addAt, answeringChecks } from "../support/bumbo.ts";
import { type FakeClock, fakeClock } from "../support/clock.ts";
import { DANIEL, home } from "../support/daniel.ts";
import { write } from "../support/home.ts";
import { fakeUnits, plant } from "../support/updates.ts";
import { type FakeDiscord, type FakeServer, fakeDiscord } from "./fake-discord.ts";

// A whole Bumbo on the Discord door, against a stand-in for Discord on this machine, and a message
// of its own deleted as someone in the server would delete it.
let discord: FakeDiscord;
let server: FakeServer;
let bumbo: Bumbo | undefined;

beforeEach(async () => {
  discord = await fakeDiscord();
  server = discord.server();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await bumbo?.close();
  bumbo = undefined;
  await discord.close();
  vi.restoreAllMocks();
});

// Every time is Taipei's, the home's zone.
const at = (day: number, time: string) => `2026-12-${day}T${time}+08:00`;

/** A GitHub that publishes nothing. */
const unpublished: GitHubApi = {
  latest: async () => undefined,
  commitOf: async () => undefined,
  files: async () => new Map(),
};

/** A GitHub whose latest release is v0.2.0. */
const published: GitHubApi = {
  latest: async () => ({ tag: "v0.2.0" }),
  commitOf: async () => "a1".repeat(20),
  files: async () => new Map(),
};

/** Starts a Bumbo on `dir`, on a Discord door of its own. */
async function startOn(dir: string, clock: FakeClock, github = unpublished, fault?: string) {
  const door = discordDoor({
    token: discord.token,
    rest: discord.api,
    settings: { channels: {} },
    save() {},
  });
  bumbo = await startBumbo({
    homeDir: dir,
    checkIds: DISCORD.checkIds,
    door: () => door,
    harnessFactory: answeringChecks(() => fakeHarness()),
    clock,
    sessions: {
      claudeCode: join(dir, "sessions", "claude-code"),
      opencode: join(dir, "sessions", "opencode"),
    },
    state: `${dir}-state`,
    release: { tag: "dev", commit: "0000000" },
    current: `${dir}-current`,
    service: fakeUnits().service,
    github: () => github,
    host: { installFiles: [], fault: () => fault },
  });
  await bumbo.checked;
  return door;
}

/** A Bumbo started on the 18th at 08:00, its brief posted and one three-day card asked. */
async function started() {
  const dir = home();
  addAt(dir, at(16, "12:00"), ["Oil the gate"]);
  addAt(dir, at(17, "12:00"), ["Stamps"]);
  const clock = fakeClock(at(18, "08:00"));
  const door = await startOn(dir, clock);
  const only = (channelId: string) => {
    const [message, ...more] = discord.messages(channelId);
    if (!message || more.length > 0) throw new Error("Expected one message");
    return message;
  };
  const card = only(server.channels.needsYou);
  const brief = only(server.channels.brief);
  return { dir, clock, door, card, brief };
}

/** Makes Discord refuse the next edit of a message, for a reason that may pass. */
const refuseOnce = ({ channel_id, id }: { channel_id: string; id: string }) =>
  discord.fail("PATCH", new RegExp(`^/channels/${channel_id}/messages/${id}$`), 403, 1);

/** The card's message as Discord holds it. */
const cardNow = ({ id }: { id: string }) =>
  discord.messages(server.channels.needsYou).find((message) => message.id === id);

/** How many edits of a message Discord was asked for. */
const edits = ({ channel_id, id }: { channel_id: string; id: string }) =>
  discord.requests.filter(
    ({ method, path }) => method === "PATCH" && path === `/channels/${channel_id}/messages/${id}`,
  ).length;

/** How many times Discord was asked for a message. */
const reads = ({ channel_id, id }: { channel_id: string; id: string }) =>
  discord.requests.filter(
    ({ method, path }) => method === "GET" && path === `/channels/${channel_id}/messages/${id}`,
  ).length;

/** What `#activity` holds. */
const texts = () => discord.messages(server.channels.activity).map(({ content }) => content);

/** The lines `#activity` has about messages given up on. */
const gaveUps = () => texts().filter((text) => text.startsWith("Gave up on"));

const briefText = () => discord.messages(server.channels.brief).at(-1)?.content ?? "";

const todo = (
  door: ReturnType<typeof discordDoor>,
  subcommand: string,
  options: Record<string, string>,
) => door.raise({ kind: "command", userId: DANIEL, name: "todo", subcommand, options });

const add = (door: ReturnType<typeof discordDoor>, text: string) => todo(door, "add", { text });

/** The last message in `#needs-you`, which has `words` in it. */
function cardThatSays(words: string) {
  const card = discord.messages(server.channels.needsYou).at(-1);
  if (!card?.content.includes(words)) throw new Error(`Expected a card that says ${words}`);
  return card;
}

const press = (door: ReturnType<typeof discordDoor>, action: "skip" | "retry") =>
  door.raise({ kind: "button", userId: DANIEL, customId: `release:${action}:v0.2.0` });

const tryAgain = (door: ReturnType<typeof discordDoor>) => press(door, "retry");

/** A Bumbo on whose home an older one offered release v0.2.0, on a card that is still open. */
async function offered() {
  const dir = home();
  const clock = fakeClock(at(18, "08:00"));
  const older = await startOn(dir, clock);
  const ref = await older.post("needsYou", {
    text: "Release v0.2.0 is ready.",
    components: [
      { kind: "button", customId: "release:skip:v0.2.0", label: "Not now", style: "secondary" },
    ],
  });
  await bumbo?.close();
  plant({ home: dir }, { tag: "v0.2.0", state: "offered", card: { kind: "update", ref } });
  const door = await startOn(dir, clock);
  return { door, card: cardThatSays("Release v0.2.0 is ready") };
}

/** A Bumbo whose update to v0.2.0 failed, which has asked on a card of its own to try again. */
async function failed() {
  const dir = home();
  const clock = fakeClock(at(18, "08:00"));
  // The link the installer leaves, which an update begins from.
  point(`${dir}-current`, "v0.1.0");
  const door = await startOn(dir, clock, published);
  await clock.advance(10 * 60_000);
  // The end the supervisor writes of an update that failed.
  const update = readUpdate(`${dir}-state`);
  if (!update) throw new Error("Expected an update");
  writeUpdate(`${dir}-state`, { ...update, state: "failed", reason: "the probe failed" });
  await clock.advance(60_000);
  return { dir, clock, door, card: cardThatSays("Update to v0.2.0 failed") };
}

/** A Bumbo that holds release v0.2.0, since its host has a fault, and has said so on a card. */
async function held() {
  const dir = home();
  const clock = fakeClock(at(18, "08:00"));
  point(`${dir}-current`, "v0.1.0");
  const door = await startOn(dir, clock, published, "no bus");
  await clock.advance(10 * 60_000);
  return { door, card: cardThatSays("Release v0.2.0 waits") };
}

describe("a message of Bumbo's that was deleted", () => {
  it("is a card edited once more at most, over three sweeps, with the brief's count right", async () => {
    const { clock, door, card } = await started();
    expect(briefText()).toContain("**Needs you**: 1 card in #needs-you");
    discord.remove(card.channel_id, card.id);
    const before = edits(card);

    // A change to the list edits every open three-day card.
    await add(door, "Glue");
    expect(briefText()).not.toContain("Needs you");
    for (let sweep = 0; sweep < 3; sweep += 1) await clock.advance(60_000);

    expect(edits(card) - before).toBeLessThanOrEqual(1);
    expect(briefText()).not.toContain("Needs you");

    await clock.advanceTo(at(19, "08:00"));
    expect(edits(card) - before).toBe(1);
    // The two asked about on the 19th, and not the one that is gone.
    expect(briefText()).toContain("**Needs you**: 2 cards in #needs-you");
    const gaveUp = "Gave up on the card about item 1: its message is gone.";
    expect(texts().filter((text) => text === gaveUp)).toHaveLength(1);
  });

  it("is a release's card edited once at most, over three sweeps, with one line", async () => {
    const { clock, door, card } = await failed();
    discord.remove(card.channel_id, card.id);
    const before = edits(card);

    await tryAgain(door);
    for (let sweep = 0; sweep < 3; sweep += 1) await clock.advance(60_000);

    expect(edits(card) - before).toBe(1);
    const gaveUp = "Gave up on the card about release v0.2.0: its message is gone.";
    expect(texts().filter((text) => text === gaveUp)).toHaveLength(1);
  });

  it("is a release's card given up on by the sweep that finds it gone", async () => {
    const { clock, door, card } = await failed();
    refuseOnce(card);
    refuseOnce(card);
    await tryAgain(door);
    discord.remove(card.channel_id, card.id);
    const before = edits(card);

    for (let sweep = 0; sweep < 3; sweep += 1) await clock.advance(60_000);

    expect(edits(card) - before).toBe(1);
    const gaveUp = "Gave up on the card about release v0.2.0: its message is gone.";
    expect(texts().filter((text) => text === gaveUp)).toHaveLength(1);
  });

  it.each([
    ["an update card", offered],
    ["a failure card", failed],
    ["a held release's card", held],
  ])("is %s given up on by the next refresh, and counted no more", async (_, asked) => {
    const { door, card } = await asked();
    await add(door, "Glue");
    expect(briefText()).toContain("**Needs you**: 1 card in #needs-you");
    discord.remove(card.channel_id, card.id);

    await add(door, "Twine");

    expect(briefText()).not.toContain("Needs you");
    const gaveUp = "Gave up on the card about release v0.2.0: its message is gone.";
    expect(gaveUps()).toEqual([gaveUp]);

    for (const text of ["Nails", "Paint", "Rope"]) await add(door, text);

    expect(briefText()).not.toContain("Needs you");
    expect(gaveUps()).toEqual([gaveUp]);
  });

  it.each([
    { kind: "an update card", asked: offered, action: "skip", receipt: "Release v0.2.0 is ready" },
    { kind: "a failure card", asked: failed, action: "retry", receipt: "Updating to v0.2.0…" },
  ] as const)("leaves $kind that is still there as it was, to be pressed", async (release) => {
    const { asked, action, receipt } = release;
    const { door, card } = await asked();
    const before = { edits: edits(card), reads: reads(card), card: structuredClone(cardNow(card)) };

    await add(door, "Glue");

    expect(reads(card) - before.reads).toBe(1);
    expect(edits(card)).toBe(before.edits);
    expect(cardNow(card)).toEqual(before.card);
    expect(cardNow(card)?.components).not.toEqual([]);
    expect(briefText()).toContain("**Needs you**: 1 card in #needs-you");

    await press(door, action);

    expect(cardNow(card)).toMatchObject({
      content: expect.stringContaining(receipt),
      components: [],
    });
  });

  it("leaves a release's card open when the door cannot be asked", async () => {
    const { clock, door, card } = await failed();
    await add(door, "Glue");
    discord.remove(card.channel_id, card.id);
    discord.fail("GET", new RegExp(`^/channels/${card.channel_id}/messages/${card.id}$`), 403, 1);

    await add(door, "Twine");

    // The rest of the refresh is made, and the card is still counted.
    expect(briefText()).toContain("Twine");
    expect(briefText()).toContain("**Needs you**: 1 card in #needs-you");
    expect(gaveUps()).toEqual([]);

    await clock.advance(60_000);

    expect(briefText()).not.toContain("Needs you");
    expect(gaveUps()).toEqual(["Gave up on the card about release v0.2.0: its message is gone."]);
  });

  it("is a release's card given up on once, when pressed while a refresh looks for it", async () => {
    const { door, card } = await failed();
    discord.remove(card.channel_id, card.id);
    const before = reads(card);
    const look = discord.hold(
      "GET",
      new RegExp(`^/channels/${card.channel_id}/messages/${card.id}$`),
    );
    const adding = add(door, "Glue");
    await vi.waitFor(() => expect(reads(card) - before).toBe(1));
    // The press reads the card as open, and its rewrite waits for the refresh to end.
    const pressing = tryAgain(door);
    await new Promise((resolve) => setImmediate(resolve));

    look();
    const [, { uses }] = await Promise.all([adding, pressing]);

    expect(uses.map(({ args }) => args[0])).toContain("Updating to v0.2.0…");
    expect(gaveUps()).toEqual(["Gave up on the card about release v0.2.0: its message is gone."]);
    expect(edits(card)).toBe(0);
  });

  it("is a closed release's card given up on once, when its outcome waits behind the edit", async () => {
    const { dir, clock, door, card } = await failed();
    // The press's own rewrite, and the one the refresh after it tries: the card is left owed one.
    refuseOnce(card);
    refuseOnce(card);
    await tryAgain(door);
    discord.remove(card.channel_id, card.id);
    const owedEdit = discord.hold(
      "PATCH",
      new RegExp(`^/channels/${card.channel_id}/messages/${card.id}$`),
    );
    const adding = add(door, "Glue");
    await vi.waitFor(() => expect(edits(card)).toBe(3));
    const update = readUpdate(`${dir}-state`);
    if (!update) throw new Error("Expected an update");
    writeUpdate(`${dir}-state`, { ...update, state: "checked" });
    point(`${dir}-current`, "v0.2.0");
    // The press reports the outcome, whose rewrite of the card waits for the refresh to end.
    const pressing = tryAgain(door);
    await new Promise((resolve) => setImmediate(resolve));

    owedEdit();
    await Promise.all([adding, pressing]);
    await clock.advance(60_000);

    expect(gaveUps()).toEqual(["Gave up on the card about release v0.2.0: its message is gone."]);
    expect(edits(card)).toBe(3);
    expect(discord.messages(server.channels.needsYou)).toEqual([]);
    const link = "https://github.com/Chan-Software-Services/bumbo/releases/tag/v0.2.0";
    expect(texts()).toContain(`Updated from v0.1.0 to v0.2.0. ${link}`);
  });

  it("is a brief that is never edited again", async () => {
    const { clock, door, brief } = await started();
    discord.remove(brief.channel_id, brief.id);
    const before = edits(brief);

    await add(door, "Glue");
    for (let sweep = 0; sweep < 3; sweep += 1) await clock.advance(60_000);
    await add(door, "Twine");

    expect(edits(brief) - before).toBe(1);
    expect(texts()).toContain("Gave up on the brief for Fri 2026-12-18: its message is gone.");
  });
});

describe("a card whose edit failed for another reason", () => {
  it("is closed by a later sweep", async () => {
    const { clock, door, card } = await started();
    refuseOnce(card);
    const before = edits(card);

    await todo(door, "done", { numbers: "1" });
    // The row already says how the card ended, so the brief does not count it.
    expect(briefText()).not.toContain("Needs you");
    expect(cardNow(card)?.components).not.toEqual([]);

    await clock.advance(60_000);

    expect(cardNow(card)).toMatchObject({ content: "Done on Fri 18 Dec.", components: [] });
    expect(edits(card) - before).toBe(2);
    expect(briefText()).not.toContain("Needs you");
  });

  it("is closed by a later sweep although the to-do cannot be read", async () => {
    const { dir, clock, door, card } = await started();
    refuseOnce(card);
    await todo(door, "done", { numbers: "1" });
    write(dir, "todo/2026-12-18.md", "Made-up words that are no day file.\n");

    await clock.advance(60_000);

    expect(cardNow(card)).toMatchObject({ content: "Done on Fri 18 Dec.", components: [] });
  });

  it("makes an owed edit after a restart", async () => {
    const { dir, clock, door, card } = await started();
    refuseOnce(card);
    await todo(door, "done", { numbers: "1" });
    await bumbo?.close();

    await startOn(dir, clock);

    expect(cardNow(card)).toMatchObject({ content: "Done on Fri 18 Dec.", components: [] });
  });
});

describe("a release's card whose edit failed for another reason", () => {
  it("loses its buttons at a later sweep", async () => {
    const { clock, door, card } = await failed();
    // Twice: the press's own edit, and the one the brief's refresh may try after it.
    refuseOnce(card);
    refuseOnce(card);

    await tryAgain(door);
    expect(cardNow(card)?.components).not.toEqual([]);
    await clock.advance(60_000);

    expect(cardNow(card)).toMatchObject({
      content: "Updating to v0.2.0…",
      components: [],
    });
  });

  it("makes an owed edit at the next start's first sweep, when stopped before the edit", async () => {
    const { dir, clock, door, card } = await failed();
    // Every edit fails as one that never left: what is kept is what the rows hold.
    vi.spyOn(door, "edit").mockRejectedValue(new Error("Made-up stop"));
    await tryAgain(door);
    await bumbo?.close();
    expect(cardNow(card)?.components).not.toEqual([]);

    await startOn(dir, clock, published);

    expect(cardNow(card)).toMatchObject({
      content: "Updating to v0.2.0…",
      components: [],
    });
  });
});
