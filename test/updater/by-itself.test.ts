// An update that nobody asks for, driven from the publishing of its release to its last message: a
// real engine and a real supervisor on one made-up host and one fake clock, against the stand-ins
// for GitHub and for Discord on this machine. Nothing here presses a button.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Paths } from "../../src/cli/paths.ts";
import { discordDoor } from "../../src/door/discord/discord.ts";
import { DISCORD } from "../../src/door/discord/kind.ts";
import { type Bumbo, startBumbo } from "../../src/engine/bumbo.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { HarnessError, type HarnessFactory } from "../../src/harness/port.ts";
import type { ServiceController } from "../../src/host/port.ts";
import { gitHubApi } from "../../src/updater/github.ts";
import { supervise } from "../../src/updater/supervisor.ts";
import { type FakeDiscord, type FakeServer, fakeDiscord } from "../discord/fake-discord.ts";
import { activity, addAt, answeringChecks } from "../support/bumbo.ts";
import { type FakeGitHub, fakeGitHub, REPO } from "../support/github.ts";
import {
  type FakeHost,
  fakeHost,
  links,
  type ReleaseRepo,
  releaseRepo,
  settled,
  updateFile,
  updateOf,
} from "../support/updater.ts";
import { FROM, host, recorded, runs } from "../support/updates.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

let repo: ReleaseRepo;
let github: FakeGitHub;
let discord: FakeDiscord;
let server: FakeServer;
let paths: Paths;
let fake: FakeHost;
let bumbo: Bumbo | undefined;
/** The release that the engine is, or was last. */
let running: string;
/** The start of the engine that was made last, up to the end of its self-check. */
let starting: Promise<void>;
/** What was in the activity log when an engine last stopped, by the release that engine was. */
let logOf: Record<string, ReturnType<typeof activity>>;
/** The files the install writes, of a release. */
let installFiles: string[];
/** The harness of the release the engine is. */
let harnessOf: (tag: string) => HarnessFactory;
/** What went wrong beside a case's own steps: in an engine's start or in a supervisor. */
let broken: unknown[];
/** The errors that were logged, and those that the case has the engine log. */
let logged: string[];
let toBeLogged: string[];

/** The fake clock stands still until `work` is over. */
async function counted<T>(work: () => T | Promise<T>): Promise<T> {
  fake.working++;
  try {
    return await work();
  } finally {
    fake.working--;
  }
}

/** `port`, whose calls keep the fake clock still while they are at work. */
function countedPort<P extends object>(port: P): P {
  return new Proxy(port, {
    get(target, name) {
      const member = Reflect.get(target, name, target);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        const made = Reflect.apply(member, target, args);
        return made instanceof Promise ? counted(() => made) : made;
      };
    },
  });
}

const answering = answeringChecks(() => fakeHarness());

/** Starts the engine of the release that `current` names, as the service manager runs it. */
function startEngine(): void {
  const tag = String(links(paths).current);
  running = tag;
  starting = counted(async () => {
    bumbo = await startBumbo({
      homeDir: paths.home,
      checkIds: DISCORD.checkIds,
      door: () =>
        countedPort(
          discordDoor({
            token: discord.token,
            rest: discord.api,
            settings: { channels: {} },
            save() {},
          }),
        ),
      harnessFactory: harnessOf(tag),
      clock: fake.clock,
      sessions: {
        claudeCode: join(paths.home, "sessions", "claude-code"),
        opencode: join(paths.home, "sessions", "opencode"),
      },
      state: paths.state,
      release: { tag, commit: "0000000" },
      current: paths.current,
      service,
      github: (name) => countedPort(gitHubApi(name, { api: github.url })),
      host: { installFiles, fault: () => undefined },
    });
    await bumbo.checked;
  }).catch((error: unknown) => {
    broken.push(error);
  });
}

/** Stops the engine, once it has started, and keeps what it logged. */
async function stopEngine(): Promise<void> {
  await starting;
  const stopping = bumbo;
  bumbo = undefined;
  if (!stopping) return;
  await stopping.close();
  logOf[running] = activity(paths.home);
}

/** The made-up host's service manager, whose service is the engine and whose units supervise. */
const service: ServiceController = {
  active: (signal) => fake.host.service.active(signal),
  start: async (signal) => {
    await fake.host.service.start(signal);
    if (!bumbo) startEngine();
  },
  stop: async (signal) => {
    await fake.host.service.stop(signal);
    await counted(stopEngine);
  },
  kill: async (signal) => {
    await fake.host.service.kill(signal);
    await counted(stopEngine);
  },
  restart: async (signal) => {
    await fake.host.service.restart(signal);
    await counted(stopEngine);
    startEngine();
  },
  unitLoaded: (tag, signal) => fake.host.service.unitLoaded(tag, signal),
  startUnit: async (tag, from, signal) => {
    await fake.host.service.startUnit(tag, from, signal);
    supervise(tag, paths, { ...fake.host, service })
      .then((code) => {
        if (code !== 0) broken.push(new Error(`the supervisor to ${tag} ended with ${code}`));
      })
      .catch((error: unknown) => broken.push(error))
      .finally(() => fake.unitsLoaded.delete(tag));
  },
  ended: (signal) => fake.host.service.ended(signal),
};

/** Lets time pass, a second at a time and only while nothing is at work, until `done` or `ms` on. */
async function pass(ms: number, done = () => false): Promise<void> {
  const end = fake.clock.monotonic() + ms;
  for (;;) {
    await settled();
    if (broken.length > 0) throw broken[0];
    if (fake.working > 0) continue;
    if (done() || fake.clock.monotonic() >= end) return;
    await fake.clock.advance(SECOND);
  }
}

/** Lets time pass until the update to `tag` has ended and is told of, for an hour at most. */
async function ended(tag: string, state: "checked" | "failed"): Promise<void> {
  const over = () => {
    if (!existsSync(updateFile(paths))) return false;
    const update = updateOf(paths);
    return update.tag === tag && update.state === state && !fake.unitsLoaded.has(tag);
  };
  await pass(HOUR, over);
  expect(updateOf(paths)).toMatchObject({ tag, state });
  // The engine reads the file each minute.
  await pass(2 * MINUTE);
}

const said = (channel: keyof FakeServer["channels"]) =>
  discord.messages(server.channels[channel]).map(({ content }) => content);

/** What `#activity` was told of updates. */
const toldOfUpdates = () => said("activity").filter((line) => /updat/i.test(line));

const updating = (tag: string) => `Updating from ${FROM} to ${tag}.`;
const updated = (tag: string) => `Updated from ${FROM} to ${tag}. ${published(tag)}`;
const triedAgain = (tag: string, reason: string) =>
  `The update to ${tag} did not go through: ${reason}. Still on ${FROM}, and it is tried again by itself.`;

/** The cards in `#needs-you` that are of a release: each one's text and the labels of its buttons. */
const releaseCards = () =>
  discord
    .messages(server.channels.needsYou)
    .filter(({ content }) => /v\d+\.\d+\.\d+/.test(content))
    .map(({ content, components }) => ({
      text: content,
      buttons: (components as { components: { label?: string }[] }[]).flatMap((row) =>
        row.components.map(({ label }) => label),
      ),
    }));

const published = (tag: string) => `https://github.com/${REPO}/releases/tag/${tag}`;

beforeEach(async () => {
  repo = releaseRepo();
  github = await fakeGitHub();
  discord = await fakeDiscord();
  server = discord.server();
  paths = host();
  fake = fakeHost(paths, repo);
  // The service here runs an engine, which writes its own self-check.
  fake.engine = () => {};
  bumbo = undefined;
  starting = Promise.resolve();
  logOf = {};
  installFiles = [];
  harnessOf = () => answering;
  broken = [];
  logged = [];
  toBeLogged = [];
  vi.spyOn(console, "error").mockImplementation((...words) => {
    logged.push(words.join(" "));
  });
});

afterEach(async () => {
  await stopEngine();
  await discord.close();
  vi.restoreAllMocks();
  expect({ broken, logged }).toEqual({ broken: [], logged: toBeLogged });
});

describe("an update by itself", () => {
  it("puts a good release in, and says so in #activity alone", async () => {
    startEngine();
    await pass(MINUTE);
    github.publish("v0.2.0", repo.commits["v0.2.0"]);

    await ended("v0.2.0", "checked");

    expect(toldOfUpdates()).toEqual([updating("v0.2.0"), updated("v0.2.0")]);
    expect(said("needsYou")).toEqual([]);
    expect(links(paths)).toEqual({ current: "v0.2.0", previous: FROM });
  });

  it("tries again by itself when the host slept in every try of the clone", async () => {
    fake.faults.clone = ["hang", "hang", "hang"];
    fake.when.clone = () => {
      if (fake.faults.clone?.length) fake.clock.sleep(15 * MINUTE);
    };
    startEngine();
    await pass(MINUTE);
    github.publish("v0.2.0", repo.commits["v0.2.0"]);

    await ended("v0.2.0", "failed");

    expect(updateOf(paths)).toMatchObject({ db: "untouched" });
    const failed = triedAgain("v0.2.0", String(updateOf(paths).reason));
    expect(toldOfUpdates()).toEqual([updating("v0.2.0"), failed]);
    expect(links(paths).current).toBe(FROM);

    await ended("v0.2.0", "checked");

    expect(toldOfUpdates()).toEqual([
      updating("v0.2.0"),
      failed,
      updating("v0.2.0"),
      updated("v0.2.0"),
    ]);
    expect(said("needsYou")).toEqual([]);
    expect(links(paths)).toEqual({ current: "v0.2.0", previous: FROM });
  });

  it("tries again by itself when the host slept in the self-check, which then failed", async () => {
    toBeLogged = ["The self-check's turn failed: unavailable"];
    let sleeps = 1;
    harnessOf = (tag) => (settings) => {
      const harness = answering(settings);
      return {
        ...harness,
        runJob: async (request) => {
          if (tag === FROM || sleeps === 0) return harness.runJob(request);
          sleeps -= 1;
          fake.clock.sleep(20 * MINUTE);
          throw new HarnessError("unavailable");
        },
      };
    };
    startEngine();
    await pass(MINUTE);
    github.publish("v0.2.0", repo.commits["v0.2.0"]);

    await ended("v0.2.0", "failed");

    expect(updateOf(paths)).toMatchObject({
      db: "restored",
      reason: expect.stringMatching(/^step 4: the self-check failed: .*; the host slept while /),
    });
    const failed = triedAgain("v0.2.0", String(updateOf(paths).reason));
    expect(toldOfUpdates()).toEqual([updating("v0.2.0"), failed]);
    expect(links(paths).current).toBe(FROM);

    await ended("v0.2.0", "checked");

    expect(toldOfUpdates()).toEqual([
      updating("v0.2.0"),
      failed,
      updating("v0.2.0"),
      updated("v0.2.0"),
    ]);
    expect(said("needsYou")).toEqual([]);
    expect(links(paths)).toEqual({ current: "v0.2.0", previous: FROM });
  });

  it("goes back from a release that fails its self-check, and puts a newer one in", async () => {
    toBeLogged = ["The self-check's turn failed: refused"];
    // Open for long enough that the first start asks of it, on a card that the database holds.
    addAt(paths.home, "2025-12-31T12:00+08:00", ["Oil the gate"]);
    harnessOf = (tag) => (settings) => {
      const harness = answering(settings);
      if (tag !== "v0.2.0") return harness;
      return {
        ...harness,
        runJob: async () => {
          throw new HarnessError("refused");
        },
      };
    };
    startEngine();
    await pass(MINUTE);
    const asked = said("needsYou");
    const [toDo] = discord.messages(server.channels.needsYou);
    expect(asked).toEqual([expect.stringContaining("Oil the gate")]);
    github.publish("v0.2.0", repo.commits["v0.2.0"]);

    await ended("v0.2.0", "failed");

    const { reason } = updateOf(paths);
    expect(reason).toMatch(/^step 4: the self-check failed: /);
    const card = `Update to v0.2.0 failed: ${reason}. Still on ${FROM}.`;
    expect(releaseCards()).toEqual([
      { text: expect.stringContaining(card), buttons: ["Install anyway"] },
    ]);
    expect(links(paths).current).toBe(FROM);

    await pass(3 * HOUR);

    expect(fake.unitsStarted).toHaveLength(1);
    expect(toldOfUpdates()).toEqual([updating("v0.2.0")]);
    // The to-do was asked about before the update, and the old database knows it still.
    expect(said("needsYou")).toEqual([...asked, expect.stringContaining(card)]);

    github.publish("v0.3.0", repo.commits["v0.3.0"]);
    await ended("v0.3.0", "checked");

    expect(toldOfUpdates()).toEqual([updating("v0.2.0"), updating("v0.3.0"), updated("v0.3.0")]);
    expect(releaseCards()).toEqual([
      { text: expect.stringMatching(/ Superseded by v0\.3\.0\.$/), buttons: [] },
    ]);
    expect(links(paths)).toEqual({ current: "v0.3.0", previous: FROM });

    await stopEngine();
    // The failed release wrote its self-check to the database, and the one put back is without it.
    const failure = { kind: "self-check", detail: expect.objectContaining({ passed: false }) };
    expect(logOf["v0.2.0"]).toContainEqual(expect.objectContaining(failure));
    expect(logOf["v0.3.0"]).not.toContainEqual(expect.objectContaining(failure));
    // The to-do's card, asked before the update, is in that database still.
    expect(recorded(paths.home).cards).toMatchObject([
      { message_id: toDo?.id, state: "open" },
      { subject: "v0.2.0" },
    ]);
  });

  it("holds a release that needs the install, until the install has put it in", async () => {
    const unit = "deploy/made-up.service";
    installFiles = [unit];
    mkdirSync(join(paths.releases, FROM, "deploy"));
    writeFileSync(join(paths.releases, FROM, unit), "a unit\n");
    startEngine();
    await pass(MINUTE);
    github.publish("v0.2.0", repo.commits["v0.2.0"], { [unit]: "another unit\n" });

    await pass(3 * HOUR);

    const [held, ...others] = releaseCards();
    expect(others).toEqual([]);
    expect(held?.buttons).toEqual([]);
    expect(held?.text).toContain(
      [
        `Release v0.2.0 does not go in by itself: it changes files that only the install may write. Still on ${FROM}.`,
        "To install it, run these in a terminal of the machine that Bumbo is on:",
        "```",
        `git clone --branch v0.2.0 --depth 1 https://github.com/${REPO}.git bumbo-v0.2.0`,
        "cd bumbo-v0.2.0",
        "sudo ./deploy/install.sh",
        "```",
      ].join("\n"),
    );
    expect(toldOfUpdates()).toEqual([]);
    expect(existsSync(updateFile(paths))).toBe(false);

    // The install points `current` at the release and starts the engine again on it.
    await stopEngine();
    runs(paths, "v0.2.0");
    startEngine();
    await pass(2 * MINUTE);

    expect(releaseCards()).toEqual([{ text: "Updated to v0.2.0.", buttons: [] }]);
    expect(existsSync(updateFile(paths))).toBe(false);
  });
});
