import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Paths } from "../../src/cli/paths.ts";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { gitHubApi } from "../../src/updater/github.ts";
import { freshUpdate, readUpdate, type Step, type Update } from "../../src/updater/update.ts";
import { activity, say, start, texts } from "../support/bumbo.ts";
import { type FakeClock, fakeClock } from "../support/clock.ts";
import { DANIEL, press, receipt, said } from "../support/daniel.ts";
import { fakeGitHub, REPO } from "../support/github.ts";
import { lockHolder, settled } from "../support/updater.ts";
import {
  type FakeUnits,
  FROM,
  fakeUnits,
  host,
  recorded,
  runs,
  SHA,
  TAG,
  updateIs,
} from "../support/updates.ts";

// Nine in the morning in Taipei, outside quiet hours; half past eleven at night, inside them.
const NINE = "2026-03-02T09:00:00+08:00";
const LATE = "2026-03-02T23:30:00+08:00";
const MINUTE = 60_000;
const HALF_AN_HOUR = 30 * MINUTE;
const NEWER = "v0.3.0";

const offer = (tag: string) =>
  `Release ${tag} is ready (commit 1234567).\nhttps://github.com/${REPO}/releases/tag/${tag}`;
const OFFER = offer(TAG);
const BUTTONS = [
  { kind: "button", customId: `release:update:${TAG}`, label: "Update", style: "primary" },
  { kind: "button", customId: `release:skip:${TAG}`, label: "Not now", style: "secondary" },
];
const UPDATE = `release:update:${TAG}`;
const NOT_NOW = `release:skip:${TAG}`;
const TRY_AGAIN = `release:retry:${TAG}`;
const INSTALL_ANYWAY = `release:anyway:${TAG}`;

const UPDATING = `Updating to ${TAG}…`;
const UPDATED = `Updated to ${TAG}.`;
const ALREADY = receipt("Already updating.");
const NEWER_RUNS = receipt(`This card is out of date; ${NEWER} is newer.`);
const REASON = "the model check was refused";
const FAILED = `Update to ${TAG} failed: ${REASON}. Still on ${FROM}.`;
const PINGED = `<@${DANIEL}> ${FAILED}`;

afterEach(() => {
  vi.restoreAllMocks();
});

interface Given {
  /** The host, when a Bumbo has run on it before. */
  paths?: Paths;
  /** The door that Bumbo's cards are behind. */
  door?: FakeDoor;
  /** What the made-up GitHub has published, the latest last. */
  published?: string[];
  time?: string;
  synchronized?: () => Promise<boolean>;
  units?: FakeUnits;
  harness?: ReturnType<typeof fakeHarness>;
}

/**
 * A Bumbo started on a made-up host that runs `FROM`, beside a made-up GitHub, whose first release
 * check is over.
 */
async function running({
  paths = host(),
  door: behind,
  published = [TAG],
  time = NINE,
  synchronized,
  units = fakeUnits(),
  harness,
}: Given = {}) {
  const github = await fakeGitHub();
  for (const tag of published) github.publish(tag, SHA);
  const clock = fakeClock(time, synchronized);
  const { door, bumbo } = await start(paths.home, clock, {
    door: behind,
    harness,
    state: paths.state,
    current: paths.current,
    release: { tag: FROM, commit: "0000000" },
    service: units.service,
    github: (repo) => gitHubApi(repo, { api: github.url }),
  });
  await passes(clock, 0);
  return { paths, github, units, clock, door, bumbo };
}

/** Lets `ms` pass, once what is under way has reached its next wait. */
async function passes(clock: FakeClock, ms: number): Promise<void> {
  await settled();
  await clock.advance(ms);
}

/** Every message in `#needs-you` as it reads now: its text, then the labels of its buttons. */
const shown = (door: FakeDoor) =>
  door
    .posts("needsYou")
    .map(({ text, components = [] }) => [
      text,
      ...components.map((component) => (component.kind === "button" ? component.label : "?")),
    ]);

/** The id of the one message in `#needs-you`. */
async function only(door: FakeDoor): Promise<string> {
  const [post, ...others] = await door.recentOwnPosts("needsYou", 5);
  if (!post || others.length > 0) throw new Error("Not one message in #needs-you");
  return post.ref.messageId;
}

/** The update a press began, once its supervisor has been started. */
async function begun(paths: Paths): Promise<Update> {
  await settled();
  const update = readUpdate(paths.state);
  if (!update) throw new Error("No update was begun");
  return update;
}

/** The supervisor ends the update under way as `outcome` says, and its unit is gone. */
function ends(paths: Paths, units: FakeUnits, outcome: Partial<Update>): Update {
  const update = readUpdate(paths.state);
  if (!update) throw new Error("No update is under way");
  units.loaded.delete(update.tag);
  return updateIs(paths, { ...update, ...outcome });
}

const fails = (paths: Paths, units: FakeUnits, outcome: Partial<Update> = {}) =>
  ends(paths, units, { state: "failed", step: "2", reason: REASON, ...outcome });

/** The supervisor switched to the new release, which passed its self-check. */
function succeeds(paths: Paths, units: FakeUnits): Update {
  runs(paths, TAG);
  return ends(paths, units, { state: "checked", step: "4" });
}

describe("the release check", () => {
  it("offers a newer release once, as a card naming the commit its tag is at", async () => {
    const { door, clock, github } = await running();

    // The made-up release is cut from `dev` and its tag is annotated: only `/commits/tags/<tag>` has
    // the commit.
    expect(door.posts("needsYou")).toEqual([
      { text: OFFER, components: BUTTONS, suppressEmbeds: true, allowedMentions: { users: [] } },
    ]);
    expect(github.asked).toEqual([
      `/repos/${REPO}/releases/latest`,
      `/repos/${REPO}/commits/tags/${TAG}`,
    ]);

    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([[OFFER, "Update", "Not now"]]);
    expect(github.asked).toHaveLength(3);
  });

  it("offers neither the release that runs nor an older one", async () => {
    const same = await running({ published: [FROM] });
    const paths = host();
    runs(paths, NEWER);
    const older = await running({ paths });

    expect(shown(same.door)).toEqual([]);
    expect(shown(older.door)).toEqual([]);
    expect(older.github.asked).toEqual([`/repos/${REPO}/releases/latest`]);
  });

  it("takes the buttons of an older release's card when it offers a newer one", async () => {
    const { door, clock, github, bumbo, paths } = await running();

    github.publish(NEWER, SHA);
    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([
      [`${OFFER} Superseded by ${NEWER}.`],
      [offer(NEWER), "Update", "Not now"],
    ]);
    await bumbo.close();
    expect(recorded(paths.home).cards).toMatchObject([
      { kind: "update", subject: TAG, state: "void" },
      { kind: "update", subject: NEWER, state: "open" },
    ]);
  });
});

describe("a card that is superseded", () => {
  it("keeps the words it had, whatever release runs by then", async () => {
    const { door, paths, units, clock, github } = await running();
    await press(door, UPDATE);
    await begun(paths);
    fails(paths, units);
    await passes(clock, MINUTE);
    // Since the card said "Still on v0.1.0.", another release was installed at a terminal.
    runs(paths, "v0.1.5");

    github.publish(NEWER, SHA);
    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([
      [FAILED],
      [`${FAILED} Superseded by ${NEWER}.`],
      [offer(NEWER), "Update", "Not now"],
    ]);
  });

  it("loses the mention of whoever the settings named when it was pinged", async () => {
    const first = await running();
    await press(first.door, UPDATE);
    await begun(first.paths);
    fails(first.paths, first.units);
    await passes(first.clock, MINUTE);
    expect(shown(first.door)).toEqual([[FAILED], [PINGED, "Try again"]]);
    await first.bumbo.close();
    const settings = join(first.paths.home, "settings/bumbo.json");
    writeFileSync(settings, readFileSync(settings, "utf8").replace(DANIEL, "200000000000000002"));

    const { door } = await running({
      paths: first.paths,
      door: first.door,
      published: [TAG, NEWER],
    });

    expect(shown(door)).toEqual([
      [FAILED],
      [`${FAILED} Superseded by ${NEWER}.`],
      [offer(NEWER), "Update", "Not now"],
    ]);
  });
});

describe("Not now", () => {
  it("declines the release, which is not offered again", async () => {
    const { door, clock, bumbo, paths } = await running();

    expect(said(await press(door, NOT_NOW))).toEqual(receipt(`Not installing ${TAG}.`));
    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([[`${OFFER} Not installed.`]]);
    expect(readUpdate(paths.state)).toBeUndefined();
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, commit_sha: SHA, state: "declined", card_id: 1 }],
      cards: [{ id: 1, kind: "update", state: "answered" }],
    });
  });

  it("leaves a release older than the declined one unoffered, when GitHub names it the latest", async () => {
    const { door, clock, github } = await running();
    await press(door, NOT_NOW);

    github.publish("v0.1.5", SHA);
    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([[`${OFFER} Not installed.`]]);
  });
});

describe("Update", () => {
  it("begins the update, starts its supervisor once and says so on the card", async () => {
    const { door, paths, units, bumbo } = await running();

    expect(said(await press(door, UPDATE))).toEqual(receipt(UPDATING));

    expect(await begun(paths)).toMatchObject({
      tag: TAG,
      commit: SHA,
      from: FROM,
      state: "running",
      step: "1",
      skipModelCheck: false,
    });
    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
    expect(shown(door)).toEqual([[UPDATING]]);

    expect(said(await press(door, UPDATE))).toEqual(ALREADY);

    expect(units.started).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "approved", card_id: 1 }],
      cards: [{ id: 1, state: "answered" }],
    });
  });

  it("is answered in words when update.json cannot be read, and begins nothing", async () => {
    const { door, paths, units } = await running();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(join(paths.state, "update.json"), "{}\n");

    expect(said(await press(door, UPDATE))).toEqual([
      ["defer", { ephemeral: true }],
      ["followUp", expect.stringMatching(/^That failed: .*update\.json is no update/)],
    ]);

    expect(logged).toHaveBeenCalledWith(expect.stringContaining("update.json is no update"));
    expect(units.started).toEqual([]);
    expect(shown(door)).toEqual([[OFFER, "Update", "Not now"]]);
  });

  it("is answered at once while a second process holds the update lock, and after it began its own update", async () => {
    const { door, paths, units, bumbo } = await running();
    const theirs = freshUpdate({
      tag: NEWER,
      commit: SHA,
      from: FROM,
      skipModelCheck: false,
      updateId: "theirs",
      attemptId: "theirs-1",
      at: new Date(NINE),
    });
    // It holds the lock for as long as this test lets it: a press that waited would never end.
    const holder = await lockHolder(paths, { thenWrites: theirs });

    expect(said(await press(door, UPDATE))).toEqual(ALREADY);

    expect(readUpdate(paths.state)).toBeUndefined();
    expect(shown(door)).toEqual([[OFFER, "Update", "Not now"]]);

    await holder.letGoAfter(0);
    await holder.ended;

    expect(said(await press(door, UPDATE))).toEqual(ALREADY);

    expect(readUpdate(paths.state)).toEqual(theirs);
    expect(shown(door)).toEqual([[OFFER, "Update", "Not now"]]);
    expect(units.started).toEqual([]);
    await bumbo.close();
    expect(recorded(paths.home).releases).toMatchObject([{ tag: TAG, state: "offered" }]);
  });

  it("and Not now change nothing during an update begun at a terminal, and its card is out of date after it", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    // `bumbo update v0.2.0`, whose supervisor runs.
    const theirs = updateIs(paths);
    units.loaded.add(TAG);

    expect(said(await press(door, UPDATE))).toEqual(ALREADY);
    expect(said(await press(door, NOT_NOW))).toEqual(ALREADY);

    expect(readUpdate(paths.state)).toEqual(theirs);
    expect(shown(door)).toEqual([[OFFER, "Update", "Not now"]]);
    expect(units.started).toEqual([]);

    succeeds(paths, units);

    expect(said(await press(door, UPDATE))).toEqual(
      receipt(`This card is out of date; ${TAG} is already running.`),
    );
    expect(shown(door)).toEqual([[UPDATED]]);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED]]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "checked", card_id: 1 }],
      cards: [{ id: 1, state: "answered" }],
    });
  });

  it("reports an update that failed at a terminal before it answers, and begins nothing over it", async () => {
    const { door, paths, units } = await running();
    // `bumbo update v0.2.0` failed, less than a minute ago.
    const failed = updateIs(paths, { state: "failed", step: "2", reason: REASON });

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
    expect(readUpdate(paths.state)).toEqual(failed);
    expect(units.started).toEqual([]);
  });

  it("on the card of a release older than the one that runs is refused, and the card loses its buttons", async () => {
    const { door, paths, bumbo } = await running();
    runs(paths, NEWER);

    expect(said(await press(door, UPDATE))).toEqual(NEWER_RUNS);

    expect(shown(door)).toEqual([[OFFER]]);
    expect(readUpdate(paths.state)).toBeUndefined();
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "offered" }],
      cards: [{ id: 1, state: "void" }],
    });
  });

  it("on a card the database has no row of is refused, and the card loses its buttons", async () => {
    const first = await running();
    await first.bumbo.close();
    // As a restore leaves it: the copy was made before the release was offered.
    const db = new DatabaseSync(join(first.paths.home, "store", "bumbo.db"));
    db.exec("DELETE FROM cards; DELETE FROM releases;");
    db.close();
    const { door, paths } = await running({ paths: first.paths, door: first.door, published: [] });

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[OFFER]]);
    expect(readUpdate(paths.state)).toBeUndefined();
  });
});

describe("an update that ended", () => {
  it("checked has its card say so, and a line in #activity, once and with no ping", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    await press(door, UPDATE);
    await begun(paths);
    succeeds(paths, units);

    await passes(clock, MINUTE);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED]]);
    expect(texts(door.posts("activity")).filter((line) => line === UPDATED)).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "checked", card_id: 1 }],
      cards: [{ id: 1, kind: "update", state: "answered" }],
    });
    expect(activity(paths.home).map(({ kind }) => kind)).toContain("updated");
  });

  it("failed is reported within a minute with a ping and Try again, while the sweep still waits for the clock", async () => {
    let synchronized = false;
    const { door, paths, units, clock } = await running({ synchronized: async () => synchronized });
    await press(door, UPDATE);
    const first = await begun(paths);
    fails(paths, units);

    await passes(clock, MINUTE);

    expect(door.posts("needsYou")[1]).toMatchObject({ allowedMentions: { users: [DANIEL] } });
    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
    expect(door.posts("brief")).toEqual([]);

    expect(said(await press(door, TRY_AGAIN))).toEqual(receipt(UPDATING));

    const second = await begun(paths);
    expect(second).toMatchObject({ state: "running", step: "1", attempts: 0, runs: 0 });
    expect(second.skipModelCheck).toBe(false);
    expect(second.updateId).not.toBe(first.updateId);
    expect(units.started).toEqual([
      { tag: TAG, from: FROM },
      { tag: TAG, from: FROM },
    ]);
    // The failure's message is the release's card now.
    expect(shown(door)).toEqual([[FAILED], [UPDATING]]);

    // The brief was held all along, and by nothing but the clock.
    synchronized = true;
    await passes(clock, MINUTE);
    expect(door.posts("brief")).toHaveLength(1);
  });

  it("failed a second time rewrites the card Try again was pressed on, and so does its success", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    await press(door, UPDATE);
    await begun(paths);
    fails(paths, units);
    await passes(clock, MINUTE);
    await press(door, TRY_AGAIN);
    await begun(paths);
    fails(paths, units);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED], [FAILED], [PINGED, "Try again"]]);

    await press(door, TRY_AGAIN);
    await begun(paths);
    succeeds(paths, units);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED], [FAILED], [UPDATED]]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "checked", card_id: 3 }],
      cards: [
        { id: 1, kind: "update", state: "answered" },
        { id: 2, kind: "update-failed", state: "answered" },
        { id: 3, kind: "update-failed", state: "answered" },
      ],
    });
  });

  it("failed with only the model check against it offers Install anyway, which skips that check", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    await press(door, UPDATE);
    await begun(paths);
    fails(paths, units, { modelOnly: true });

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Install anyway"]]);

    expect(said(await press(door, INSTALL_ANYWAY))).toEqual(receipt(UPDATING));

    expect(await begun(paths)).toMatchObject({ state: "running", step: "1", skipModelCheck: true });
    expect(units.started).toHaveLength(2);
    expect(shown(door)).toEqual([[FAILED], [UPDATING]]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "approved", card_id: 2 }],
      cards: [{ id: 1 }, { id: 2, kind: "update-failed", state: "answered" }],
    });
  });

  it("failed with the new release still the current one says to run bumbo doctor, with no buttons", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    await press(door, UPDATE);
    await begun(paths);
    runs(paths, TAG);
    // Its reason speaks of a rollback that did not happen: the link is what the card goes by.
    const reason = `the self-check failed; rolled back to ${FROM}`;
    fails(paths, units, { step: "5-end", reason });

    await passes(clock, MINUTE);

    const words = `Update to ${TAG} failed: ${reason}. Running ${TAG}, whose update failed; run bumbo doctor.`;
    expect(shown(door)).toEqual([[words], [`<@${DANIEL}> ${words}`]]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "failed", reason, card_id: 2 }],
      cards: [
        { id: 1, kind: "update", state: "answered" },
        { id: 2, kind: "update-failed", state: "answered" },
      ],
    });
  });

  it("failed leaves a card with Try again open", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    await press(door, UPDATE);
    await begun(paths);
    fails(paths, units);
    await passes(clock, MINUTE);

    await bumbo.close();

    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "failed", reason: REASON, card_id: 2 }],
      cards: [
        { id: 1, kind: "update", state: "answered" },
        { id: 2, kind: "update-failed", subject: TAG, state: "open" },
      ],
    });
  });

  it("failed keeps Try again when a press arrives from the buttons its first card had", async () => {
    const { door, paths, units, clock } = await running();
    await press(door, UPDATE);
    await begun(paths);
    const failed = fails(paths, units);
    await passes(clock, MINUTE);

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));
    expect(said(await press(door, NOT_NOW))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
    expect(readUpdate(paths.state)).toEqual(failed);
  });

  it("failed for more than the model check refuses an Install anyway an earlier card left", async () => {
    const { door, paths, units, clock } = await running();
    await press(door, UPDATE);
    await begun(paths);
    const failed = fails(paths, units);
    await passes(clock, MINUTE);

    expect(said(await press(door, INSTALL_ANYWAY))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
    expect(readUpdate(paths.state)).toEqual(failed);
    expect(units.started).toHaveLength(1);
  });

  it("failed is found by a start, which offers Install anyway only for a model check", async () => {
    const reports = [];
    for (const modelOnly of [false, true]) {
      const first = await running();
      await press(first.door, UPDATE);
      await begun(first.paths);
      await first.bumbo.close();
      fails(first.paths, first.units, { modelOnly });

      const { door } = await running({ paths: first.paths, door: first.door });

      reports.push(shown(door));
    }

    expect(reports).toEqual([
      [[FAILED], [PINGED, "Try again"]],
      [[FAILED], [PINGED, "Install anyway"]],
    ]);
  });

  it("failed again is reported again when the database was restored to a copy from before Try again", async () => {
    const first = await running();
    await press(first.door, UPDATE);
    await begun(first.paths);
    fails(first.paths, first.units);
    await passes(first.clock, MINUTE);
    await first.bumbo.close();
    // The supervisor's copy of the database, whose row says `failed` and that the failure was
    // reported.
    const database = join(first.paths.home, "store", "bumbo.db");
    const copy = `${database}.copy`;
    copyFileSync(database, copy);
    const second = await running({ paths: first.paths, door: first.door });
    await press(second.door, TRY_AGAIN);
    await begun(second.paths);
    await second.bumbo.close();
    // The rollback: the copy is the database again, and the update has failed.
    copyFileSync(copy, database);
    fails(second.paths, second.units);

    const { door } = await running({ paths: first.paths, door: first.door });

    expect(shown(door)).toEqual([[FAILED], [FAILED], [PINGED, "Try again"]]);
  });

  it("is reported in a new message when the bot never offered its release", async () => {
    const { door, paths, units, clock, bumbo } = await running({ published: [] });
    // `bumbo update v0.2.0`.
    updateIs(paths);
    units.loaded.add(TAG);
    await passes(clock, MINUTE);
    succeeds(paths, units);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED]]);
    const message = await only(door);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, commit_sha: SHA, state: "checked", card_id: 1 }],
      cards: [{ id: 1, kind: "update", subject: TAG, message_id: message, state: "answered" }],
    });
  });

  it("failed after its tag moved has Try again ask for the commit that failed", async () => {
    const { door, paths, units, clock } = await running();
    const moved = "fedcba0987654321fedcba0987654321fedcba09";
    // `bumbo update v0.2.0`, after the tag offered at `SHA` moved.
    updateIs(paths, { commit: moved, state: "failed", step: "1", reason: REASON });
    await passes(clock, MINUTE);

    await press(door, TRY_AGAIN);

    expect(await begun(paths)).toMatchObject({ state: "running", commit: moved });
    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
  });

  it("failed is reported in a card of its own when the bot never offered its release", async () => {
    const { door, paths, units, clock, bumbo } = await running({ published: [] });
    updateIs(paths);
    units.loaded.add(TAG);
    await passes(clock, MINUTE);
    fails(paths, units);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[PINGED, "Try again"]]);
    const message = await only(door);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "failed", card_id: 1 }],
      cards: [{ id: 1, kind: "update-failed", message_id: message, state: "open" }],
    });
  });

  it("failed has Try again refused once a newer release runs, or was offered", async () => {
    const ran = await running();
    await press(ran.door, UPDATE);
    await begun(ran.paths);
    fails(ran.paths, ran.units);
    await passes(ran.clock, MINUTE);
    const before = readUpdate(ran.paths.state);
    runs(ran.paths, NEWER);

    expect(said(await press(ran.door, TRY_AGAIN))).toEqual(NEWER_RUNS);

    // The refusal takes the buttons and leaves the card its words.
    expect(shown(ran.door)).toEqual([[FAILED], [FAILED]]);
    expect(readUpdate(ran.paths.state)).toEqual(before);

    const offered = await running();
    await press(offered.door, UPDATE);
    await begun(offered.paths);
    offered.github.publish(NEWER, SHA);
    await passes(offered.clock, HALF_AN_HOUR);
    const failed = fails(offered.paths, offered.units);
    await passes(offered.clock, MINUTE);

    expect(shown(offered.door)).toEqual([
      [FAILED],
      [offer(NEWER), "Update", "Not now"],
      [PINGED, "Try again"],
    ]);

    expect(said(await press(offered.door, TRY_AGAIN))).toEqual(NEWER_RUNS);

    expect(shown(offered.door)).toEqual([[FAILED], [offer(NEWER), "Update", "Not now"], [FAILED]]);
    expect(readUpdate(offered.paths.state)).toEqual(failed);
    await offered.bumbo.close();
    expect(recorded(offered.paths.home).cards).toMatchObject([
      { id: 1, state: "answered" },
      { id: 2, subject: NEWER, state: "open" },
      { id: 3, kind: "update-failed", state: "void" },
    ]);
  });

  it("failed is pinged with the door's own mention, which the card's last words are without", async () => {
    const door = fakeDoor({ mention: (userId) => `@[${userId}]` });
    const { paths, units, clock } = await running({ door });
    await press(door, UPDATE);
    await begun(paths);
    fails(paths, units);
    await passes(clock, MINUTE);
    expect(shown(door)).toEqual([[FAILED], [`@[${DANIEL}] ${FAILED}`, "Try again"]]);
    runs(paths, NEWER);

    await press(door, TRY_AGAIN);

    expect(shown(door)).toEqual([[FAILED], [FAILED]]);
  });
});

describe("a release's card that is being rewritten", () => {
  it("is not counted as open any more", async () => {
    const harness = fakeHarness();
    let status = "";
    harness.script(async ({ call }) => {
      status = (await call("status")).text;
      return "Done.";
    });
    const { door, bumbo } = await running({ harness });
    let take = () => {};
    vi.spyOn(door, "edit").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          take = resolve;
        }),
    );

    const pressed = press(door, NOT_NOW);
    await settled();
    await say(door, "what is open?");

    expect(status).toContain("Open cards: 0");
    take();
    await pressed;
    await bumbo.close();
  });
});

describe("a release's card whose message is gone", () => {
  it("is given up on with one line, and is not edited again", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    const [post] = await door.recentOwnPosts("needsYou", 5);
    if (!post) throw new Error("No card was posted");
    const edits = vi.spyOn(door, "edit");
    // Deleted as the press was on its way.
    door.remove(post.ref);

    await press(door, UPDATE);
    await begun(paths);
    succeeds(paths, units);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED]]);
    const gone = edits.mock.calls.filter(([ref]) => ref.messageId === post.ref.messageId);
    expect(gone).toHaveLength(1);
    expect(texts(door.posts("activity")).filter((line) => line.startsWith("Gave up"))).toEqual([
      `Gave up on the card about release ${TAG}: its message is gone.`,
    ]);
    await bumbo.close();
  });
});

describe("a card Discord would not rewrite", () => {
  const NOT_INSTALLED = `${OFFER} Not installed.`;

  /** Discord refuses the next rewrites of a message, and Bumbo's log says so. */
  function refusesRewrite(door: FakeDoor, times = 1) {
    const edit = vi.spyOn(door, "edit");
    for (let n = 0; n < times; n++) edit.mockRejectedValueOnce(new Error("Unknown Message"));
    return vi.spyOn(console, "error").mockImplementation(() => {});
  }

  it("is not asked about any more, and gets the words it is owed at the next press", async () => {
    const { door, paths, bumbo } = await running();
    // The press's own edit, and the try the board makes straight after it.
    const logged = refusesRewrite(door, 2);

    expect(said(await press(door, NOT_NOW))).toEqual(receipt(`Not installing ${TAG}.`));

    expect(shown(door)).toEqual([[OFFER, "Update", "Not now"]]);
    expect(logged).toHaveBeenCalledWith("Could not rewrite a release's card: Unknown Message");

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[NOT_INSTALLED]]);
    expect(readUpdate(paths.state)).toBeUndefined();
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "declined" }],
      cards: [{ id: 1, state: "answered" }],
    });
  });

  it("has its update's end in a new message at once, and on itself at a later try", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    await press(door, UPDATE);
    await begun(paths);
    succeeds(paths, units);
    refusesRewrite(door);

    await passes(clock, MINUTE);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED], [UPDATED]]);
    expect(texts(door.posts("activity")).filter((line) => line === UPDATED)).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "checked", card_id: 2 }],
      cards: [
        { id: 1, kind: "update", state: "answered" },
        { id: 2, kind: "update", state: "answered" },
      ],
    });
  });
});

describe("an update that failed in quiet hours", () => {
  const HELD = `<@${DANIEL}> Update to ${TAG} failed.`;

  it("has its card at once with its button and no mention, and its ping when they end", async () => {
    const { door, paths, units, clock } = await running({ time: LATE });
    await press(door, UPDATE);
    await begun(paths);
    fails(paths, units);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED], [FAILED, "Try again"]]);

    // To half past eight in the morning.
    await passes(clock, 9 * 60 * MINUTE);

    expect(shown(door)).toEqual([[FAILED], [FAILED, "Try again"], [HELD]]);
  });

  it("is pinged once they end by the Bumbo a restart leaves, which does not report it again", async () => {
    const first = await running({ time: LATE });
    await press(first.door, UPDATE);
    await begun(first.paths);
    fails(first.paths, first.units);
    await passes(first.clock, MINUTE);
    await first.bumbo.close();

    const { door, clock } = await running({ paths: first.paths, door: first.door });
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED], [FAILED, "Try again"], [HELD]]);
  });
});

describe("an update that runs", () => {
  it("is followed into the database, and has its supervisor started when its unit is not loaded", async () => {
    const { paths, units, clock, bumbo } = await running({ published: [] });
    // `bumbo update v0.2.0`, whose supervisor has ended without ending the update.
    updateIs(paths);

    await passes(clock, MINUTE);
    await passes(clock, MINUTE);

    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, commit_sha: SHA, state: "installing", card_id: null }],
      cards: [],
    });
  });

  it("has its supervisor started by a start only when its unit is not loaded", async () => {
    const gone = host();
    updateIs(gone);
    const there = host();
    updateIs(there);
    const loaded = fakeUnits();
    // Loaded, and not active: between two starts of it.
    loaded.loaded.add(TAG);

    const { units } = await running({ paths: gone, published: [] });
    await running({ paths: there, published: [], units: loaded });

    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
    expect(loaded.started).toEqual([]);
  });
});

describe("a start during an update that has the service down", () => {
  /** A Bumbo started on a host whose update is at `step`. */
  async function waiting(step: Step, units = fakeUnits()) {
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    const paths = host();
    updateIs(paths, { step });
    const clock = fakeClock(NINE);
    const { door, bumbo } = await start(paths.home, clock, {
      state: paths.state,
      current: paths.current,
      service: units.service,
    });
    let over = false;
    void bumbo.restart.then(() => {
      over = true;
    });
    return { paths, units, clock, door, said, isOver: () => over };
  }

  it.each(["3-switch", "5-clear"] as const)(
    "at %s waits with no database and no door, and starts the supervisor once",
    async (step) => {
      const { paths, units, clock, door, said, isOver } = await waiting(step);

      await passes(clock, 5000);
      await passes(clock, 5000);

      expect(said.mock.calls).toEqual([
        [`Waiting for the update to ${TAG}, which has the service down.`],
      ]);
      expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
      expect(door.calls).toEqual([]);
      expect(existsSync(join(paths.home, "store", "bumbo.db"))).toBe(false);
      expect(isOver()).toBe(false);

      fails(paths, units, { step: "5-end" });
      await passes(clock, 5000);
      await settled();

      expect(isOver()).toBe(true);
      expect(door.calls).toEqual([]);
    },
  );

  it("starts the supervisor at a later read when systemd-run failed at first", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const units = fakeUnits();
    units.failing = 1;

    const { clock } = await waiting("3-stop", units);
    await settled();

    expect(units.started).toEqual([]);
    expect(error.mock.calls).toEqual([
      [
        `Could not start the supervisor of the update to ${TAG}: systemd-run --user exited 1: no bus`,
      ],
    ]);

    await passes(clock, 5000);
    await passes(clock, 5000);

    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
  });

  it("is an ordinary start when the update is at a step that has the service up", async () => {
    const { paths, door, isOver } = await waiting("3-start");

    expect(existsSync(join(paths.home, "store", "bumbo.db"))).toBe(true);
    expect(door.calls).not.toEqual([]);
    expect(isOver()).toBe(false);
  });
});
