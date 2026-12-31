import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Paths } from "../../src/cli/paths.ts";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import type { UpdateHost } from "../../src/engine/updates.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { gitHubApi } from "../../src/updater/github.ts";
import {
  freshUpdate,
  readUpdate,
  SLEPT,
  type Step,
  type Update,
} from "../../src/updater/update.ts";
import { activity, say, start, texts } from "../support/bumbo.ts";
import { type FakeClock, fakeClock } from "../support/clock.ts";
import { DANIEL, press, receipt, said } from "../support/daniel.ts";
import { fakeGitHub, REPO } from "../support/github.ts";
import { lockHolder, settled, writeSelfCheck } from "../support/updater.ts";
import {
  type FakeUnits,
  FROM,
  fakeUnits,
  host,
  plant,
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
const TEN_MINUTES = 10 * MINUTE;
const HALF_AN_HOUR = 30 * MINUTE;
const NEWER = "v0.3.0";

/** Another commit, which the tag of a release was moved to. */
const MOVED = "fedcba0987654321fedcba0987654321fedcba09";

const PAGE = `https://github.com/${REPO}/releases/tag/${TAG}`;
const OFFER = `Release ${TAG} is ready (commit 1234567).\n${PAGE}`;
/** The buttons of the card on which an older Bumbo offered `TAG`. */
const UPDATE = `release:update:${TAG}`;
const NOT_NOW = `release:skip:${TAG}`;
const TRY_AGAIN = `release:retry:${TAG}`;
const INSTALL_ANYWAY = `release:anyway:${TAG}`;
const button = (customId: string, label: string) =>
  ({ kind: "button", customId, label, style: "primary" }) as const;
/** The file of a release that only the install puts on the made-up host. */
const UNIT = "deploy/bumbo.service";
const TRY_AGAIN_BUTTON = button(TRY_AGAIN, "Try again");

const UPDATING = `Updating to ${TAG}…`;
const UPDATED = `Updated to ${TAG}.`;
const CHECKED = `Updated from ${FROM} to ${TAG}. ${PAGE}`;
const ALREADY = receipt("Already updating.");
const NEWER_RUNS = receipt(`This card is out of date; ${NEWER} is newer.`);
const REASON = "the model check was refused";
const FAILED = `Update to ${TAG} failed: ${REASON}. Still on ${FROM}.`;
const PINGED = `<@${DANIEL}> ${FAILED}`;
const SLEPT_REASON = `${SLEPT}; rolled back to ${FROM}`;
const again = (reason: string) =>
  `The update to ${TAG} did not go through: ${reason}. Still on ${FROM}, and it is tried again by itself.`;

/** The rest of a held release's card, whose first sentence says why it is held. */
const byInstall = (tag = TAG) => `Still on ${FROM}.
To install it, run these in a terminal of the machine that Bumbo is on:
\`\`\`
git clone --branch ${tag} --depth 1 https://github.com/made-up/bumbo.git bumbo-${tag}
cd bumbo-${tag}
sudo ./deploy/install.sh
\`\`\``;
const needsInstall = (tag = TAG) =>
  `Release ${tag} does not go in by itself: it changes files that only the install may write. ${byInstall(tag)}`;
const HELD_CARD = needsInstall();
/** A fault of the host, in the words of `bumbo doctor`, and the card of a release that it holds. */
const FAULT = "the service manager does not answer: no bus";
const WAITS = `Release ${TAG} waits, since no update can be made on this host: ${FAULT}. ${byInstall()}`;
const FAULT_LINE = `No update can be made on this host: ${FAULT}.`;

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
  /** What keeps an update from being made on the host. */
  on?: Partial<UpdateHost>;
  harness?: ReturnType<typeof fakeHarness>;
}

/**
 * A Bumbo started on a made-up host that runs `FROM`, beside a made-up GitHub, whose first release
 * check is ten minutes away.
 */
async function running({
  paths = host(),
  door: behind,
  published = [TAG],
  time = NINE,
  synchronized,
  units = fakeUnits(),
  on = {},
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
    host: { installFiles: [], fault: () => undefined, ...on },
  });
  await passes(clock, 0);
  return { paths, github, units, clock, door, bumbo };
}

/** A host whose Bumbo ran and is closed, so that its database is there. */
async function stopped() {
  const { paths, door, bumbo } = await running({ published: [] });
  await bumbo.close();
  return { paths, door };
}

/** The same host, on which an older Bumbo offered `TAG` on a card that is still open. */
async function offered() {
  const { paths, door } = await stopped();
  const ref = await door.post("needsYou", {
    text: OFFER,
    components: [button(UPDATE, "Update"), button(NOT_NOW, "Not now")],
  });
  plant(paths, { state: "offered", card: { kind: "update", ref } });
  return { paths, door };
}

/** A Bumbo that began the update to the latest release by itself, which runs. */
async function updating(given: Given = {}) {
  const all = await running(given);
  await passes(all.clock, TEN_MINUTES);
  await begun(all.paths);
  return all;
}

/** A Bumbo whose first update failed as `outcome` says, and was reported. */
async function failing(given: Given = {}, outcome: Partial<Update> = {}) {
  const all = await updating(given);
  fails(all.paths, all.units, outcome);
  await passes(all.clock, MINUTE);
  return all;
}

/** A Bumbo whose first check found that `TAG` changes a file that only the install puts in. */
async function holding(given: Given = {}) {
  const all = await running({ published: [], on: { installFiles: [UNIT] }, ...given });
  all.github.publish(TAG, SHA, { [UNIT]: "another unit\n" });
  await passes(all.clock, TEN_MINUTES);
  return all;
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

/** How many times `#activity` says `line`. */
const told = (door: FakeDoor, line: string) =>
  texts(door.posts("activity")).filter((text) => text === line).length;

/** The door refuses every post that has `words` in it, until what this returns is called. */
function refuses(door: FakeDoor, words: string): () => void {
  const { post } = door;
  let refusing = true;
  vi.spyOn(door, "post").mockImplementation(async (channel, message) => {
    if (refusing && message.text.includes(words)) throw new Error("No route to host");
    return post(channel, message);
  });
  return () => {
    refusing = false;
  };
}

/** An update to `NEWER` that another process begins. */
const theirUpdate = () =>
  freshUpdate({
    tag: NEWER,
    commit: SHA,
    from: FROM,
    skipModelCheck: false,
    updateId: "theirs",
    attemptId: "theirs-1",
    at: new Date(NINE),
  });

/** The id of the one message in `#needs-you`. */
async function only(door: FakeDoor): Promise<string> {
  const [post, ...others] = await door.recentOwnPosts("needsYou", 5);
  if (!post || others.length > 0) throw new Error("Not one message in #needs-you");
  return post.ref.messageId;
}

/** The update that was begun, once its supervisor has been started. */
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
  it("begins a newer release's update by itself, ten awake minutes after the start", async () => {
    const { door, clock, github, paths, units, bumbo } = await running();

    await passes(clock, TEN_MINUTES - 1);

    expect(github.asked).toEqual([]);

    await passes(clock, 1);

    // The made-up release is cut from `dev` and its tag is annotated: only `/commits/tags/<tag>` has
    // the commit.
    expect(github.asked).toEqual([
      `/repos/${REPO}/releases/latest`,
      `/repos/${REPO}/commits/tags/${TAG}`,
    ]);
    expect(await begun(paths)).toMatchObject({
      tag: TAG,
      commit: SHA,
      from: FROM,
      state: "running",
      step: "1",
      skipModelCheck: false,
    });
    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
    expect(told(door, `Updating from ${FROM} to ${TAG}.`)).toBe(1);
    expect(shown(door)).toEqual([]);

    await passes(clock, 2 * HALF_AN_HOUR);

    // Nothing is asked while an update runs.
    expect(github.asked).toHaveLength(2);
    expect(units.started).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, commit_sha: SHA, state: "installing", card_id: null }],
      cards: [],
    });
  });

  it("asks nothing in the ten minutes after a sleep", async () => {
    const { clock, github } = await running();
    await passes(clock, 9 * MINUTE);
    clock.sleep(8 * 60 * MINUTE);

    await passes(clock, TEN_MINUTES - MINUTE);

    expect(github.asked).toEqual([]);

    await passes(clock, MINUTE);

    expect(github.asked).toHaveLength(2);
  });

  it("asks and begins nothing during an update begun at a terminal", async () => {
    const { door, clock, github, paths, units } = await running({ published: [NEWER] });
    const theirs = updateIs(paths);
    units.loaded.add(TAG);

    await passes(clock, HALF_AN_HOUR);

    expect(github.asked).toEqual([]);
    expect(readUpdate(paths.state)).toEqual(theirs);
    expect(units.started).toEqual([]);
    expect(texts(door.posts("activity")).filter((line) => line.startsWith("Updat"))).toEqual([]);
  });

  it.each([
    ["is missing", (paths: Paths) => rmSync(paths.current)],
    ["names no version", (paths: Paths) => runs(paths, "dev")],
  ])("asks nothing when the current link %s", async (_, change) => {
    const paths = host();
    change(paths);
    const { door, clock, github } = await running({ paths });

    await passes(clock, 2 * HALF_AN_HOUR);

    expect(github.asked).toEqual([]);
    expect(readUpdate(paths.state)).toBeUndefined();
    expect(shown(door)).toEqual([]);
  });

  it("begins neither the release that runs nor an older one", async () => {
    const same = await running({ published: [FROM] });
    const paths = host();
    runs(paths, NEWER);
    const older = await running({ paths });

    for (const { clock, github, paths: at } of [same, older]) {
      await passes(clock, TEN_MINUTES);

      expect(github.asked).toEqual([`/repos/${REPO}/releases/latest`]);
      expect(readUpdate(at.state)).toBeUndefined();
    }
  });

  it.each([
    { wanted: true, state: "offered" },
    { wanted: true, state: "failed", tries: 1 },
    { wanted: true, state: "failed", tries: 2 },
    { wanted: false, state: "failed", tries: 3 },
    { wanted: false, state: "failed", updateId: "of-an-older-bumbo" },
    { wanted: false, state: "declined" },
    { wanted: false, state: "checked" },
    { wanted: false, state: "installing" },
    { wanted: false, state: "approved" },
    // A row of a newer release than the latest.
    { wanted: false, state: "held", tag: NEWER },
  ])("goes by the row a release has: $wanted for $state, $tries, $tag", async (planted) => {
    const { wanted, ...row } = planted;
    const { paths } = await stopped();
    plant(paths, row);

    const { clock, units, door } = await running({ paths });
    await passes(clock, TEN_MINUTES);
    await settled();

    expect(units.started).toEqual(wanted ? [{ tag: TAG, from: FROM }] : []);
    expect(shown(door)).toEqual([]);
  });

  it("does not begin a release that Daniel went back from by hand, which an update had put in", async () => {
    const first = await updating();
    succeeds(first.paths, first.units);
    await passes(first.clock, MINUTE);
    await first.bumbo.close();
    runs(first.paths, FROM);

    const { clock, github } = await running({ paths: first.paths, units: first.units });
    await passes(clock, 2 * HALF_AN_HOUR);

    expect(github.asked).toContain(`/repos/${REPO}/releases/latest`);
    expect(first.units.started).toHaveLength(1);
  });

  it.each([
    ["with no row", undefined],
    ["with a row that was held", { state: "held" }],
    ["with a row that failed once", { state: "failed", tries: 1 }],
  ])("nor one that the install had put in, %s", async (_, row) => {
    const { paths } = await stopped();
    if (row) plant(paths, { ...row, card: "gone" });
    runs(paths, TAG);
    const second = await running({ paths, published: [] });
    await second.bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "checked" }),
    );
    runs(paths, FROM);

    const { clock, github, units } = await running({ paths });
    await passes(clock, TEN_MINUTES);

    expect(github.asked).toEqual([`/repos/${REPO}/releases/latest`]);
    expect(units.started).toEqual([]);
  });

  it("begins nothing while a second process holds the update lock", async () => {
    const { door, paths, units, clock, bumbo } = await running();
    const theirs = theirUpdate();
    // It holds the lock for as long as this test lets it: a check that waited would never end.
    const holder = await lockHolder(paths, { thenWrites: theirs });

    await passes(clock, TEN_MINUTES);

    expect(readUpdate(paths.state)).toBeUndefined();

    await holder.letGoAfter(0);
    await holder.ended;

    expect(readUpdate(paths.state)).toEqual(theirs);
    expect(units.started).toEqual([]);
    expect(shown(door)).toEqual([]);
    await bumbo.close();
    expect(recorded(paths.home).releases).toMatchObject([{ tag: FROM }]);
  });

  it("begins nothing when update.json cannot be read, and says so in the log", async () => {
    const { paths, units, clock, github } = await running();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(join(paths.state, "update.json"), "{}\n");

    await passes(clock, TEN_MINUTES);

    expect(logged).toHaveBeenCalledWith(
      expect.stringMatching(/^Could not check for a release: .*update\.json is no update/),
    );
    expect(github.asked).toEqual([]);
    expect(units.started).toEqual([]);
  });

  it("closes the open cards of older releases as superseded by the one it begins", async () => {
    const { paths, door } = await offered();

    const { clock, bumbo } = await running({ paths, door, published: [TAG, NEWER] });
    await passes(clock, TEN_MINUTES);

    expect(await begun(paths)).toMatchObject({ tag: NEWER });
    expect(shown(door)).toEqual([[`${OFFER} Superseded by ${NEWER}.`]]);
    await bumbo.close();
    expect(recorded(paths.home).cards).toMatchObject([
      { kind: "update", subject: TAG, state: "void" },
    ]);
  });
});

describe("a release that is held", () => {
  it("is not begun, and is told of on one card with the install's commands", async () => {
    const { door, paths, units, clock, bumbo } = await holding();

    expect(shown(door)).toEqual([[`<@${DANIEL}> ${HELD_CARD}`]]);
    expect(door.posts("needsYou")[0]).toMatchObject({ allowedMentions: { users: [DANIEL] } });

    await passes(clock, 2 * HALF_AN_HOUR);
    await bumbo.close();
    const again = await holding({ paths, door });
    await passes(again.clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([[`<@${DANIEL}> ${HELD_CARD}`]]);
    expect(readUpdate(paths.state)).toBeUndefined();
    expect(units.started).toEqual([]);
    await again.bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, commit_sha: SHA, state: "held", card_id: 1 }],
      cards: [{ id: 1, kind: "needs-install", subject: TAG, state: "open" }],
    });
  });
});

describe("a release that is held, and its card", () => {
  it("has the card at once in quiet hours with no mention, and the ping when they end", async () => {
    const { door, clock } = await holding({ time: LATE });

    expect(shown(door)).toEqual([[HELD_CARD]]);

    // To half past eight in the morning.
    await passes(clock, 9 * 60 * MINUTE);

    expect(shown(door)).toEqual([[HELD_CARD], [`<@${DANIEL}> Release ${TAG} needs the install.`]]);
  });

  it("is told of by the next check when the door refuses the card", async () => {
    const door = fakeDoor();
    const takes = refuses(door, "does not go in by itself");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { clock } = await holding({ door });

    expect(shown(door)).toEqual([]);

    takes();
    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([[`<@${DANIEL}> ${HELD_CARD}`]]);
  });

  it.each([
    { hour: "by day", time: undefined, shows: [[`<@${DANIEL}> ${HELD_CARD}`]] },
    {
      hour: "in quiet hours",
      time: LATE,
      shows: [[HELD_CARD], [`<@${DANIEL}> Release ${TAG} needs the install.`]],
    },
  ])(
    "is told of once when the door loses its answer to the card $hour",
    async ({ time, shows }) => {
      const door = fakeDoor();
      const { post } = door;
      let lost = 0;
      door.post = async (...args) => {
        const ref = await post(...args);
        if (!args[1].text.includes("does not go in by itself") || lost > 0) return ref;
        lost += 1;
        throw new Error("The answer was lost");
      };
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { clock, bumbo, paths } = await holding({ door, time });

      // To half past eight in the morning, when it began in the night.
      await passes(clock, 9 * 60 * MINUTE);

      expect(lost).toBe(1);
      expect(shown(door)).toEqual(shows);
      await bumbo.close();
      expect(recorded(paths.home).cards).toMatchObject([{ kind: "needs-install", state: "open" }]);
    },
  );

  it("is given up on when its message is gone, and is not posted again", async () => {
    const { door, clock, paths, bumbo } = await holding();
    const [post] = await door.recentOwnPosts("needsYou", 5);
    if (!post) throw new Error("No card was posted");
    door.remove(post.ref);

    await passes(clock, 2 * HALF_AN_HOUR);

    expect(shown(door)).toEqual([]);
    await bumbo.close();
    const again = await holding({ paths, door });
    await passes(again.clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([]);
    expect(told(door, `Gave up on the card about release ${TAG}: its message is gone.`)).toBe(1);
    expect(again.units.started).toEqual([]);
  });

  it("takes the place of an open card that an older Bumbo left", async () => {
    const { paths, door } = await offered();

    const { bumbo } = await holding({ paths, door });

    expect(shown(door)).toEqual([[HELD_CARD], [`<@${DANIEL}> ${HELD_CARD}`]]);
    await bumbo.close();
    expect(recorded(paths.home).cards).toMatchObject([
      { kind: "update", state: "answered" },
      { kind: "needs-install", state: "open" },
    ]);
  });

  it("closes the open cards of older releases as superseded", async () => {
    const { paths, door } = await offered();
    const { github, clock, units } = await running({
      paths,
      door,
      published: [],
      on: { installFiles: [UNIT] },
    });
    github.publish(NEWER, SHA, { [UNIT]: "another unit\n" });

    await passes(clock, TEN_MINUTES);

    expect(shown(door)).toEqual([
      [`${OFFER} Superseded by ${NEWER}.`],
      [`<@${DANIEL}> ${needsInstall(NEWER)}`],
    ]);
    expect(units.started).toEqual([]);
  });

  it.each([
    ["begun", {}, "Updating to v0.3.0…"],
    ["held itself", { [UNIT]: "a third unit\n" }, `<@${DANIEL}> ${needsInstall(NEWER)}`],
  ])("is closed as superseded by a newer release that is %s", async (_, files, last) => {
    const { door, clock, github, paths } = await holding();
    github.publish(NEWER, MOVED, files);

    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)[0]).toEqual([`${HELD_CARD} Superseded by ${NEWER}.`]);
    expect(shown(door).slice(1).flat()).toEqual(last.startsWith("<@") ? [last] : []);
    expect(existsSync(join(paths.state, "update.json"))).toBe(!last.startsWith("<@"));
  });

  it("is told of once when its update had failed untouched", async () => {
    const { door, clock, github, paths, units, bumbo } = await updating({
      on: { installFiles: [UNIT] },
    });
    fails(paths, units, { db: "untouched", stop: null });
    github.publish(TAG, MOVED, { [UNIT]: "another unit\n" });

    await passes(clock, 3 * HALF_AN_HOUR);

    expect(shown(door)).toEqual([[`<@${DANIEL}> ${HELD_CARD}`]]);
    expect(units.started).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home).releases).toMatchObject([
      { tag: FROM },
      { tag: TAG, commit_sha: MOVED, state: "held", tries: 1 },
    ]);
  });

  it("is neither begun nor told of while GitHub does not say which files it has", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { door, clock, github, units } = await running({ on: { installFiles: [UNIT] } });
    github.answer(500, "contents");

    await passes(clock, TEN_MINUTES);

    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^Could not check for a release: /));
    expect(shown(door)).toEqual([]);

    github.answer(500, "nothing any more");
    await passes(clock, HALF_AN_HOUR);
    await settled();

    expect(shown(door)).toEqual([]);
    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
  });
});

describe("a release that nothing holds any more", () => {
  /** A Bumbo that held `TAG` for a fault of its host, which `mend` ends. */
  async function mended() {
    let fault: string | undefined = FAULT;
    const all = await running({ on: { fault: () => fault } });
    await passes(all.clock, TEN_MINUTES);
    const mend = () => {
      fault = undefined;
    };
    const spoil = () => {
      fault = FAULT;
    };
    return { ...all, mend, spoil };
  }

  it("is begun by the second check in a row that finds so, and its card follows", async () => {
    const { door, clock, units, paths, mend, spoil } = await mended();

    mend();
    await passes(clock, HALF_AN_HOUR);
    spoil();
    await passes(clock, HALF_AN_HOUR);
    mend();
    await passes(clock, HALF_AN_HOUR);
    await settled();

    expect(units.started).toEqual([]);
    expect(shown(door)).toEqual([[`<@${DANIEL}> ${WAITS}`]]);

    await passes(clock, HALF_AN_HOUR);
    await settled();

    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
    expect(shown(door)).toEqual([[UPDATING]]);

    succeeds(paths, units);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED]]);
  });

  it("is not begun by the first such check after a restart", async () => {
    const { clock, units, paths, door, mend, bumbo } = await mended();
    mend();
    await passes(clock, HALF_AN_HOUR);
    await bumbo.close();

    const again = await running({ paths, door, units });
    await passes(again.clock, TEN_MINUTES);
    await settled();

    expect(units.started).toEqual([]);

    await passes(again.clock, HALF_AN_HOUR);
    await settled();

    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
  });
});

describe("the cards of the releases that are behind", () => {
  /** A host with an open card of `TAG`, which an older Bumbo offered, and of `NEWER`, which is held. */
  async function behind() {
    const { paths, door } = await offered();
    const { bumbo } = await running({ paths, door, published: [] });
    const ref = await door.post("needsYou", { text: needsInstall(NEWER) });
    await bumbo.close();
    plant(paths, { tag: NEWER, state: "held", card: { kind: "needs-install", ref } });
    return { paths, door };
  }

  const CLOSED = [[`${OFFER} Superseded by ${NEWER}.`], [`Updated to ${NEWER}.`]];
  const brief = (door: FakeDoor) => texts(door.posts("brief")).at(-1);

  it("close by the start of the release that the install put in", async () => {
    const { paths, door } = await behind();
    const before = await running({ paths, door, published: [] });
    expect(brief(door)).toContain("**Needs you**: 2 cards");
    await before.bumbo.close();
    runs(paths, NEWER);

    const { bumbo, units, clock } = await running({ paths, door });
    await settled();

    expect(shown(door)).toEqual(CLOSED);
    expect(brief(door)).not.toContain("Needs you");

    await passes(clock, TEN_MINUTES);
    await bumbo.close();

    expect(shown(door)).toEqual(CLOSED);
    expect(units.started).toEqual([]);
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "offered" }, { tag: FROM }, { tag: NEWER, state: "checked" }],
      cards: [
        { kind: "update", state: "void" },
        { kind: "needs-install", state: "answered" },
      ],
    });
  });

  it("stay as they are by a start in step 4 of an update, whose end closes them", async () => {
    const { paths, door } = await behind();
    // Begun at a terminal, which closes no card.
    updateIs(paths, { tag: NEWER, step: "4" });
    runs(paths, NEWER);
    const before = shown(door);

    const { units, clock } = await running({ paths, door });
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual(before);

    ends(paths, units, { state: "checked", step: "4" });
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual(CLOSED);
    expect(brief(door)).not.toContain("Needs you");
  });

  it("stay as they are when the update goes back from the newer release", async () => {
    const { paths, door } = await behind();
    updateIs(paths, { tag: NEWER, step: "4" });
    const { units, clock } = await running({ paths, door });

    fails(paths, units, { stop: "failed", db: "restored" });
    await passes(clock, MINUTE);

    expect(shown(door)[0]).toEqual([OFFER, "Update", "Not now"]);
  });
});

describe("an update that stands still", () => {
  const stood = (tag = TAG) =>
    `<@${DANIEL}> The update to ${tag} has stood at step 2 for an hour. Running ${FROM}. In a terminal, run bumbo doctor, and then bumbo update ${tag}, which follows it to its end.`;

  /** A Bumbo that found the update it follows at step 2 as it started. */
  async function standing(given: Given = {}) {
    const paths = given.paths ?? host();
    if (!given.paths) updateIs(paths, { step: "2" });
    return running({ published: [], ...given, paths });
  }

  it("for sixty minutes is told of once, also after a restart", async () => {
    const { door, clock, paths, units, bumbo } = await standing();

    await passes(clock, 59 * MINUTE);

    expect(shown(door)).toEqual([]);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[stood()]]);

    await passes(clock, 90 * MINUTE);
    await bumbo.close();
    const again = await standing({ paths, door, units });
    await passes(again.clock, 90 * MINUTE);

    expect(shown(door)).toEqual([[stood()]]);
  });

  it("is told of an hour after its last change, and again for another update", async () => {
    const { door, clock, paths } = await standing();
    const update = readUpdate(paths.state) as Update;
    await passes(clock, 40 * MINUTE);
    updateIs(paths, { ...update, at: "2026-03-02T08:40:00.000Z" });

    await passes(clock, 60 * MINUTE);

    expect(shown(door)).toEqual([]);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[stood()]]);

    updateIs(paths, { step: "2" });
    await passes(clock, 61 * MINUTE);

    expect(shown(door)).toEqual([[stood()], [stood()]]);
  });

  it("in quiet hours is told of when they end, and only if it stands still then", async () => {
    const stands = await standing({ time: LATE });
    const ended = await standing({ time: LATE });
    await passes(stands.clock, 90 * MINUTE);
    await passes(ended.clock, 90 * MINUTE);
    const update = readUpdate(ended.paths.state) as Update;
    updateIs(ended.paths, { ...update, state: "checked" });

    // To past half past eight in the morning.
    await passes(stands.clock, 8 * 60 * MINUTE);
    await passes(ended.clock, 8 * 60 * MINUTE);

    expect(shown(stands.door)).toEqual([[stood()]]);
    expect(shown(ended.door)).toEqual([]);
  });

  it.each([true, false])(
    "has a sleep in between not counted, and the count goes on after it, with timers that count it: %s",
    async (timersCount) => {
      const { door, clock } = await standing();
      await passes(clock, 30 * MINUTE + MINUTE / 2);
      clock.sleep(90 * MINUTE, { timersCount });

      // The minute it slept in is not counted, however much of it the timer still waits.
      await passes(clock, 29 * MINUTE);

      expect(shown(door)).toEqual([]);

      await passes(clock, 2 * MINUTE);

      expect(shown(door)).toEqual([[stood()]]);
    },
  );
});

describe("a press on a host with a fault", () => {
  it.each([
    { press: TRY_AGAIN, label: "Try again", modelOnly: false },
    { press: INSTALL_ANYWAY, label: "Install anyway", modelOnly: true },
  ])("of $label begins nothing, says why and leaves the button", async (made) => {
    let fault: string | undefined;
    const { door, units, paths } = await failing(
      { on: { fault: () => fault } },
      { modelOnly: made.modelOnly },
    );
    const before = shown(door);
    expect(before).toEqual([[expect.stringContaining(FAILED), made.label]]);

    fault = `${FAULT}.`;
    const answer = await press(door, made.press);

    expect(said(answer)).toEqual(
      receipt(
        `An update cannot be made on this host: ${FAULT}. Run the install again, then press once more.`,
      ),
    );
    expect(units.started).toHaveLength(1);
    expect(readUpdate(paths.state)).toMatchObject({ state: "failed" });
    expect(shown(door)).toEqual(before);

    fault = undefined;
    await press(door, made.press);
    await settled();

    expect(units.started).toHaveLength(2);
  });
});

describe("a fault of the host", () => {
  it("holds a release, whose card gives the fault's words", async () => {
    const { door, clock, units } = await running({ on: { fault: () => `${FAULT}.` } });

    await passes(clock, TEN_MINUTES + HALF_AN_HOUR);

    expect(shown(door)).toEqual([[`<@${DANIEL}> ${WAITS}`]]);
    expect(units.started).toEqual([]);
  });

  it("is said once after each start, with no release published too", async () => {
    const on = { fault: () => FAULT };
    const { door, clock, paths, bumbo } = await running({ published: [], on });

    expect(told(door, FAULT_LINE)).toBe(0);

    await passes(clock, TEN_MINUTES);

    expect(told(door, FAULT_LINE)).toBe(1);

    await passes(clock, 2 * HALF_AN_HOUR);

    expect(told(door, FAULT_LINE)).toBe(1);

    await bumbo.close();
    const again = await running({ paths, door, published: [], on });
    await passes(again.clock, TEN_MINUTES);

    expect(told(door, FAULT_LINE)).toBe(2);
    expect(shown(door)).toEqual([]);
  });

  it("is said by the first check that no running update ends", async () => {
    const paths = host();
    updateIs(paths);
    const on = { fault: () => FAULT };
    const { door, clock, units } = await running({ paths, published: [], on });
    await passes(clock, TEN_MINUTES);

    expect(told(door, FAULT_LINE)).toBe(0);

    fails(paths, units);
    await passes(clock, HALF_AN_HOUR);

    expect(told(door, FAULT_LINE)).toBe(1);
  });
});

describe("a card that is superseded", () => {
  it("keeps the words it had, whatever release runs by then", async () => {
    const { door, paths, clock, github } = await failing();
    // Since the card said "Still on v0.1.0.", another release was installed at a terminal.
    runs(paths, "v0.1.5");

    github.publish(NEWER, SHA);
    await passes(clock, HALF_AN_HOUR);

    expect(await begun(paths)).toMatchObject({ tag: NEWER, from: "v0.1.5" });
    expect(shown(door)).toEqual([[`${FAILED} Superseded by ${NEWER}.`]]);
  });

  it("loses the mention of whoever the settings named when it was pinged", async () => {
    const first = await failing();
    expect(shown(first.door)).toEqual([[PINGED, "Try again"]]);
    await first.bumbo.close();
    const settings = join(first.paths.home, "settings/bumbo.json");
    writeFileSync(settings, readFileSync(settings, "utf8").replace(DANIEL, "200000000000000002"));

    const { door, clock } = await running({
      paths: first.paths,
      door: first.door,
      published: [TAG, NEWER],
    });
    await passes(clock, TEN_MINUTES);

    expect(shown(door)).toEqual([[`${FAILED} Superseded by ${NEWER}.`]]);
  });
});

describe("a press of Update or Not now, on a card of an older Bumbo", () => {
  it.each([UPDATE, NOT_NOW])(
    "%s is out of date and takes the buttons off, and the next check begins the release",
    async (pressed) => {
      const { paths, door } = await offered();
      const { units, clock, bumbo } = await running({ paths, door });

      expect(said(await press(door, pressed))).toEqual(receipt("This card is out of date."));

      expect(shown(door)).toEqual([[OFFER]]);
      expect(readUpdate(paths.state)).toBeUndefined();

      await passes(clock, TEN_MINUTES);

      expect(await begun(paths)).toMatchObject({ tag: TAG, commit: SHA });
      expect(units.started).toHaveLength(1);
      await bumbo.close();
      expect(recorded(paths.home).cards).toMatchObject([{ id: 1, state: "void" }]);
    },
  );

  it("is answered in words when update.json cannot be read, and begins nothing", async () => {
    const { paths, door } = await offered();
    const { units } = await running({ paths, door });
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

  it("changes nothing during an update, and its card says so once that is in", async () => {
    const { paths, door } = await offered();
    const { units, clock, bumbo } = await running({ paths, door });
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
    expect(told(door, CHECKED)).toBe(1);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, state: "checked", card_id: 1 }],
      cards: [{ id: 1, state: "answered" }],
    });
  });

  it("has an update that failed at a terminal reported first, and begins nothing over it", async () => {
    const { paths, door } = await offered();
    const { units } = await running({ paths, door });
    // `bumbo update v0.2.0` failed, less than a minute ago.
    const failed = updateIs(paths, { state: "failed", step: "2", reason: REASON });

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
    expect(readUpdate(paths.state)).toEqual(failed);
    expect(units.started).toEqual([]);
  });

  it("is told of the newer release that runs, and the card loses its buttons", async () => {
    const { paths, door } = await offered();
    const { bumbo } = await running({ paths, door });
    runs(paths, NEWER);

    expect(said(await press(door, UPDATE))).toEqual(NEWER_RUNS);

    expect(shown(door)).toEqual([[OFFER]]);
    expect(readUpdate(paths.state)).toBeUndefined();
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: TAG, state: "offered" }, { tag: FROM }],
      cards: [{ id: 1, state: "void" }],
    });
  });

  it("takes the buttons off a card that the database has no row of", async () => {
    const { paths, door } = await offered();
    // As a restore leaves it: the copy was made before the release was offered.
    const db = new DatabaseSync(join(paths.home, "store", "bumbo.db"));
    db.exec("DELETE FROM cards; DELETE FROM releases;");
    db.close();
    await running({ paths, door, published: [] });

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[OFFER]]);
    expect(readUpdate(paths.state)).toBeUndefined();
  });
});

describe("an update that ended", () => {
  it("checked has one line in #activity, with both versions and the link, and nothing in #needs-you", async () => {
    const { door, paths, units, clock, bumbo } = await updating();
    succeeds(paths, units);

    await passes(clock, MINUTE);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([]);
    expect(told(door, CHECKED)).toBe(1);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, state: "checked", card_id: null }],
      cards: [],
    });
    expect(activity(paths.home).map(({ kind }) => kind)).toContain("updated");
  });

  it("checked is told the same way when it was begun at a terminal", async () => {
    const { door, paths, units, clock } = await running({ published: [] });
    // `bumbo update v0.2.0`.
    updateIs(paths);
    units.loaded.add(TAG);
    await passes(clock, MINUTE);
    succeeds(paths, units);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([]);
    expect(told(door, CHECKED)).toBe(1);
  });

  it("checked is said on the card that the release has", async () => {
    const { paths, door } = await offered();
    const { units, clock, bumbo } = await updating({ paths, door });
    expect(shown(door)).toEqual([[UPDATING]]);
    succeeds(paths, units);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED]]);
    expect(told(door, CHECKED)).toBe(1);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, state: "checked", card_id: 1 }],
      cards: [{ id: 1, kind: "update", state: "answered" }],
    });
  });

  it("is not written into its row again once it was reported", async () => {
    const first = await failing();
    await first.bumbo.close();
    // Put in by hand since, with update.json as the failure left it.
    runs(first.paths, TAG);

    const { clock, bumbo } = await running({ paths: first.paths, door: first.door });
    await passes(clock, MINUTE);
    await bumbo.close();

    expect(readUpdate(first.paths.state)).toMatchObject({ tag: TAG, state: "failed" });
    expect(recorded(first.paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "checked" }),
    );
  });

  it("failed is reported within a minute with a ping and Try again, while the sweep still waits for the clock", async () => {
    let synchronized = false;
    const { door, paths, units, clock } = await running({ synchronized: async () => synchronized });
    // `bumbo update v0.2.0`.
    const first = updateIs(paths, { state: "failed", step: "2", reason: REASON });

    await passes(clock, MINUTE);

    expect(door.posts("needsYou")[0]).toMatchObject({ allowedMentions: { users: [DANIEL] } });
    expect(shown(door)).toEqual([[PINGED, "Try again"]]);
    expect(door.posts("brief")).toEqual([]);

    expect(said(await press(door, TRY_AGAIN))).toEqual(receipt(UPDATING));

    const second = await begun(paths);
    expect(second).toMatchObject({ state: "running", step: "1", attempts: 0, runs: 0 });
    expect(second.skipModelCheck).toBe(false);
    expect(second.updateId).not.toBe(first.updateId);
    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
    // The failure's message is the release's card now.
    expect(shown(door)).toEqual([[UPDATING]]);

    // The brief was held all along, and by nothing but the clock.
    synchronized = true;
    await passes(clock, MINUTE);
    expect(door.posts("brief")).toHaveLength(1);
  });

  it("failed a second time rewrites the card Try again was pressed on, and so does its success", async () => {
    const { door, paths, units, clock, bumbo } = await failing();
    await press(door, TRY_AGAIN);
    await begun(paths);
    fails(paths, units);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);

    await press(door, TRY_AGAIN);
    await begun(paths);
    succeeds(paths, units);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED], [UPDATED]]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, state: "checked", card_id: 2 }],
      cards: [
        { id: 1, kind: "update-failed", state: "answered" },
        { id: 2, kind: "update-failed", state: "answered" },
      ],
    });
  });

  it("failed with only the model check against it offers Install anyway, which skips that check", async () => {
    const { door, paths, units, bumbo } = await failing({}, { modelOnly: true });

    expect(shown(door)).toEqual([[PINGED, "Install anyway"]]);

    expect(said(await press(door, INSTALL_ANYWAY))).toEqual(receipt(UPDATING));

    expect(await begun(paths)).toMatchObject({ state: "running", step: "1", skipModelCheck: true });
    expect(units.started).toHaveLength(2);
    expect(shown(door)).toEqual([[UPDATING]]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, state: "approved", card_id: 1 }],
      cards: [{ id: 1, kind: "update-failed", state: "answered" }],
    });
  });

  it("failed with the new release still the current one says to run bumbo doctor, with no buttons", async () => {
    const { door, paths, units, clock, bumbo } = await updating();
    runs(paths, TAG);
    // Its reason speaks of a rollback that did not happen: the link is what the card goes by.
    const reason = `the self-check failed; rolled back to ${FROM}`;
    fails(paths, units, { step: "5-end", reason });

    await passes(clock, MINUTE);

    const words = `Update to ${TAG} failed: ${reason}. Running ${TAG}, whose update failed; run bumbo doctor.`;
    expect(shown(door)).toEqual([[`<@${DANIEL}> ${words}`]]);
    await bumbo.close();
    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, state: "failed", reason, card_id: 1 }],
      cards: [{ id: 1, kind: "update-failed", state: "answered" }],
    });
  });

  it("failed leaves a card with Try again open", async () => {
    const { paths, bumbo } = await failing();

    await bumbo.close();

    expect(recorded(paths.home)).toMatchObject({
      releases: [{ tag: FROM }, { tag: TAG, state: "failed", reason: REASON, card_id: 1 }],
      cards: [{ id: 1, kind: "update-failed", subject: TAG, state: "open" }],
    });
  });

  it("failed keeps Try again when a press arrives from the buttons an older Bumbo's card had", async () => {
    const { door, paths } = await failing();
    const failed = readUpdate(paths.state);

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));
    expect(said(await press(door, NOT_NOW))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[PINGED, "Try again"]]);
    expect(readUpdate(paths.state)).toEqual(failed);
  });

  it("failed for more than the model check refuses an Install anyway an earlier card left", async () => {
    const { door, paths, units } = await failing();
    const failed = readUpdate(paths.state);

    expect(said(await press(door, INSTALL_ANYWAY))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[PINGED, "Try again"]]);
    expect(readUpdate(paths.state)).toEqual(failed);
    expect(units.started).toHaveLength(1);
  });

  it("failed is found by a start, which offers Install anyway only for a model check", async () => {
    const reports = [];
    for (const modelOnly of [false, true]) {
      const first = await updating();
      await first.bumbo.close();
      fails(first.paths, first.units, { modelOnly });

      const { door } = await running({ paths: first.paths, door: first.door });

      reports.push(shown(door));
    }

    expect(reports).toEqual([[[PINGED, "Try again"]], [[PINGED, "Install anyway"]]]);
  });

  it("failed again is reported again when the database was restored to a copy from before Try again", async () => {
    const first = await failing();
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

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
  });

  it("failed after its tag moved has Try again ask for the commit that failed", async () => {
    const { door, paths, units, clock } = await running();
    // `bumbo update v0.2.0`, after the tag moved.
    updateIs(paths, { commit: MOVED, state: "failed", step: "1", reason: REASON });
    await passes(clock, MINUTE);

    await press(door, TRY_AGAIN);

    expect(await begun(paths)).toMatchObject({ state: "running", commit: MOVED });
    expect(units.started).toEqual([{ tag: TAG, from: FROM }]);
  });

  it("failed at a terminal is reported in the same card", async () => {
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
      releases: [{ tag: FROM }, { tag: TAG, state: "failed", card_id: 1 }],
      cards: [{ id: 1, kind: "update-failed", message_id: message, state: "open" }],
    });
  });

  it("failed has Try again refused once a newer release runs, or was begun", async () => {
    const ran = await failing();
    const before = readUpdate(ran.paths.state);
    runs(ran.paths, NEWER);

    expect(said(await press(ran.door, TRY_AGAIN))).toEqual(NEWER_RUNS);

    // The refusal takes the buttons and leaves the card its words.
    expect(shown(ran.door)).toEqual([[FAILED]]);
    expect(readUpdate(ran.paths.state)).toEqual(before);

    const { door, paths, units, github, clock } = await failing();
    github.publish(NEWER, SHA);
    await passes(clock, HALF_AN_HOUR);
    const failed = fails(paths, units);
    await passes(clock, MINUTE);
    const cards = [
      [`${FAILED} Superseded by ${NEWER}.`],
      [`<@${DANIEL}> Update to ${NEWER} failed: ${REASON}. Still on ${FROM}.`, "Try again"],
    ];
    expect(shown(door)).toEqual(cards);

    expect(said(await press(door, TRY_AGAIN))).toEqual(NEWER_RUNS);

    expect(shown(door)).toEqual(cards);
    expect(readUpdate(paths.state)).toEqual(failed);
  });

  it("failed has Try again answered at once while a second process holds the update lock, and after it began its own update", async () => {
    const { door, paths, units } = await failing();
    const failed = readUpdate(paths.state);
    const theirs = theirUpdate();
    // It holds the lock for as long as this test lets it: a press that waited would never end.
    const holder = await lockHolder(paths, { thenWrites: theirs });

    expect(said(await press(door, TRY_AGAIN))).toEqual(ALREADY);

    expect(readUpdate(paths.state)).toEqual(failed);
    expect(shown(door)).toEqual([[PINGED, "Try again"]]);

    await holder.letGoAfter(0);
    await holder.ended;

    expect(said(await press(door, TRY_AGAIN))).toEqual(ALREADY);

    expect(readUpdate(paths.state)).toEqual(theirs);
    expect(shown(door)).toEqual([[PINGED, "Try again"]]);
    expect(units.started).toHaveLength(1);
  });

  it("failed is pinged with the door's own mention, which the card's last words are without", async () => {
    const door = fakeDoor({
      mention: (userId) => `@[${userId}]`,
      unmentioned: (text) => text.replace(/^@\[\d+\] /, ""),
    });
    const { paths } = await failing({ door });
    expect(shown(door)).toEqual([[`@[${DANIEL}] ${FAILED}`, "Try again"]]);
    runs(paths, NEWER);

    await press(door, TRY_AGAIN);

    expect(shown(door)).toEqual([[FAILED]]);
  });
});

describe("an update that failed through no fault of its release's", () => {
  const untouched = { reason: REASON, db: "untouched" } as const;
  const slept = { step: "5-end", reason: SLEPT_REASON, db: "restored" } as const;

  it.each([
    ["never ran", [untouched, untouched, untouched]],
    ["was slept through", [slept, slept, slept]],
    ["did the one and then the other", [untouched, slept, untouched]],
  ])(
    "is begun again at the next check, and given up at the third, when it %s",
    async (_, failures) => {
      const { door, paths, units, github, clock, bumbo } = await updating();
      github.publish(TAG, MOVED);
      const [first, second, third] = failures;

      fails(paths, units, first);
      await passes(clock, MINUTE);

      expect(told(door, again(first.reason))).toBe(1);
      expect(units.started).toHaveLength(1);

      await passes(clock, HALF_AN_HOUR);

      // At the commit that GitHub gives now.
      expect(await begun(paths)).toMatchObject({ tag: TAG, commit: MOVED, state: "running" });
      expect(units.started).toHaveLength(2);

      fails(paths, units, second);
      await passes(clock, MINUTE);

      expect(shown(door)).toEqual([]);

      await passes(clock, HALF_AN_HOUR);

      expect(units.started).toHaveLength(3);
      const lines = texts(door.posts("activity")).length;

      fails(paths, units, third);
      await passes(clock, MINUTE);
      await passes(clock, 2 * HALF_AN_HOUR);

      const words = `Update to ${TAG} failed: ${third.reason}. Still on ${FROM}.`;
      expect(shown(door)).toEqual([[`<@${DANIEL}> ${words}`, "Try again"]]);
      expect(units.started).toHaveLength(3);
      expect(texts(door.posts("activity"))).toHaveLength(lines);
      await bumbo.close();
      expect(recorded(paths.home).releases).toMatchObject([
        { tag: FROM },
        { tag: TAG, state: "failed", tries: 3 },
      ]);
    },
  );

  it("is told on the card that the release has too, which the next try rewrites", async () => {
    const { paths, door } = await offered();
    const { units, clock, bumbo } = await updating({ paths, door });
    fails(paths, units, untouched);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[again(REASON)]]);
    expect(told(door, again(REASON))).toBe(1);

    await passes(clock, HALF_AN_HOUR);
    succeeds(paths, units);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATED]]);
    await bumbo.close();
    expect(recorded(paths.home).cards).toMatchObject([{ id: 1, state: "answered" }]);
  });

  it.each([
    ["put in", { state: "checked", step: "4" }],
    ["tried", { state: "failed", step: "2", reason: REASON }],
  ] as const)("is begun again also after another release was %s in between", async (_, outcome) => {
    const { paths, units, clock } = await updating();
    fails(paths, units, untouched);
    await passes(clock, MINUTE);

    // `bumbo update v0.1.5`.
    updateIs(paths, { tag: "v0.1.5", ...outcome });
    if (outcome.state === "checked") runs(paths, "v0.1.5");
    await passes(clock, HALF_AN_HOUR);

    const from = outcome.state === "checked" ? "v0.1.5" : FROM;
    expect(await begun(paths)).toMatchObject({ tag: TAG, state: "running", from });
    expect(units.started).toEqual([
      { tag: TAG, from: FROM },
      { tag: TAG, from },
    ]);
  });

  it("is not begun again when an older Bumbo counted no tries, also once Try again failed so", async () => {
    const { paths, door } = await stopped();
    const ref = await door.post("needsYou", { text: PINGED, components: [TRY_AGAIN_BUTTON] });
    const failed = updateIs(paths, { state: "failed", ...untouched });
    plant(paths, {
      state: "failed",
      updateId: failed.updateId,
      card: { kind: "update-failed", ref },
    });
    const { units, clock, github } = await running({ paths, door });

    await passes(clock, TEN_MINUTES);

    expect(github.asked).toHaveLength(1);
    expect(units.started).toEqual([]);

    await press(door, TRY_AGAIN);
    await begun(paths);
    fails(paths, units, untouched);
    await passes(clock, MINUTE);
    await passes(clock, 2 * HALF_AN_HOUR);

    expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
    expect(told(door, again(REASON))).toBe(0);
    expect(units.started).toHaveLength(1);
  });

  it("is told at the next look and begun again when the door refused its line at the start", async () => {
    const first = await updating();
    await first.bumbo.close();
    fails(first.paths, first.units, slept);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const takes = refuses(first.door, "did not go through");

    // The start after the rollback, with no network yet.
    const { door, paths, units, clock, bumbo } = await running({
      paths: first.paths,
      door: first.door,
    });

    expect(logged).toHaveBeenCalledWith("Could not follow update.json: No route to host");
    expect(told(door, again(SLEPT_REASON))).toBe(0);

    takes();
    await passes(clock, MINUTE);

    expect(told(door, again(SLEPT_REASON))).toBe(1);

    await passes(clock, TEN_MINUTES);

    expect(await begun(paths)).toMatchObject({ tag: TAG, state: "running" });
    expect(units.started).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home).releases).toMatchObject([
      { tag: FROM },
      { tag: TAG, state: "installing", tries: 1 },
    ]);
  });

  it("is counted and begun again though it was never told and an update to another release replaced it", async () => {
    const { door, paths, units, clock, bumbo } = await updating();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    refuses(door, "did not go through");
    fails(paths, units, untouched);
    await passes(clock, MINUTE);
    expect(logged).toHaveBeenCalledWith("Could not follow update.json: No route to host");

    // `bumbo update v0.1.5`.
    updateIs(paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(paths, "v0.1.5");
    await passes(clock, HALF_AN_HOUR);

    expect(await begun(paths)).toMatchObject({ tag: TAG, state: "running" });
    expect(units.started).toHaveLength(2);
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "installing", tries: 1 }),
    );
  });

  it("is counted and begun again though it was never read and an update to another release replaced it", async () => {
    const { paths, units, clock, bumbo } = await updating();
    fails(paths, units, untouched);

    // `bumbo update v0.1.5`, before Bumbo has looked at the update file again.
    updateIs(paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(paths, "v0.1.5");
    await passes(clock, HALF_AN_HOUR);

    expect(units.started).toHaveLength(2);
    expect(await begun(paths)).toMatchObject({ tag: TAG, state: "running" });
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "installing", tries: 1 }),
    );
  });

  it("is given up when the third that failed so was never read and another update replaced it", async () => {
    const { paths, door } = await stopped();
    plant(paths, { state: "installing", tries: 2, updateId: "the-third" });
    updateIs(paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(paths, "v0.1.5");
    const { units, clock, github, bumbo } = await running({ paths, door });

    await passes(clock, TEN_MINUTES);

    expect(github.asked).toHaveLength(1);
    expect(units.started).toEqual([]);
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "failed", tries: 3 }),
    );
  });

  it("is counted and begun again when only an earlier try of it left a self-check file", async () => {
    const { paths, units, clock, bumbo } = await updating();
    // The first try got as far as its self-check, and the Mac slept through it.
    writeSelfCheck(paths);
    fails(paths, units, slept);
    await passes(clock, MINUTE);
    await passes(clock, HALF_AN_HOUR);
    expect(units.started).toHaveLength(2);
    // The second ended before the release was started, and `bumbo update v0.1.5` came before Bumbo
    // looked again.
    fails(paths, units, untouched);
    updateIs(paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(paths, "v0.1.5");

    await passes(clock, HALF_AN_HOUR);

    expect(units.started).toHaveLength(3);
    expect(await begun(paths)).toMatchObject({ tag: TAG, state: "running" });
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "installing", tries: 2 }),
    );
  });

  it("is given up when a later try of it that was never read wrote its self-check file", async () => {
    const { paths, units, clock, bumbo } = await updating();
    fails(paths, units, untouched);
    // `bumbo update v0.2.0`, before Bumbo looked: the release failed its self-check, and the
    // database was put back to a copy that has its row for the first try.
    updateIs(paths);
    writeSelfCheck(paths, { probe: "fail" });
    fails(paths, units, { step: "5-end", db: "restored" });
    updateIs(paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(paths, "v0.1.5");

    await passes(clock, HALF_AN_HOUR);

    expect(units.started).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "failed", tries: 3 }),
    );
  });

  it.each([
    ["the update that left it", false, [{ tag: FROM, from: TAG }]],
    [
      "its self-check, after a second way back",
      true,
      [
        { tag: "v0.1.5", from: TAG },
        { tag: FROM, from: "v0.1.5" },
      ],
    ],
  ])(
    "is told from one that went in unread, and that Daniel then left by hand, by %s",
    async (_, checked, back) => {
      const { paths, units, clock, bumbo } = await updating();
      if (checked) writeSelfCheck(paths);
      succeeds(paths, units);

      for (const { tag, from } of back) {
        updateIs(paths, { tag, from, state: "checked", step: "4" });
        runs(paths, tag);
      }
      await passes(clock, HALF_AN_HOUR);

      expect(units.started).toHaveLength(1);
      await bumbo.close();
      expect(recorded(paths.home).releases).toContainEqual(
        expect.objectContaining({ tag: TAG, state: "failed", tries: 3 }),
      );
    },
  );

  it("is given up when the later update went from it, though its self-check file names no update", async () => {
    const { paths, units, clock, bumbo } = await updating();
    // The file is no sign here, so the `from` of the later update is the only one.
    writeSelfCheck(paths, { updateId: "" });
    succeeds(paths, units);
    updateIs(paths, { tag: FROM, from: TAG, state: "checked", step: "4" });
    runs(paths, FROM);

    await passes(clock, HALF_AN_HOUR);

    expect(units.started).toHaveLength(1);
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "failed", tries: 3 }),
    );
  });

  it.each([
    ["names no update", JSON.stringify({ tag: TAG })],
    ["names an empty one", JSON.stringify({ tag: TAG, updateId: "" })],
    ["is not JSON", "{"],
  ])("is counted and begun again when its self-check file %s", async (_, file) => {
    const { paths, units, clock, bumbo } = await updating();
    writeFileSync(join(paths.state, `selfcheck-${TAG}.json`), file);
    fails(paths, units, untouched);
    updateIs(paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(paths, "v0.1.5");

    await passes(clock, HALF_AN_HOUR);

    expect(units.started).toHaveLength(2);
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "installing", tries: 1 }),
    );
  });

  it("is counted as any failure when another update to it replaced it unread, though its file is there", async () => {
    const { paths, units, clock, bumbo } = await updating();
    // The first got as far as its self-check, and was slept through.
    writeSelfCheck(paths);
    fails(paths, units, slept);
    // `bumbo update v0.2.0`, which ended before the release was started, before Bumbo looked.
    updateIs(paths, { state: "failed", ...untouched });

    await passes(clock, HALF_AN_HOUR);

    expect(units.started).toHaveLength(2);
    await bumbo.close();
    expect(recorded(paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "installing", tries: 2 }),
    );
  });

  it("is not taken for the release that runs, nor for one whose update runs", async () => {
    const { paths, units, clock, bumbo } = await updating();
    // Went in unread, and is the current release while the next update runs.
    succeeds(paths, units);
    updateIs(paths, { tag: NEWER, from: TAG });

    await passes(clock, 2 * MINUTE);

    await bumbo.close();
    const { releases } = recorded(paths.home);
    for (const tag of [TAG, NEWER]) {
      expect(releases).toContainEqual(
        expect.objectContaining({ tag, state: "installing", tries: null }),
      );
    }
  });

  it("is counted once, also when the update that replaced it unread was reported before", async () => {
    const first = await updating();
    await first.bumbo.close();
    fails(first.paths, first.units, untouched);
    const { updateId } = updateIs(first.paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(first.paths, "v0.1.5");
    plant(first.paths, { tag: "v0.1.5", state: "checked", updateId });
    const again = { paths: first.paths, door: first.door };

    await (await running(again)).bumbo.close();
    await (await running(again)).bumbo.close();

    expect(recorded(first.paths.home).releases).toContainEqual(
      expect.objectContaining({ tag: TAG, state: "failed", tries: 1 }),
    );
  });

  it("is counted once, whenever the engine is started again", async () => {
    const first = await updating();
    await first.bumbo.close();
    fails(first.paths, first.units, untouched);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const takes = refuses(first.door, "did not go through");
    const again = { paths: first.paths, door: first.door };

    // Once before its report, once with it and once after it.
    await (await running(again)).bumbo.close();
    takes();
    await (await running(again)).bumbo.close();
    await (await running(again)).bumbo.close();

    expect(recorded(first.paths.home).releases).toMatchObject([
      { tag: FROM },
      { tag: TAG, state: "failed", tries: 1 },
    ]);
  });
});

describe("an update that is not tried again", () => {
  it.each([
    ["its database was kept", { db: "kept" }],
    ["it was rolled back with no sleep", { db: "restored", step: "5-end" }],
    ["the service did not stop", { db: "untouched", stop: "failed" }],
  ] as const)(
    "has its card at once, and none begins after a restart either, when %s",
    async (_, outcome) => {
      const first = await failing({}, outcome);

      expect(shown(first.door)).toEqual([[PINGED, "Try again"]]);

      await passes(first.clock, HALF_AN_HOUR);
      await first.bumbo.close();
      const { door, units, clock, github } = await running({
        paths: first.paths,
        door: first.door,
      });
      await passes(clock, 2 * HALF_AN_HOUR);

      expect(github.asked).not.toEqual([]);
      expect(first.units.started).toHaveLength(1);
      expect(units.started).toEqual([]);
      expect(shown(door)).toEqual([[PINGED, "Try again"]]);
    },
  );

  it("has its card at once when it left its release the current one, whatever its reason", async () => {
    const { door, paths, units, clock, bumbo } = await updating();
    runs(paths, TAG);
    fails(paths, units, { step: "5-end", db: "restored", reason: SLEPT_REASON });

    await passes(clock, 2 * HALF_AN_HOUR);

    const words = `Update to ${TAG} failed: ${SLEPT_REASON}. Running ${TAG}, whose update failed; run bumbo doctor.`;
    expect(shown(door)).toEqual([[`<@${DANIEL}> ${words}`]]);
    expect(told(door, again(SLEPT_REASON))).toBe(0);
    expect(units.started).toHaveLength(1);

    // Nor after a restart on the release that Daniel then goes back to by hand.
    await bumbo.close();
    runs(paths, FROM);
    const next = await running({ paths, door });
    await passes(next.clock, 2 * HALF_AN_HOUR);

    expect(next.github.asked).not.toEqual([]);
    expect(next.units.started).toEqual([]);
  });

  it.each([
    ["Try again", TRY_AGAIN, false],
    ["Install anyway", INSTALL_ANYWAY, true],
  ])(
    "has a card also when %s then failed before the release ran",
    async (_, pressed, modelOnly) => {
      const { door, paths, units, clock } = await failing(
        {},
        { step: "5-end", db: "restored", modelOnly },
      );
      await press(door, pressed);
      await begun(paths);
      fails(paths, units, { db: "untouched" });

      await passes(clock, MINUTE);
      await passes(clock, 2 * HALF_AN_HOUR);

      expect(shown(door)).toEqual([[FAILED], [PINGED, "Try again"]]);
      expect(told(door, again(REASON))).toBe(0);
      expect(units.started).toHaveLength(2);
    },
  );

  it("is not begun again while the door refuses its card, though an earlier failure would be", async () => {
    const { door, paths, units, clock } = await updating();
    fails(paths, units, { db: "untouched" });
    await passes(clock, MINUTE);
    await passes(clock, HALF_AN_HOUR);
    expect(units.started).toHaveLength(2);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const takes = refuses(door, `Update to ${TAG} failed`);
    fails(paths, units, { step: "5-end", db: "restored" });

    await passes(clock, HALF_AN_HOUR);

    expect(logged).toHaveBeenCalledWith("Could not check for a release: No route to host");
    expect(units.started).toHaveLength(2);

    takes();
    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([[PINGED, "Try again"]]);
    expect(units.started).toHaveLength(2);
  });

  it("is not begun again when its failure was never told and another update has replaced it", async () => {
    const { door, paths, units, clock } = await updating();
    fails(paths, units, { db: "untouched" });
    await passes(clock, MINUTE);
    await passes(clock, HALF_AN_HOUR);
    expect(units.started).toHaveLength(2);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const takes = refuses(door, `Update to ${TAG} failed`);
    fails(paths, units, { step: "5-end", db: "restored" });
    await passes(clock, HALF_AN_HOUR);

    // `bumbo update v0.1.5`.
    updateIs(paths, { tag: "v0.1.5", state: "checked", step: "4" });
    runs(paths, "v0.1.5");
    takes();
    await passes(clock, 2 * HALF_AN_HOUR);

    expect(units.started).toHaveLength(2);
  });

  it("is not begun again when its failure was never told and another update to it has replaced it", async () => {
    const { door, paths, units, clock } = await updating();
    fails(paths, units, { db: "untouched" });
    await passes(clock, MINUTE);
    await passes(clock, HALF_AN_HOUR);
    expect(units.started).toHaveLength(2);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const takes = refuses(door, `Update to ${TAG} failed`);
    fails(paths, units, { step: "5-end", db: "restored" });
    await passes(clock, HALF_AN_HOUR);

    // `bumbo update v0.2.0`.
    updateIs(paths, { state: "failed", db: "untouched", reason: REASON });
    takes();
    await passes(clock, 2 * HALF_AN_HOUR);

    expect(units.started).toHaveLength(2);
    expect(await only(door)).toBeDefined();
  });

  it("is not begun again when its failure was never read and another update to it has replaced it", async () => {
    const { door, paths, units, clock } = await updating();
    fails(paths, units, { db: "untouched" });
    await passes(clock, MINUTE);
    await passes(clock, HALF_AN_HOUR);
    expect(units.started).toHaveLength(2);
    fails(paths, units, { step: "5-end", db: "restored" });

    // `bumbo update v0.2.0`, before Bumbo has looked at the update file again.
    updateIs(paths, { state: "failed", db: "untouched", reason: REASON });
    await passes(clock, 2 * HALF_AN_HOUR);

    expect(units.started).toHaveLength(2);
    expect(await only(door)).toBeDefined();
  });

  it("has a card with no button, and no word of another try, when it was to an older release", async () => {
    const paths = host();
    runs(paths, NEWER);
    const { door, clock, units, bumbo } = await running({ paths });
    // `bumbo update v0.2.0`.
    updateIs(paths, { from: NEWER, state: "failed", db: "untouched", reason: REASON });

    await passes(clock, 2 * HALF_AN_HOUR);

    expect(shown(door)).toEqual([
      [`<@${DANIEL}> Update to ${TAG} failed: ${REASON}. Still on ${NEWER}.`],
    ]);
    expect(texts(door.posts("activity")).join("\n")).not.toContain("tried again");
    expect(units.started).toEqual([]);
    await bumbo.close();
    expect(recorded(paths.home).cards).toMatchObject([
      { kind: "update-failed", state: "answered" },
    ]);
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
    const { door, bumbo } = await failing({ harness });
    let take = () => {};
    vi.spyOn(door, "edit").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          take = resolve;
        }),
    );

    const pressed = press(door, TRY_AGAIN);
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
    const { paths, door } = await offered();
    const { units, clock, bumbo } = await running({ paths, door });
    const [post] = await door.recentOwnPosts("needsYou", 5);
    if (!post) throw new Error("No card was posted");
    const edits = vi.spyOn(door, "edit");
    door.remove(post.ref);

    await passes(clock, TEN_MINUTES);
    await begun(paths);
    succeeds(paths, units);
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([]);
    expect(told(door, CHECKED)).toBe(1);
    const gone = edits.mock.calls.filter(([ref]) => ref.messageId === post.ref.messageId);
    expect(gone).toHaveLength(1);
    expect(texts(door.posts("activity")).filter((line) => line.startsWith("Gave up"))).toEqual([
      `Gave up on the card about release ${TAG}: its message is gone.`,
    ]);
    await bumbo.close();
  });
});

describe("a card Discord would not rewrite", () => {
  /** Discord refuses every rewrite until `takes` is called, and Bumbo's log says so. */
  function refusesRewrites(door: FakeDoor) {
    const edit = vi.spyOn(door, "edit").mockRejectedValue(new Error("Unknown Message"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    return { logged, takes: () => edit.mockRestore() };
  }

  it("loses its buttons at the next press", async () => {
    const { paths, door } = await offered();
    const { bumbo } = await running({ paths, door });
    const { logged, takes } = refusesRewrites(door);

    expect(said(await press(door, NOT_NOW))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[OFFER, "Update", "Not now"]]);
    expect(logged).toHaveBeenCalledWith("Could not rewrite a release's card: Unknown Message");

    takes();

    expect(said(await press(door, UPDATE))).toEqual(receipt("This card is out of date."));

    expect(shown(door)).toEqual([[OFFER]]);
    expect(readUpdate(paths.state)).toBeUndefined();
    await bumbo.close();
    expect(recorded(paths.home).cards).toMatchObject([{ id: 1, state: "void" }]);
  });

  it("has its update's end on itself at a later try, and in no new message", async () => {
    const { paths, door } = await offered();
    const { units, clock } = await updating({ paths, door });
    succeeds(paths, units);
    const { takes } = refusesRewrites(door);

    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[UPDATING]]);
    expect(told(door, CHECKED)).toBe(1);

    takes();
    await passes(clock, HALF_AN_HOUR);

    expect(shown(door)).toEqual([[UPDATED]]);
    expect(told(door, CHECKED)).toBe(1);
  });
});

describe("an update that failed in quiet hours", () => {
  const HELD = `<@${DANIEL}> Update to ${TAG} failed.`;

  it("has its card at once with its button and no mention, and its ping when they end", async () => {
    const { door, clock } = await failing({ time: LATE });

    expect(shown(door)).toEqual([[FAILED, "Try again"]]);

    // To half past eight in the morning.
    await passes(clock, 9 * 60 * MINUTE);

    expect(shown(door)).toEqual([[FAILED, "Try again"], [HELD]]);
  });

  it("is pinged once they end by the Bumbo a restart leaves, which does not report it again", async () => {
    const first = await failing({ time: LATE });
    await first.bumbo.close();

    const { door, clock } = await running({ paths: first.paths, door: first.door });
    await passes(clock, MINUTE);

    expect(shown(door)).toEqual([[FAILED, "Try again"], [HELD]]);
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
      releases: [{ tag: FROM }, { tag: TAG, commit_sha: SHA, state: "installing", card_id: null }],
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
