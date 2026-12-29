import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "node:util";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { main, pinnedHarness, type Surroundings } from "../../src/cli/main.ts";
import { pathsOf } from "../../src/cli/paths.ts";
import { stampConsole } from "../../src/cli/stamp.ts";
import { DOOR } from "../../src/door/doors.ts";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import type { DoorOptions } from "../../src/door/port.ts";
import { claudeCodeHarness } from "../../src/harness/claude-code/claude-code.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { HarnessError } from "../../src/harness/port.ts";
import { createHome } from "../../src/home/home.ts";
import { point } from "../../src/host/link.ts";
import { macosHost } from "../../src/host/macos/macos.ts";
import type { HostSystem } from "../../src/host/port.ts";
import { openStore } from "../../src/store/store.ts";
import {
  freshUpdate,
  readUpdate,
  type Step,
  type Update,
  writeUpdate,
} from "../../src/updater/update.ts";
import { type FakeDiscord, fakeDiscord } from "../discord/fake-discord.ts";
import { commandInteraction } from "../discord/interactions.ts";
import { answeringChecks, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { DANIEL } from "../support/daniel.ts";
import { fakeGitHub, REPO } from "../support/github.ts";
import { notedGroups, notedHost, soundHost } from "../support/groups.ts";
import { commits, emptyDir, read, write } from "../support/home.ts";
import { settled } from "../support/updater.ts";
import { fakeUnits } from "../support/updates.ts";

const EIGHT = "2026-12-18T00:00:00Z";
const TOKEN = "made-up-token";
const USAGE = `Usage:
  bumbo run                                  runs Bumbo, as its service does
  bumbo service <start|stop|restart|status>  starts, stops or restarts Bumbo, or says whether it runs
  bumbo todo import <file>                   fills an empty list from the one kept by hand
  bumbo invite-url                           prints the link that invites the bot to a server
  bumbo doctor                               checks that the host is as the install leaves it
  bumbo update <tag>                         updates Bumbo to the release <tag>, saying the steps it sees
  bumbo supervise [<tag>]                    makes the update that is under way, to <tag> if given, as its unit does`;

const HAND_KEPT = fileURLToPath(new URL("../fixtures/hand-kept-today.md", import.meta.url));

const MAIN = new URL("../../src/cli/main.ts", import.meta.url).href;
const CLOCK = new URL("../../src/engine/clock.ts", import.meta.url).href;

const doors: FakeDoor[] = [];

const environment = new Set(Object.keys(process.env));

afterEach(() => {
  vi.restoreAllMocks();
  // A run puts what secrets.env sets into the environment.
  for (const name of Object.keys(process.env)) {
    if (!environment.has(name)) delete process.env[name];
  }
  for (const door of doors.splice(0)) door.check();
});

/** What the `bumbo` user's home directory holds once Bumbo is installed: a home and the secrets. */
function installed(token = TOKEN): string {
  const root = emptyDir();
  createHome(join(root, "home"), {
    soul: "You are Bumbo, a made-up voice.\n",
    settings: { danielUserId: DANIEL },
  });
  mkdirSync(join(root, ".config/bumbo"), { recursive: true });
  writeFileSync(join(root, ".config/bumbo/secrets.env"), `DISCORD_TOKEN=${token}\n`, {
    mode: 0o600,
  });
  return root;
}

/** Leaves the record of an update to `v0.2.0` in `root`, in `state` and at `step`. */
function updateIs(root: string, state: Update["state"], step: Step = "4"): void {
  mkdirSync(join(root, "app/state"), { recursive: true });
  const update = freshUpdate({
    tag: "v0.2.0",
    commit: "b2".repeat(20),
    from: "v0.1.0",
    skipModelCheck: false,
    updateId: "update-1",
    attemptId: "attempt-0",
    at: new Date(EIGHT),
  });
  writeUpdate(join(root, "app/state"), { ...update, step, state });
}

/** Runs `bumbo <args>` in `root`, on a fake door and a harness that passes the self-check. */
async function bumbo(root: string, args: string[], given: Partial<Surroundings> = {}) {
  const door = fakeDoor();
  doors.push(door);
  const out: string[] = [];
  const err: string[] = [];
  const opened: DoorOptions[] = [];
  const code = await main(args, {
    root,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    door: (options) => {
      opened.push(options);
      return door;
    },
    harnessFactory: answeringChecks(() => fakeHarness()),
    clock: fakeClock(EIGHT),
    // No test of these reaches the real GitHub or the real service manager.
    github: (await fakeGitHub()).url,
    service: fakeUnits().service,
    // The service is told to stop once its start is over.
    stop: () =>
      vi.waitFor(() => expect(texts(door.posts("activity"))).toContain("Self-check passed."), {
        timeout: 20_000,
      }),
    ...given,
  });
  return { code, out, err, door, opened };
}

/**
 * `bumbo run` as a process of its own, as `bin/bumbo` runs it but for the address of Discord and
 * what `given` puts in its surroundings, after the lines of `before`.
 */
function runProcess(root: string, discord: FakeDiscord, { before = "", given = "" } = {}) {
  const script =
    `import { main } from ${JSON.stringify(MAIN)};\n${before}\n` +
    `process.exitCode = await main(["run"], ` +
    `{ root: ${JSON.stringify(root)}, address: ${JSON.stringify(discord.api)}, ${given} });\n`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const ended = new Promise<{ status: number | string | null; stderr: string }>((resolve) => {
    child.on("close", (code, signal) => resolve({ status: code ?? signal, stderr }));
  });
  return { child, ended, said: () => stdout };
}

describe("bumbo run", () => {
  // The harness that `run` starts Bumbo with, when a test gives it no other.
  it("has its release's harness remove what an earlier start left in the turns directory", async () => {
    const paths = pathsOf(emptyDir());
    mkdirSync(join(paths.turns, "turn-a1B2c3"), { recursive: true });

    await pinnedHarness(paths, fakeClock(EIGHT), notedGroups()).removeTurnDirectories?.();

    expect(readdirSync(paths.turns)).toEqual([]);
  });

  it("starts Bumbo on the home, with the token in secrets.env, until it is told to stop", async () => {
    const root = installed();

    const { code, door, opened, err } = await bumbo(root, ["run"]);

    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(opened.map(({ secret }) => secret("DISCORD_TOKEN"))).toEqual([TOKEN]);
    // The first sweep's lines are there too, in no fixed order with the self-check's.
    const activity = texts(door.posts("activity"));
    expect(activity[0]).toMatch(
      /^Bumbo dev \([0-9a-f]{7,}\) started · harness opencode · model claude-agent\/sonnet$/,
    );
    expect(activity).toContain("Self-check passed.");
    expect(JSON.parse(read(root, "app/state/selfcheck-dev.json"))).toMatchObject({
      tag: "dev",
      door: true,
      model: true,
      probe: "pass",
    });
    expect(door.calls.at(-1)?.name).toBe("close");
  });

  /**
   * `bumbo run` as release `v0.1.0` on `host`, stopped at the end of its first check for a release,
   * which finds `v0.2.0` with another file at `deploy/a.service`.
   */
  async function checkingOn(host: HostSystem) {
    const root = installed();
    const { current, home, releases } = pathsOf(root);
    const settings = { danielUserId: DANIEL, releaseRepo: REPO };
    write(home, "settings/bumbo.json", JSON.stringify(settings));
    mkdirSync(join(releases, "v0.1.0/deploy"), { recursive: true });
    write(releases, "v0.1.0/deploy/a.service", "a unit\n");
    point(current, "v0.1.0");
    const github = await fakeGitHub();
    github.publish("v0.2.0", "b2".repeat(20), { "deploy/a.service": "another unit\n" });
    const clock = fakeClock(EIGHT);
    const door = fakeDoor();
    const card = () => texts(door.posts("needsYou")).find((text) => text.includes("v0.2.0"));
    await bumbo(root, ["run"], {
      host,
      clock,
      github: github.url,
      door: () => door,
      stop: async () => {
        await settled();
        await clock.advance(10 * 60_000);
        await vi.waitFor(() => expect(card()).toBeDefined(), { timeout: 20_000 });
      },
    });
    return { door, card };
  }

  it("holds a release that changes one of the host's install files", async () => {
    const { card } = await checkingOn(soundHost({ installFiles: ["deploy/a.service"] }));

    expect(card()).toContain("Release v0.2.0 does not go in by itself");
  });

  it("holds a release for the first fault of the checks that `bumbo doctor` prints", async () => {
    const check = (name: string, fault?: string) => ({ passed: name, failed: `no ${name}`, fault });
    const checks = () => [check("sound"), check("bus", "refused"), check("linger", "")];

    const { door, card } = await checkingOn(soundHost({ installFiles: [], checks }));

    expect(card()).toContain("no update can be made on this host: no bus: refused.");
    expect(texts(door.posts("activity"))).toContain(
      "No update can be made on this host: no bus: refused.",
    );
  });

  it("says a login that failed, and exits non-zero for the service manager to try again", async () => {
    const root = installed();
    const door = fakeDoor();
    door.failNext(1);

    const { code, err } = await bumbo(root, ["run"], { door: () => door });

    expect(err).toEqual(["The fake door was told to fail: connect"]);
    expect(code).toBe(1);
  });

  it("ends as a process with status 1 when Discord does not take its token", async () => {
    const root = installed();
    const discord = await fakeDiscord();
    try {
      discord.server();
      const ran = await runProcess(root, discord).ended;

      expect(ran.stderr.trimEnd().split("\n")).toEqual([
        "Discord login failed: An invalid token was provided.",
      ]);
      expect(ran.status).toBe(1);
    } finally {
      await discord.close();
    }
  }, 90_000);

  it.each(["SIGTERM", "SIGINT"] as const)(
    "ends at once with status 0 on a %s that comes while it waits for Discord to let it in",
    async (signal) => {
      const discord = await fakeDiscord();
      try {
        discord.server();
        const gateway = /^\/gateway\/bot$/;
        // Never answered, so the login neither ends nor fails.
        discord.hold("GET", gateway);
        const { child, ended } = runProcess(installed(discord.token), discord);
        await expect
          .poll(() => discord.requests.some(({ path }) => gateway.test(path)), { timeout: 30_000 })
          .toBe(true);

        child.kill(signal);

        expect(await ended).toEqual({ status: 0, stderr: "" });
      } finally {
        await discord.close();
      }
    },
    90_000,
  );

  it("lets the turn that is under way end on a SIGTERM that comes after its start", async () => {
    const discord = await fakeDiscord();
    try {
      const { channels } = discord.server();
      const { child, ended, said } = runProcess(installed(discord.token), discord, {
        before: `
          import { systemClock } from ${JSON.stringify(CLOCK)};
          const clock = systemClock();
          // The last thing a start does, once the clock is confirmed, is to set the timer for the
          // second sweep.
          let confirmed = false;
          const synchronized = async () => {
            confirmed = true;
            return true;
          };
          const after = (ms, run) => {
            if (confirmed && ms === 60_000) console.log("started");
            return clock.after(ms, run);
          };
          // The first turn ends only some time after the process was told to stop.
          const told = new Promise((resolve) => {
            process.once("SIGTERM", () => setTimeout(resolve, 200));
          });
          const runJob = async ({ message }) => {
            await told;
            return { text: message.startsWith("Reply") ? "OK" : "NONE", resume: "" };
          };`,
        // No update runs, so the service manager is asked nothing.
        given: `clock: { ...clock, after, synchronized }, harnessFactory: () => ({ runJob }),
          github: ${JSON.stringify((await fakeGitHub()).url)}, service: {}`,
      });
      await expect.poll(said, { timeout: 30_000 }).toMatch(/^started$/m);

      child.kill("SIGTERM");

      expect(await ended).toEqual({ status: 0, stderr: "" });
      expect(discord.messages(channels.activity).map(({ content }) => content)).toContainEqual(
        expect.stringContaining("Self-check passed."),
      );
    } finally {
      await discord.close();
    }
  }, 90_000);

  it("ends with status 0 on a SIGTERM that comes just as its start ends", async () => {
    const discord = await fakeDiscord();
    try {
      discord.server();
      const { ended } = runProcess(installed(discord.token), discord, {
        before: `
          import { systemClock } from ${JSON.stringify(CLOCK)};
          const clock = systemClock();
          let confirmed = false;
          const synchronized = async () => {
            confirmed = true;
            return true;
          };
          // The timer for the second sweep is the last thing a start sets, so that the start has
          // ended by the time that the process looks for the signal.
          const after = (ms, run) => {
            if (confirmed && ms === 60_000) process.kill(process.pid, "SIGTERM");
            return clock.after(ms, run);
          };
          const runJob = async ({ message }) => ({
            text: message.startsWith("Reply") ? "OK" : "NONE",
            resume: "",
          });`,
        given: `clock: { ...clock, after, synchronized }, harnessFactory: () => ({ runJob }),
          github: ${JSON.stringify((await fakeGitHub()).url)}, service: {}`,
      });

      expect(await ended).toEqual({ status: 0, stderr: "" });
    } finally {
      await discord.close();
    }
  }, 90_000);

  it("says a model that does not answer, and writes it in the release's file", async () => {
    const root = installed();
    const harness = fakeHarness();
    harness.script(() => {
      throw new HarnessError("refused");
    });
    const failed = "Self-check: the model turn failed (refused).";
    const door = fakeDoor();
    doors.push(door);

    const { code } = await bumbo(root, ["run"], {
      door: () => door,
      harnessFactory: () => harness,
      stop: () =>
        vi.waitFor(() => expect(texts(door.posts("activity"))).toContain(failed), {
          timeout: 20_000,
        }),
    });

    expect(code).toBe(0);
    expect(JSON.parse(read(root, "app/state/selfcheck-dev.json"))).toMatchObject({
      model: false,
      probe: "skipped",
      detail: "refused",
    });
  });

  it("kills what an earlier run left before it does anything else", async () => {
    const root = installed();
    rmSync(join(root, ".config/bumbo/secrets.env"));
    const { host, asked } = notedHost();

    const { code } = await bumbo(root, ["run"], { host });

    expect(code).toBe(1);
    expect(asked).toEqual([
      { dir: join(root, "app/state/groups/run"), told: [{ said: "endLeft" }] },
    ]);
  });

  it("names the secrets file and the key when the file is missing", async () => {
    const root = installed();
    const secrets = join(root, ".config/bumbo/secrets.env");
    rmSync(secrets);

    const { code, err, opened } = await bumbo(root, ["run"]);

    expect(err).toEqual([`${secrets}: DISCORD_TOKEN: the file is missing`]);
    expect(code).toBe(1);
    expect(opened).toEqual([]);
  });

  it("names the secrets file and the key when the file does not set it", async () => {
    const root = installed();
    const secrets = join(root, ".config/bumbo/secrets.env");
    writeFileSync(secrets, "# The bot's token goes here.\nDISCORD_TOKEN=\n");

    const { code, err } = await bumbo(root, ["run"]);

    expect(err).toEqual([`${secrets}: DISCORD_TOKEN: it is not set`]);
    expect(code).toBe(1);
  });

  it("names the settings file and the key when a setting is invalid", async () => {
    const root = installed();
    write(join(root, "home"), "settings/bumbo.json", JSON.stringify({ zone: "Mars/Olympus" }));

    const { code, err, opened } = await bumbo(root, ["run"]);

    expect(err).toEqual(["settings/bumbo.json: zone: not an IANA time zone"]);
    expect(code).toBe(1);
    expect(opened).toEqual([]);
  });

  it("names the settings file and the key when an id is none of the door's, and exits non-zero", async () => {
    const root = installed();
    write(join(root, "home"), "settings/bumbo.json", JSON.stringify({ danielUserId: "@daniel" }));

    const { code, err } = await bumbo(root, ["run"], { door: DOOR.open });

    expect(err).toEqual(["settings/bumbo.json: danielUserId: not a Discord id"]);
    expect(code).toBe(1);
  });

  it("does not put in force an id that is none of the door's, written while it runs, and keeps answering", async () => {
    const root = installed();
    const home = join(root, "home");
    const discord = await fakeDiscord();
    writeFileSync(join(root, ".config/bumbo/secrets.env"), `DISCORD_TOKEN=${discord.token}\n`);
    try {
      const { guildId, channels } = discord.server();
      const { child, ended, said } = runProcess(root, discord, {
        before: `
          import { systemClock } from ${JSON.stringify(CLOCK)};
          const clock = systemClock();
          let confirmed = false;
          const synchronized = async () => {
            confirmed = true;
            return true;
          };
          const after = (ms, run) => {
            if (confirmed && ms === 60_000) console.log("started");
            return clock.after(ms, run);
          };
          const runJob = async ({ message }) => ({
            text: message.startsWith("Reply") ? "OK" : "NONE",
            resume: "",
          });`,
        given: `clock: { ...clock, after, synchronized }, harnessFactory: () => ({ runJob }),
          github: ${JSON.stringify((await fakeGitHub()).url)}, service: {}`,
      });
      await expect.poll(said, { timeout: 30_000 }).toMatch(/^started$/m);
      const where = { applicationId: discord.applicationId, guildId, channelId: channels.chat };
      // An answer comes with the interaction's callback, or over the one that said it would come.
      const answers = () =>
        discord.requests.flatMap(({ path, body }) => {
          const { content, data } = (body ?? {}) as { content?: string; data?: typeof body };
          const text = path.endsWith("/callback")
            ? (data as { content?: string }).content
            : path.endsWith("/messages/@original") && content;
          return text ? [text] : [];
        });
      const settings = JSON.parse(read(home, "settings/bumbo.json"));
      const edited = JSON.stringify({ ...settings, danielUserId: "@daniel" });
      write(home, "settings/bumbo.json", edited);

      const zone = { name: "zone", type: 3 as const, value: "Pacific/Auckland" };
      discord.dispatch("INTERACTION_CREATE", commandInteraction(where, "zone", "set", [zone]));
      await expect.poll(answers, { timeout: 10_000 }).toHaveLength(1);
      discord.dispatch("INTERACTION_CREATE", commandInteraction(where, "bumbo", "status", []));
      await expect.poll(answers, { timeout: 10_000 }).toHaveLength(2);

      expect(answers()).toEqual([
        "That failed: settings/bumbo.json: danielUserId: not a Discord id",
        expect.stringContaining("Harness: opencode"),
      ]);
      expect(read(home, "settings/bumbo.json")).toBe(edited);

      child.kill("SIGTERM");
      expect(await ended).toEqual({
        status: 0,
        stderr:
          "A command or a press failed: settings/bumbo.json: danielUserId: not a Discord id\n",
      });
    } finally {
      await discord.close();
    }
  }, 90_000);

  it("takes a token written in quotes, among comments and other keys", async () => {
    const root = installed();
    writeFileSync(
      join(root, ".config/bumbo/secrets.env"),
      `# Made up.\nOTHER=1\n\nDISCORD_TOKEN="${TOKEN}"\n`,
    );

    const { opened } = await bumbo(root, ["run"]);

    expect(opened.map(({ secret }) => secret("DISCORD_TOKEN"))).toEqual([TOKEN]);
  });

  it("gives a harness what else secrets.env sets, unless the environment has it, and not the token", async () => {
    const root = installed();
    writeFileSync(
      join(root, ".config/bumbo/secrets.env"),
      `DISCORD_TOKEN=${TOKEN}\nMADE_UP_LOGIN="from the file"\nMADE_UP_KEPT=from the file\nMADE_UP_EMPTY=a first value\nMADE_UP_EMPTY=\n`,
    );
    process.env.MADE_UP_KEPT = "from the environment";
    // A stand-in `claude` that writes down what it was given of the four, each or `none`.
    const given = join(root, "given");
    const binary = join(root, "claude");
    writeFileSync(
      binary,
      `#!/bin/sh\ncat > /dev/null\nprintf '%s, %s, %s, %s' "\${MADE_UP_LOGIN-none}" "\${MADE_UP_KEPT-none}" "\${DISCORD_TOKEN-none}" "\${MADE_UP_EMPTY-none}" > '${given}'\n`,
      { mode: 0o755 },
    );

    const { code } = await bumbo(root, ["run"], {
      harnessFactory: claudeCodeHarness({
        binary,
        turns: join(root, "turns"),
        secrets: ["DISCORD_TOKEN"],
      }),
      stop: () => vi.waitFor(() => expect(existsSync(given)).toBe(true), { timeout: 20_000 }),
    });

    expect(code).toBe(0);
    expect(readFileSync(given, "utf8")).toBe("from the file, from the environment, none, ");
  });

  it.each(["3-switch", "5-clear"] as const)(
    "waits out an update at %s with no door and no database, and exits 75 when it failed",
    async (step) => {
      const root = installed();
      updateIs(root, "running", step);
      const clock = fakeClock(EIGHT);
      const units = fakeUnits();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      const ran = bumbo(root, ["run"], {
        clock,
        service: units.service,
        stop: () => new Promise(() => {}),
      });
      await settled();
      updateIs(root, "failed", step);
      await clock.advance(5000);
      const { code, opened, err } = await ran;

      expect(code).toBe(75);
      expect(err).toEqual([]);
      expect(opened).toEqual([]);
      expect(existsSync(join(root, "home/store/bumbo.db"))).toBe(false);
      expect(units.started).toEqual([{ tag: "v0.2.0", from: "v0.1.0" }]);
      expect(log.mock.calls).toEqual([
        ["Waiting for the update to v0.2.0, which has the service down."],
      ]);
    },
  );
});

describe("bumbo todo import", () => {
  it("imports nothing into a home whose settings hold an id that is none of the door's", async () => {
    const root = installed();
    const home = join(root, "home");
    write(home, "settings/bumbo.json", JSON.stringify({ danielUserId: "@daniel" }));
    const before = commits(home);

    const { code, out, err } = await bumbo(root, ["todo", "import", HAND_KEPT]);

    expect(err).toEqual(["settings/bumbo.json: danielUserId: not a Discord id"]);
    expect(out).toEqual([]);
    expect(code).toBe(1);
    expect(commits(home)).toEqual(before);
  });

  it("fills the home's list from the hand-kept one, and prints what it imported", async () => {
    const root = installed();

    const { code, out, err } = await bumbo(root, ["todo", "import", HAND_KEPT]);

    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out).toEqual([
      "Imported 7 items:",
      "1. Water the fern",
      "2. Email the choir",
      "3. Renew the library card",
      "4. Sharpen the skates",
      "5. order: Birdseed",
      "6. order: Light bulbs - warm ones (E27)",
      "7. errands: Return the parcel",
      "Not imported, 1 line that is no item:",
      "the hallway takes two",
    ]);
    expect(read(join(root, "home"), "todo/2026-12-18.md")).toContain("- [ ] 7. errands: Return");
  });

  it("refuses a home that already has a day file", async () => {
    const root = installed();
    await bumbo(root, ["todo", "import", HAND_KEPT]);

    const { code, out, err } = await bumbo(root, ["todo", "import", HAND_KEPT]);

    expect(err).toEqual(["The home already has a day file, so nothing was imported."]);
    expect(out).toEqual([]);
    expect(code).toBe(1);
  });

  it("refuses while the service runs, which holds the store", async () => {
    const root = installed();
    await start(join(root, "home"), fakeClock(EIGHT));

    const { code, out, err } = await bumbo(root, ["todo", "import", HAND_KEPT]);

    expect(err).toEqual(["Bumbo is running; stop it first: bumbo service stop"]);
    expect(out).toEqual([]);
    expect(code).toBe(1);
  });

  it("refuses while an update runs, though the service is stopped, and leaves the store as it is", async () => {
    const root = installed();
    // The store as the service left it when the update stopped it.
    openStore(join(root, "home")).close();
    const store = join(root, "home/store");
    const before = { files: readdirSync(store), database: readFileSync(join(store, "bumbo.db")) };
    updateIs(root, "running");

    const { code, out, err } = await bumbo(root, ["todo", "import", HAND_KEPT]);

    expect(err).toEqual(["An update to v0.2.0 is running; try again when it ends."]);
    expect(out).toEqual([]);
    expect(code).toBe(1);
    expect(existsSync(join(root, "home/todo/2026-12-18.md"))).toBe(false);
    expect(readdirSync(store)).toEqual(before.files);
    expect(readFileSync(join(store, "bumbo.db")).equals(before.database)).toBe(true);
  });

  it("imports once an update is over", async () => {
    const root = installed();
    updateIs(root, "checked");

    const { code } = await bumbo(root, ["todo", "import", HAND_KEPT]);

    expect(code).toBe(0);
  });

  it("says so when it is given no file", async () => {
    const { code, err } = await bumbo(installed(), ["todo", "import"]);

    expect(err).toEqual([USAGE]);
    expect(code).toBe(2);
  });
});

describe("bumbo supervise", () => {
  it("kills what an earlier start of it left before it does anything else", async () => {
    const root = installed();
    const { host, asked } = notedHost();

    const { code } = await bumbo(root, ["supervise", "v0.2.0"], { host });

    // There is no update to make.
    expect(code).toBe(0);
    expect(asked).toEqual([
      { dir: join(root, "app/state/groups/supervise"), told: [{ said: "endLeft" }] },
    ]);
  });

  /** A host with no fault that notes each time it is kept awake. */
  function wakeful() {
    const { host } = notedHost();
    const kept = { awake: 0 };
    const keepAwake = () => {
      kept.awake++;
    };
    return { host: { ...host, checks: () => [], keepAwake }, kept };
  }

  it("makes the update that is recorded when it is given no tag", async () => {
    const root = installed();
    // All that is left of this one is to say that it failed.
    updateIs(root, "running", "5-end");

    const { code, out } = await bumbo(root, ["supervise"], { host: notedHost().host });

    expect(code).toBe(0);
    expect(out).toEqual([expect.stringContaining("the update to v0.2.0 failed")]);
    expect(readUpdate(join(root, "app/state"))).toMatchObject({ state: "failed", runs: 1 });
  });

  it("says that no update is recorded, and ends its job", async () => {
    const root = installed();
    const { service } = fakeUnits();
    const ended = vi.spyOn(service, "ended");

    const { code, out } = await bumbo(root, ["supervise"], { host: notedHost().host, service });

    expect(code).toBe(0);
    expect(out).toEqual([`${join(root, "app/state")} records no update`]);
    expect(ended).toHaveBeenCalledOnce();
  });

  it("refuses two tags", async () => {
    const { code, err } = await bumbo(installed(), ["supervise", "v0.2.0", "v0.3.0"]);

    expect(code).toBe(2);
    expect(err).toEqual([USAGE]);
  });

  it("ends its job once the update has ended, when a signal ends it as any process", async () => {
    const root = installed();
    updateIs(root, "checked");
    const { service } = fakeUnits();
    const before = process.listenerCount("SIGTERM");
    let during: number | undefined;
    service.ended = async () => {
      during = process.listenerCount("SIGTERM");
    };

    const { code } = await bumbo(root, ["supervise"], { host: notedHost().host, service });

    expect(code).toBe(0);
    expect(during).toBe(before);
  });

  it("exits 75 when its job is not ended, and its next start tries only that again", async () => {
    const root = installed();
    updateIs(root, "checked");
    const before = readUpdate(join(root, "app/state"));
    const { service } = fakeUnits();
    const ended = vi
      .spyOn(service, "ended")
      .mockRejectedValueOnce(new Error("sudo -n exited 1: a password is required"));
    const given = { host: notedHost().host, service };

    const first = await bumbo(root, ["supervise"], given);
    const next = await bumbo(root, ["supervise"], given);

    expect(first.code).toBe(75);
    expect(first.err).toEqual([
      "the supervisor unit was not ended, and is tried again: sudo -n exited 1: a password is required",
    ]);
    expect(next).toMatchObject({ code: 0, err: [] });
    expect(ended).toHaveBeenCalledTimes(2);
    expect(readUpdate(join(root, "app/state"))).toEqual(before);
  });

  it("keeps the host awake, which no other command does", async () => {
    const root = installed();
    const { host, kept } = wakeful();

    await bumbo(root, ["run"], { host });
    await bumbo(root, ["doctor"], { host });
    await bumbo(root, ["update", "v0.2.0"], { host });
    expect(kept.awake).toBe(0);

    await bumbo(root, ["supervise"], { host });
    expect(kept.awake).toBe(1);
  });
});

describe("a command on a Mac", () => {
  /** A process that leads a group which the live job of `dir` has recorded, as another run of it. */
  function left(dir: string): { alive(): boolean } {
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    onTestFinished(() => {
      child.kill("SIGKILL");
    });
    macosHost("arm64", true)
      .groups(dir)
      .started(child.pid as number);
    return { alive: () => child.exitCode === null && child.signalCode === null };
  }

  it.each([
    ["run", "run"],
    ["supervise", "supervise"],
  ] as const)(
    "ends what an earlier start of `bumbo %s` left when launchd starts it, and nothing from a terminal",
    async (command, dir) => {
      const root = installed();
      // Neither command has anything to do.
      if (command === "run") rmSync(join(root, ".config/bumbo/secrets.env"));
      const child = left(pathsOf(root).groups[dir]);
      const host = (managed: boolean): HostSystem => ({
        ...macosHost("arm64", managed),
        keepAwake: () => {},
      });

      await bumbo(root, [command], { host: host(false) });
      // A kill would have been heard of by then.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(child.alive()).toBe(true);

      await bumbo(root, [command], { host: host(true) });
      await vi.waitFor(() => expect(child.alive()).toBe(false));
    },
  );
});

describe("the time before each line of the log", () => {
  const AT = "2026-12-18T00:00:00.000Z";

  /** `bumbo <args>` in `root`, whose lines go to the console; what the console was given. */
  async function written(root: string, args: string[], stampsLog: boolean) {
    const lines: string[] = [];
    for (const word of ["log", "error"] as const) {
      vi.spyOn(console, word).mockImplementation((...said) => {
        lines.push(...format(...said).split("\n"));
      });
    }
    const host = { ...notedHost().host, stampsLog };
    await bumbo(root, args, {
      host,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    });
    // What comes after the command is not its log.
    console.log("after");
    expect(lines.pop()).toBe("after");
    return lines;
  }

  it.each([["run"], ["supervise"]])("is put there by `bumbo %s`, its errors too", async (word) => {
    const root = installed();
    rmSync(join(root, ".config/bumbo/secrets.env"));
    if (word === "supervise") {
      updateIs(root, "running");
      write(root, "app/state/update.json", "not an update");
    }

    const lines = await written(root, [word], false);

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(new RegExp(`^${AT} \\S`));
  });

  it("is put before every line of a message of several, with what it is given in place", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...said) => {
      lines.push(...format(...said).split("\n"));
    });

    const undo = stampConsole(() => new Date(AT));
    console.error("%s of 100%\nnext", 5);
    undo();
    console.error("plain");

    expect(lines).toEqual([`${AT} 5 of 100%`, `${AT} next`, "plain"]);
  });

  it.each([["run"], ["supervise"]])(
    "is not put there by `bumbo %s` on a host whose log has it",
    async (word) => {
      const root = installed();
      rmSync(join(root, ".config/bumbo/secrets.env"));

      const lines = await written(root, [word], true);

      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line).not.toContain(AT);
    },
  );

  it("is not put there by a command that is typed", async () => {
    const lines = await written(installed(), ["nothing"], false);

    expect(lines).toEqual(USAGE.split("\n"));
  });
});

describe("bumbo invite-url", () => {
  it("prints the link that invites the bot whose token is in secrets.env", async () => {
    const discord = await fakeDiscord();
    try {
      const root = installed();
      writeFileSync(join(root, ".config/bumbo/secrets.env"), `DISCORD_TOKEN=${discord.token}\n`);

      const { code, out, err } = await bumbo(root, ["invite-url"], { address: discord.api });

      expect(err).toEqual([]);
      expect(code).toBe(0);
      expect(out).toEqual([
        `https://discord.com/oauth2/authorize?client_id=${discord.applicationId}&scope=bot+applications.commands&permissions=328565066752`,
      ]);
    } finally {
      await discord.close();
    }
  });
});
