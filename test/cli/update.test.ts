import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { main, type Surroundings } from "../../src/cli/main.ts";
import type { Paths } from "../../src/cli/paths.ts";
import { type Update, writeUpdate } from "../../src/updater/update.ts";
import { type FakeGitHub, fakeGitHub, REPO } from "../support/github.ts";
import { soundHost } from "../support/groups.ts";
import { emptyDir } from "../support/home.ts";
import {
  earlier,
  type FakeHost,
  FROM,
  fakeHost,
  installed,
  type LockHolder,
  lockFree,
  lockHolder,
  made,
  settled,
  TAG,
  UUID,
  updateFile,
  updateOf,
} from "../support/updater.ts";

/** The commit the made-up API has the tag at. */
const SHA = "c3".repeat(20);
/** The one file that only the install puts on the hosts here. */
const UNIT = "deploy/unit";
const bytes = (paths: Paths) => readFileSync(updateFile(paths), "utf8");
/** `update.json` as a second process writes it. */
const written = (update: Update) => `${JSON.stringify(update, null, 2)}\n`;

let github: FakeGitHub;

beforeEach(async () => {
  github = await fakeGitHub();
  github.publish("v0.1.0", "a1".repeat(20));
  github.publish("v0.2.0", "b2".repeat(20));
  github.publish(TAG, SHA);
});

/**
 * A host running `FROM`, whose settings name the made-up repository and whose `update.json` is
 * `update`, or that has none; and its fake controller, which no command here clones through.
 */
function host(update?: Update): { paths: Paths; fake: FakeHost } {
  const paths = installed(update);
  mkdirSync(join(paths.home, "settings"));
  writeFileSync(join(paths.home, "settings/bumbo.json"), JSON.stringify({ releaseRepo: REPO }));
  const fake = fakeHost(paths, {
    url: "file:///no-repository",
    commits: { "v0.2.0": "", "v0.3.0": "" },
  });
  return { paths, fake };
}

/** Puts the file that only the install writes, with `text` in it, in the release that runs. */
function unit(paths: Paths, text: string): void {
  mkdirSync(join(paths.current, "deploy"), { recursive: true });
  writeFileSync(join(paths.current, UNIT), text);
}

/** Starts `bumbo update <tag>` on the host, against the made-up API and the fake controller. */
function update(
  { paths, fake }: { paths: Paths; fake: FakeHost },
  tag: string,
  given: Partial<Surroundings> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(["update", tag], {
    root: paths.root,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    clock: fake.clock,
    github: github.url,
    service: fake.host.service,
    host: soundHost({ installFiles: [UNIT] }),
    ...given,
  });
  return {
    out,
    err,
    code,
    /**
     * Resolves once the command has looked at the supervisor unit and waits for its next read. Its
     * wait for the lock holds this process up, so the time allowed is past the longest one here.
     */
    async following() {
      await vi.waitFor(() => expect(made(fake)).toContain("unitLoaded"), { timeout: 10_000 });
      await settled();
    },
    /** Lets the five seconds to the next read pass, `update.json` being `next` by then. */
    async read(next: Update) {
      writeUpdate(paths.state, next);
      await fake.clock.advance(5000);
      await settled();
    },
  };
}

describe("bumbo update", () => {
  it("begins the update at the tag's own commit, on the release that runs, and starts its supervisor once", async () => {
    const at = host();

    const command = update(at, TAG);
    await command.following();

    const begun = updateOf(at.paths);
    expect(begun).toMatchObject({
      tag: TAG,
      commit: SHA,
      from: FROM,
      step: "1",
      state: "running",
      skipModelCheck: false,
      updateId: expect.stringMatching(UUID),
      attemptId: expect.stringMatching(UUID),
    });
    // The tag's commit comes of its own address, never of the release's `target_commitish`.
    expect(github.asked).toEqual([
      `/repos/${REPO}/commits/tags/${TAG}`,
      `/repos/${REPO}/contents/${UNIT}?ref=${SHA}`,
    ]);
    expect(at.fake.unitsStarted).toEqual([{ tag: TAG, from: FROM }]);

    await command.read({ ...begun, step: "3-copy" });
    await command.read({ ...begun, step: "4", state: "checked" });

    expect(await command.code).toBe(0);
    expect(command.err).toEqual([]);
    expect(command.out).toEqual([
      "step 1",
      "the supervisor is started",
      "step 3-copy",
      "step 4",
      `the update to ${TAG} is made`,
    ]);
    expect(at.fake.unitsStarted).toHaveLength(1);
  });

  it("refuses the name of a branch, which GitHub has a commit for and no release", async () => {
    const at = host();

    const command = update(at, "dev");

    expect(await command.code).toBe(1);
    expect(command.err).toEqual(["No release dev on GitHub."]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("refuses a tag that GitHub has no release of", async () => {
    const at = host();

    const command = update(at, "v0.9.0");

    expect(await command.code).toBe(1);
    expect(command.err).toEqual(["No release v0.9.0 on GitHub."]);
    expect(command.out).toEqual([]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("refuses, naming the key, when an id among the settings is none of the door's", async () => {
    const at = host();
    const settings = { releaseRepo: REPO, danielUserId: "@daniel" };
    writeFileSync(join(at.paths.home, "settings/bumbo.json"), JSON.stringify(settings));

    const command = update(at, TAG);
    // One that is not refused follows its update for good.
    await vi.waitFor(() => expect([...command.err, ...command.out]).not.toEqual([]));

    expect(command.err).toEqual(["settings/bumbo.json: danielUserId: not a Discord id"]);
    expect(await command.code).toBe(1);
    expect(github.asked).toEqual([]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("ends with 1, saying why, when the update it followed failed", async () => {
    const at = host();
    const command = update(at, TAG);
    await command.following();

    await command.read({
      ...updateOf(at.paths),
      step: "5-end",
      state: "failed",
      reason: "step 2: npm ci exited 1",
      db: "untouched",
    });

    expect(await command.code).toBe(1);
    expect(command.out).toEqual(["step 1", "the supervisor is started", "step 5-end"]);
    expect(command.err).toEqual([`the update to ${TAG} failed: step 2: npm ci exited 1`]);
  });

  it("refuses the release that runs already", async () => {
    const at = host();

    const command = update(at, FROM);

    expect(await command.code).toBe(1);
    expect(command.err).toEqual([`${FROM} is already the current release; run bumbo doctor.`]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("refuses a newer release that changes what only the install may write, and names the way", async () => {
    const at = host();
    unit(at.paths, "[Service]\n");
    github.publish("v0.4.0", "d4".repeat(20), { [UNIT]: "[Service]\nNice=5\n" });

    const command = update(at, "v0.4.0");

    expect(await command.code).toBe(1);
    expect(command.err).toEqual([
      "v0.4.0 changes files that only the install may write: clone that tag and run sudo ./deploy/install.sh there.",
    ]);
    expect(command.out).toEqual([]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("goes on to an older release without asking for its files", async () => {
    const at = host();
    unit(at.paths, "[Service]\n");
    github.publish("v0.0.9", "09".repeat(20), { [UNIT]: "[Service]\nNice=5\n" });

    const command = update(at, "v0.0.9");
    await command.following();

    expect(updateOf(at.paths)).toMatchObject({ tag: "v0.0.9", from: FROM, state: "running" });
    expect(github.asked).toEqual([`/repos/${REPO}/commits/tags/v0.0.9`]);
    await command.read({ ...updateOf(at.paths), step: "4", state: "checked" });
    expect(await command.code).toBe(0);
  });

  it("begins nothing when GitHub does not say what the release's files are", async () => {
    const at = host();
    github.answer(403, "/contents/");

    const command = update(at, TAG);

    expect(await command.code).toBe(1);
    expect(command.err).toEqual([
      `GitHub answered 403 to /repos/${REPO}/contents/${UNIT}?ref=${SHA}`,
    ]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("refuses on a host with a fault, before it asks GitHub anything", async () => {
    const at = host();
    const checks = () => [
      { passed: "The bus is there", failed: "The bus is gone", fault: undefined },
      { passed: "", failed: "The manager does not answer", fault: "exit 1" },
    ];

    const command = update(at, TAG, { host: soundHost({ installFiles: [UNIT], checks }) });
    // One that is not refused follows its update for good.
    await vi.waitFor(() => expect([...command.err, ...command.out]).not.toEqual([]));

    expect(command.err).toEqual([
      "An update cannot be made on this host: The manager does not answer: exit 1. Run the install again.",
    ]);
    expect(await command.code).toBe(1);
    expect(github.asked).toEqual([]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("says how it is used when it is given no tag", async () => {
    const at = host();
    const err: string[] = [];

    const code = await main(["update"], { root: at.paths.root, err: (line) => err.push(line) });

    expect(code).toBe(2);
    expect(err.join("\n")).toContain("bumbo update <tag>");
  });
});

describe("bumbo update, with an update under way", () => {
  it("follows the one to its own tag, whose supervisor it starts when that is not loaded", async () => {
    const at = host(earlier(TAG, { step: "3-copy" }));
    const before = bytes(at.paths);
    const checks = vi.fn(() => [{ passed: "", failed: "The bus is gone", fault: "" }]);

    const command = update(at, TAG, { host: soundHost({ installFiles: [UNIT], checks }) });
    await command.following();

    expect(checks).not.toHaveBeenCalled();
    expect(bytes(at.paths)).toBe(before);
    expect(github.asked).toEqual([]);
    expect(at.fake.unitsStarted).toEqual([{ tag: TAG, from: FROM }]);
    expect(command.out).toEqual(["step 3-copy", "the supervisor is started"]);

    await command.read(earlier(TAG, { step: "4", state: "checked" }));
    expect(await command.code).toBe(0);
  });

  it("leaves a loaded supervisor alone, though the service is not active", async () => {
    const at = host(earlier(TAG, { step: "3-start" }));
    at.fake.unitsLoaded.add(TAG);
    at.fake.serviceActive = false;
    const before = bytes(at.paths);

    const command = update(at, TAG);
    await command.following();

    expect(bytes(at.paths)).toBe(before);
    expect(made(at.fake)).toEqual(["unitLoaded"]);
    expect(command.out).toEqual(["step 3-start"]);

    await command.read(earlier(TAG, { step: "4", state: "checked" }));
    expect(await command.code).toBe(0);
    expect(at.fake.unitsStarted).toEqual([]);
  });

  it("refuses when it is to another tag, and changes nothing", async () => {
    const at = host(earlier("v0.2.0"));
    const before = bytes(at.paths);

    const command = update(at, TAG);

    expect(await command.code).toBe(1);
    expect(command.err).toEqual([
      "An update to v0.2.0 is running; wait for it or run bumbo update v0.2.0 to follow it.",
    ]);
    expect(command.out).toEqual([]);
    expect(bytes(at.paths)).toBe(before);
    expect(github.asked).toEqual([]);
    expect(made(at.fake)).toEqual([]);
  });

  it("begins anew over an update that has ended", async () => {
    const at = host(earlier(TAG, { step: "5-end", state: "failed", reason: "step 2: no" }));

    const command = update(at, TAG);
    await command.following();

    expect(updateOf(at.paths)).toMatchObject({
      tag: TAG,
      commit: SHA,
      step: "1",
      state: "running",
    });
    await command.read({ ...updateOf(at.paths), step: "4", state: "checked" });
    expect(await command.code).toBe(0);
  });
});

/**
 * Starts `bumbo update` with its own wait for the lock, which `holder` lets go two seconds after
 * the command has GitHub's answer: far longer than the command takes to reach the lock, and far
 * shorter than the half minute it waits there.
 */
async function updateAsHeld(at: { paths: Paths; fake: FakeHost }, holder: LockHolder) {
  const answer = github.hold();
  const command = update(at, TAG);
  await github.waiting();
  await holder.letGoAfter(2000);
  answer();
  return command;
}

describe("bumbo update and the update lock", () => {
  it("asks GitHub before it takes the lock", async () => {
    const at = host();
    const answer = github.hold();

    const command = update(at, TAG);
    await github.waiting();

    expect(lockFree(at.paths)).toBe(true);
    expect(existsSync(updateFile(at.paths))).toBe(false);

    answer();
    await command.following();
    await command.read({ ...updateOf(at.paths), step: "4", state: "checked" });
    expect(await command.code).toBe(0);
  });

  it("gives up on a lock held past its wait, and writes nothing", async () => {
    const at = host();
    await lockHolder(at.paths);

    const command = update(at, TAG, { lockWaitMs: 150 });

    expect(await command.code).toBe(1);
    expect(command.err).toEqual([`Another update is starting; run bumbo update ${TAG} again.`]);
    expect(command.out).toEqual([]);
    expect(existsSync(updateFile(at.paths))).toBe(false);
    expect(made(at.fake)).toEqual([]);
  });

  it("takes a lock whose holder died with it", async () => {
    const at = host();
    const holder = await lockHolder(at.paths);
    await holder.kill();

    const command = update(at, TAG, { lockWaitMs: 0 });
    await command.following();

    expect(updateOf(at.paths)).toMatchObject({ tag: TAG, commit: SHA, state: "running" });
    await command.read({ ...updateOf(at.paths), step: "4", state: "checked" });
    expect(await command.code).toBe(0);
  });

  it("waits for the lock, and follows the update to its tag that the holder began", async () => {
    const at = host();
    // Written as the lock goes, so only one that waited for the lock reads it.
    const began = earlier(TAG, { step: "1" });
    const holder = await lockHolder(at.paths, { thenWrites: began });

    const command = await updateAsHeld(at, holder);
    await command.following();
    await holder.ended;

    expect(bytes(at.paths)).toBe(written(began));
    expect(at.fake.unitsStarted).toEqual([{ tag: TAG, from: FROM }]);
    expect(command.out).toEqual(["step 1", "the supervisor is started"]);

    await command.read({ ...began, step: "4", state: "checked" });
    expect(await command.code).toBe(0);
  });

  it("waits for the lock, and refuses when its holder began an update to another tag", async () => {
    const at = host();
    const began = earlier("v0.2.0", { step: "1" });
    const holder = await lockHolder(at.paths, { thenWrites: began });

    const command = await updateAsHeld(at, holder);

    expect(await command.code).toBe(1);
    await holder.ended;
    expect(command.err).toEqual([
      "An update to v0.2.0 is running; wait for it or run bumbo update v0.2.0 to follow it.",
    ]);
    expect(bytes(at.paths)).toBe(written(began));
    expect(made(at.fake)).toEqual([]);
  });
});

describe("bumbo update, as the wrapper runs it", () => {
  const WRAPPER = fileURLToPath(new URL("../../bin/bumbo", import.meta.url));

  it("starts the supervisor unit through systemd, follows it to its end and exits 0", async () => {
    const { paths } = host(earlier(TAG));
    // Stand-ins for systemd's programs: no unit is loaded, and the one started checks the update.
    const dir = emptyDir();
    const program = (name: string, lines: string[]) => {
      writeFileSync(join(dir, name), ["#!/usr/bin/env bash", ...lines, ""].join("\n"));
      chmodSync(join(dir, name), 0o755);
    };
    const checked = join(dir, "checked.json");
    writeFileSync(checked, written(earlier(TAG, { step: "4", state: "checked" })));
    program("systemctl", [`echo "$*" >> "${dir}/systemctl.asked"`, "echo not-found"]);
    program("systemd-run", [
      `echo "$*" >> "${dir}/systemd-run.asked"`,
      `mv "${checked}" "${updateFile(paths)}"`,
    ]);

    const child = spawn(WRAPPER, ["update", TAG], {
      env: { PATH: `${dir}:${process.env.PATH}`, HOME: paths.root, BUMBO_NODE: process.execPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      err += chunk;
    });
    const [code] = await once(child, "close");

    expect(err).toBe("");
    expect(out.trimEnd().split("\n")).toEqual([
      "step 2",
      "the supervisor is started",
      "step 4",
      `the update to ${TAG} is made`,
    ]);
    expect(code).toBe(0);
    expect(readFileSync(join(dir, "systemctl.asked"), "utf8")).toBe(
      `--user show -p LoadState --value bumbo-update-${TAG}\n`,
    );
    expect(readFileSync(join(dir, "systemd-run.asked"), "utf8")).toBe(
      `--user --unit=bumbo-update-${TAG} --collect -p Restart=on-failure -p RestartSec=10 ${paths.releases}/${FROM}/bin/bumbo supervise ${TAG}\n`,
    );
  }, 30_000);
});
