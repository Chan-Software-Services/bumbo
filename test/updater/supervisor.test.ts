import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import type { Paths } from "../../src/cli/paths.ts";
import { writeUpdate } from "../../src/updater/update.ts";
import { emptyDir, git } from "../support/home.ts";
import {
  databaseOf,
  type FakeHost,
  FROM,
  fakeHost,
  freshTo,
  installed,
  Killed,
  links,
  made,
  type ReleaseRepo,
  releaseRepo,
  supervised,
  TAG,
  updateOf,
  writeSelfCheck,
} from "../support/updater.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** What the reason of an update says of a sleep of the host. */
const WORDS = "the host slept while the new release started";

let repo: ReleaseRepo;

/** The files of `app/state` whose names start with `bumbo-before-`. */
const copies = (paths: Paths) =>
  readdirSync(paths.state)
    .filter((name) => name.startsWith("bumbo-before-"))
    .sort();

/** What the copy of the database made before the update holds. */
function copied(paths: Paths): unknown[] {
  const database = new DatabaseSync(join(paths.state, `bumbo-before-${TAG}.db`), {
    readOnly: true,
  });
  try {
    return database.prepare("SELECT text FROM cards").all();
  } finally {
    database.close();
  }
}

/** Leaves the release directory of `TAG` as a clone of the tag `of`. */
function cloned(paths: Paths, of: string): string {
  const release = join(paths.releases, TAG);
  git(emptyDir(), "clone", "--quiet", "--depth", "1", "--branch", of, repo.url, release);
  writeFileSync(join(release, "left-by-an-earlier-start"), "");
  return release;
}

/** Leaves the release directory of `TAG` as the install writes one: the tag `of`, with no repository. */
function archived(paths: Paths, of: string): string {
  const release = join(paths.releases, TAG);
  const tar = join(emptyDir(), "release.tar");
  git(fileURLToPath(repo.url), "archive", "--output", tar, of);
  mkdirSync(release);
  execFileSync("tar", ["-xf", tar, "-C", release]);
  return release;
}

const versionOf = (release: string) =>
  JSON.parse(readFileSync(join(release, "package.json"), "utf8")).version;

const recorded = (paths: Paths) => readFileSync(join(paths.state, "update.json"), "utf8");

/** All that an update leaves on the disk, but what differs from one start to the next. */
function left(paths: Paths) {
  const { runs: _runs, attemptId: _attemptId, at: _at, ...update } = updateOf(paths);
  return {
    update,
    links: links(paths),
    releases: readdirSync(paths.releases).sort(),
    copies: copies(paths),
  };
}

/** The calls made of one port: what `attempts` was at each, and the fake clock's time. */
const callsOf = (fake: FakeHost, name: string) => fake.calls.filter((call) => call.name === name);

beforeEach(() => {
  repo = releaseRepo();
});

describe("an update whose every step passes", () => {
  it("switches current and previous, and ends checked", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);

    expect(await supervised(fake, paths)).toBe(0);

    expect(links(paths)).toEqual({ current: TAG, previous: FROM });
    expect(updateOf(paths)).toMatchObject({
      state: "checked",
      step: "4",
      previousBefore: "none",
      reason: null,
      runs: 1,
    });
    const release = join(paths.releases, TAG);
    expect(JSON.parse(readFileSync(join(release, "package.json"), "utf8")).version).toBe("0.3.0");
    expect(made(fake)).toEqual([
      "clone",
      "install",
      "opencode",
      "stop",
      "active",
      "copy",
      "active",
      "restart",
      "active",
    ]);
  });
});

describe("a tag that is not at the commit the update names", () => {
  it("fails at step 1, before any switch and with the service never stopped", async () => {
    const paths = installed({ ...freshTo(repo), commit: repo.commits["v0.2.0"] });
    const fake = fakeHost(paths, repo);

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      step: "5-end",
      db: "untouched",
      reason: `step 1: ${TAG} is at ${repo.commits[TAG]}, not at ${repo.commits["v0.2.0"]}`,
    });
    expect(links(paths)).toEqual({ current: FROM, previous: undefined });
    expect(existsSync(join(paths.releases, TAG))).toBe(false);
    expect(made(fake)).not.toContain("stop");
    expect(fake.serviceActive).toBe(true);
  });
});

describe("a step that fails", () => {
  const down = () => new Error("the network is down");

  it.each([
    ["clone", "1"],
    ["install", "2"],
  ])(
    "is tried again 30 seconds later, and a third %s that passes makes the update",
    async (port) => {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      fake.faults[port] = [down(), down()];

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({ state: "checked", reason: null });
      const tries = callsOf(fake, port);
      expect(tries.map((call) => call.attempts)).toEqual([0, 1, 2]);
      expect(tries.map((call) => call.at - (tries[0]?.at ?? 0))).toEqual([0, 30_000, 60_000]);
      expect(links(paths)).toEqual({ current: TAG, previous: FROM });
    },
  );

  it.each([
    ["clone", "1"],
    ["install", "2"],
  ])("three times ends the update failed: a %s names step %s", async (port, step) => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.faults[port] = [down(), down(), down(), down()];

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      step: "5-end",
      db: "untouched",
      reason: `step ${step}: the network is down`,
    });
    expect(callsOf(fake, port)).toHaveLength(3);
    expect(links(paths)).toEqual({ current: FROM, previous: undefined });
    expect(made(fake)).not.toContain("stop");
    expect(fake.serviceActive).toBe(true);
  });

  it("removes the half clone an earlier try left, and clones again", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const half = join(paths.releases, `${TAG}.partial`);
    mkdirSync(join(half, ".git"), { recursive: true });
    writeFileSync(join(half, "half-a-file"), "");

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("checked");
    expect(existsSync(half)).toBe(false);
    expect(existsSync(join(paths.releases, TAG, "half-a-file"))).toBe(false);
    expect(existsSync(join(paths.releases, TAG, "package.json"))).toBe(true);
  });

  it("removes the half clone its own failed try left, and clones again", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const half = join(paths.releases, `${TAG}.partial`);
    fake.faults.clone = [new Error("the network went away")];
    fake.when.clone = () => {
      if (callsOf(fake, "clone").length > 1) return;
      mkdirSync(join(half, ".git"), { recursive: true });
      writeFileSync(join(half, "half-a-file"), "");
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(callsOf(fake, "clone").map((call) => call.attempts)).toEqual([0, 1]);
    expect(updateOf(paths).state).toBe("checked");
    expect(existsSync(half)).toBe(false);
    expect(existsSync(join(paths.releases, TAG, "half-a-file"))).toBe(false);
    expect(versionOf(join(paths.releases, TAG))).toBe("0.3.0");
  });
});

describe("a disk with too little room", () => {
  it("fails the update at step 2, before anything is installed or the service is stopped", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const database = databaseOf(paths);
    writeFileSync(`${database}-wal`, Buffer.alloc(4096));
    // Room for two copies of the database and its `-wal`, and a GiB beside.
    const needed = 2 * (statSync(database).size + 4096) + 1024 ** 3;
    fake.free = needed - 1;

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      step: "5-end",
      db: "untouched",
      reason: `step 2: the disk has ${needed - 1} bytes free, and the update needs ${needed}`,
    });
    expect(links(paths)).toEqual({ current: FROM, previous: undefined });
    expect(made(fake)).not.toContain("install");
    expect(made(fake)).not.toContain("stop");
    expect(fake.serviceActive).toBe(true);
  });
});

describe("the self-check the supervisor waits for", () => {
  it("is the one of the start it made: an older passing one does not count", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    writeSelfCheck(paths, { attemptId: "attempt-0" });
    let started = 0;
    fake.engine = () => {
      started = fake.clock.monotonic();
      writeSelfCheck(paths, { attemptId: "another-start" });
      fake.clock.after(2 * MINUTE, async () => writeSelfCheck(paths));
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("checked");
    expect(updateOf(paths).attemptId).not.toBe("attempt-0");
    expect(fake.clock.monotonic() - started).toBeGreaterThanOrEqual(2 * MINUTE);
  });

  it("counts without the update's `updateId`, as a release before that field writes it", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.engine = () => writeSelfCheck(paths, { updateId: undefined });

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("checked");
  });

  it("counts whatever time it says it was written at", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.engine = () => writeSelfCheck(paths, { at: "2026-01-01T00:00:00.000Z" });

    expect(await supervised(fake, paths)).toBe(0);

    expect(fake.clock.now().toISOString().slice(0, 10)).toBe("2026-01-02");
    expect(updateOf(paths).state).toBe("checked");
  });

  it("comes from a restart, when something has started the service by then", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    // The old release's engine, started while the copy was made, writes no self-check.
    fake.when.copy = () => {
      fake.serviceActive = true;
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(made(fake).slice(-2)).toEqual(["restart", "active"]);
    expect(updateOf(paths).state).toBe("checked");
  });

  it("is waited for 8 minutes from step 4's own start, however long the steps before took", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    // Two failed tries, each 30 seconds before the next, in four of the steps: 4 minutes.
    const failing = () => [new Error("not yet"), new Error("not yet")];
    fake.faults = { clone: failing(), install: failing(), stop: failing(), copy: failing() };
    let started = 0;
    fake.engine = () => {
      started = fake.clock.monotonic();
      // The check's two turns may take 3 minutes each, and the engine starts before them.
      fake.clock.after(7 * MINUTE, async () => writeSelfCheck(paths));
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(started).toBe(4 * MINUTE);
    expect(updateOf(paths).state).toBe("checked");
  });
});

describe("a host that sleeps while the new release starts", () => {
  it("makes the update by a check that is written after an hour's sleep in step 4", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.engine = () => {
      fake.clock.after(2 * MINUTE, async () => {
        fake.clock.sleep(HOUR);
        fake.clock.after(5 * MINUTE, async () => writeSelfCheck(paths));
      });
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({ state: "checked", reason: null });
  });

  it.each([
    ["count a sleep", true],
    ["do not count a sleep", false],
  ])(
    "waits 8 awake minutes in all, over many sleeps, by timers that %s",
    async (_name, timersCount) => {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      // Awake for a minute at a time, with an hour's sleep after each, and no check.
      let slept = 0;
      let awakeFrom = 0;
      const shortWake = () =>
        fake.clock.after(MINUTE, async () => {
          fake.clock.sleep(HOUR, { timersCount });
          if (timersCount) slept += HOUR;
          shortWake();
        });
      fake.engine = () => {
        if (links(paths).current !== TAG) return;
        awakeFrom = fake.clock.monotonic();
        shortWake();
      };
      let waited = 0;
      fake.when.stop = () => {
        if (links(paths).current === TAG) waited = fake.clock.monotonic() - slept - awakeFrom;
      };

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths).reason).toBe(`step 4: no self-check was written; ${WORDS}`);
      // A second in which the host slept counts as one, however much of it the host was awake for.
      expect(waited).toBeGreaterThan(8 * MINUTE - 10_000);
      expect(waited).toBeLessThan(8 * MINUTE + 10_000);
    },
  );

  it("says so in update.json at once", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    let within: unknown;
    fake.engine = () => {
      fake.clock.after(2 * MINUTE, async () => {
        expect(updateOf(paths).reason).toBe(null);
        fake.clock.sleep(HOUR);
        fake.clock.after(2000, async () => {
          within = updateOf(paths);
          writeSelfCheck(paths);
        });
      });
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(within).toMatchObject({ step: "4", state: "running", reason: WORDS });
    expect(updateOf(paths).reason).toBe(null);
  });

  it.each([
    ["is not written", undefined, `step 4: no self-check was written; ${WORDS}`, false],
    [
      "failed for the model alone",
      { model: false, probe: "skipped", detail: "no model answers" },
      `step 4: the self-check failed: no model answers; ${WORDS}`,
      true,
    ],
    [
      "has a probe that failed",
      { probe: "fail", detail: "the probe got no reply" },
      "step 4: the self-check failed: the probe got no reply",
      false,
    ],
  ])("rolls the update back when the check %s", async (_name, check, reason, modelOnly) => {
    for (const killed of [false, true]) {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      fake.engine = () => {
        if (links(paths).current !== TAG) return;
        fake.clock.after(2 * MINUTE, async () => {
          fake.clock.sleep(HOUR);
          if (check) fake.clock.after(MINUTE, async () => writeSelfCheck(paths, check));
        });
      };
      if (killed) {
        // The supervisor is ended by the look that finds the sleep over, before any failure.
        fake.killAt = (logged) => logged === WORDS;
        await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
        fake.killAt = undefined;
        expect(updateOf(paths)).toMatchObject({ step: "4", state: "running", reason: WORDS });
      }

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({ state: "failed", reason, modelOnly, db: "restored" });
      expect(links(paths).current).toBe(FROM);
    }
  });

  it("says so when 3-start fails with a sleep in one of its tries, or passes and step 4 fails", async () => {
    for (const [faults, reason] of [
      [["hang", new Error("refused"), new Error("refused")], `step 3-start: refused; ${WORDS}`],
      [["hang"], `step 4: no self-check was written; ${WORDS}`],
    ] as const) {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      fake.engine = () => {};
      fake.faults.restart = [...faults];
      let tries = 0;
      fake.when.restart = () => {
        if (tries++ === 0) fake.clock.after(MINUTE, async () => fake.clock.sleep(HOUR));
      };

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({ state: "failed", reason, db: "restored" });
    }
  });

  it("counts the start of the service in step 4 for no more than its 4 minutes", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.killAt = (logged) => logged.startsWith("step 4, waiting");
    await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
    fake.killAt = undefined;
    rmSync(join(paths.state, `selfcheck-${TAG}.json`));
    fake.serviceActive = false;
    fake.faults.start = ["hang"];
    fake.when.start = () => {
      fake.when = {};
      fake.clock.after(MINUTE, async () => {
        fake.clock.sleep(HOUR);
        // Its own restart brings the service up, whose check takes most of what is left.
        fake.clock.after(3 * MINUTE, async () => writeSelfCheck(paths));
      });
    };
    expect(await supervised(fake, paths)).toBe(0);

    expect(fake.logs).toContain(WORDS);
    expect(updateOf(paths)).toMatchObject({ state: "checked", reason: null });
  });

  it("says so once when the supervisor then kept stopping", async () => {
    for (const step of ["3-start", "4"] as const) {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      fake.killAt = (logged) => logged.startsWith("step 4, waiting");
      await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
      fake.killAt = undefined;
      writeUpdate(paths.state, { ...updateOf(paths), step, reason: WORDS, runs: 5 });

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({
        state: "failed",
        reason: `step ${step}: the supervisor kept stopping; ${WORDS}`,
      });
    }
  });

  it("leaves the words out for a probe that failed, though no wait of step 4 read its check", async () => {
    for (const step of ["3-start", "4"] as const) {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      fake.engine = () => writeSelfCheck(paths, { probe: "fail" });
      fake.killAt = (logged) => logged.startsWith("step 4, waiting");
      await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
      fake.killAt = undefined;
      writeUpdate(paths.state, { ...updateOf(paths), step, reason: WORDS, runs: 5 });

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({
        state: "failed",
        reason: `step ${step}: the supervisor kept stopping`,
        modelOnly: false,
      });
    }
  });
});

describe("a try that never returns", () => {
  it.each([
    ["clone", 10],
    ["install", 15],
    ["opencode", 10],
    ["stop", 2],
    ["copy", 15],
    ["restart", 2],
  ])(
    "is a %s stopped at %i minutes, a failed try after which the step is tried again",
    async (port, minutes) => {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      fake.faults[port] = ["hang"];

      expect(await supervised(fake, paths)).toBe(0);

      const [first, second] = callsOf(fake, port);
      expect(fake.stopped).toEqual([{ name: port, at: (first?.at ?? 0) + minutes * MINUTE }]);
      expect(second).toMatchObject({
        attempts: 1,
        at: (first?.at ?? 0) + minutes * MINUTE + 30_000,
      });
      expect(updateOf(paths).state).toBe("checked");
    },
  );

  it("ends the update failed once three clones were stopped at their 10 minutes", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.faults.clone = ["hang", "hang", "hang"];

    expect(await supervised(fake, paths)).toBe(0);

    expect(fake.stopped.map((stop) => stop.at)).toEqual([
      10 * MINUTE,
      20 * MINUTE + 30_000,
      30 * MINUTE + 60_000,
    ]);
    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      step: "5-end",
      reason: "step 1: the clone took longer than 10 minutes",
    });
    expect(links(paths)).toEqual({ current: FROM, previous: undefined });
  });
});

describe("the copy of the database made before the switch", () => {
  it("is whole in its one file", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);

    expect(await supervised(fake, paths)).toBe(0);

    expect(copies(paths)).toEqual([`bumbo-before-${TAG}.db`]);
    expect(copied(paths)).toEqual([{ text: "before the update" }]);
  });

  it("is made again from nothing when a try left half of one", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const half = join(paths.state, `bumbo-before-${TAG}.db.partial`);
    for (const suffix of ["", "-wal", "-shm"]) writeFileSync(half + suffix, "half a copy");

    expect(await supervised(fake, paths)).toBe(0);

    expect(callsOf(fake, "copy")).toHaveLength(1);
    expect(copies(paths)).toEqual([`bumbo-before-${TAG}.db`]);
    expect(copied(paths)).toEqual([{ text: "before the update" }]);
  });

  it("is made again from nothing when its own failed try left half of one", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const half = join(paths.state, `bumbo-before-${TAG}.db.partial`);
    fake.faults.copy = [new Error("the disk is full")];
    fake.when.copy = () => {
      if (callsOf(fake, "copy").length > 1) return;
      for (const suffix of ["", "-wal", "-shm"]) writeFileSync(half + suffix, "half a copy");
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(callsOf(fake, "copy").map((call) => call.attempts)).toEqual([0, 1]);
    expect(copies(paths)).toEqual([`bumbo-before-${TAG}.db`]);
    expect(copied(paths)).toEqual([{ text: "before the update" }]);
    expect(updateOf(paths).state).toBe("checked");
  });

  it("is a failed try when its checkpoint is busy", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.busy = [1];

    expect(await supervised(fake, paths)).toBe(0);

    expect(callsOf(fake, "copy").map((call) => call.attempts)).toEqual([0, 1]);
    expect(copies(paths)).toEqual([`bumbo-before-${TAG}.db`]);
    expect(copied(paths)).toEqual([{ text: "before the update" }]);
    expect(updateOf(paths).state).toBe("checked");
  });

  it("is kept with the one made before it, and the older ones are deleted", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    // By the time each was made, not by its name.
    const older = { "v0.9.0": "2025-01-01", "v0.0.2": "2025-03-01", "v0.0.1": "2025-02-01" };
    for (const [tag, day] of Object.entries(older)) {
      const file = join(paths.state, `bumbo-before-${tag}.db`);
      writeFileSync(file, "");
      utimesSync(file, new Date(day), new Date(day));
    }

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("checked");
    expect(copies(paths)).toEqual(["bumbo-before-v0.0.2.db", `bumbo-before-${TAG}.db`]);
  });
});

describe("the tag the supervisor is started for", () => {
  it("only guards: on an update to another tag, nothing changes", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const before = readFileSync(join(paths.state, "update.json"), "utf8");

    expect(await supervised(fake, paths, "v0.2.0")).toBe(0);

    expect(readFileSync(join(paths.state, "update.json"), "utf8")).toBe(before);
    expect(made(fake)).toEqual([]);
    expect(links(paths)).toEqual({ current: FROM, previous: undefined });
  });
});

describe("a release directory an earlier start left", () => {
  it("is used as it is when it is at the update's commit", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const release = cloned(paths, TAG);

    expect(await supervised(fake, paths)).toBe(0);

    expect(made(fake)).not.toContain("clone");
    expect(existsSync(join(release, "left-by-an-earlier-start"))).toBe(true);
    expect(updateOf(paths).state).toBe("checked");
  });

  it("is removed and cloned again when it is at another commit", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const release = cloned(paths, "v0.2.0");

    expect(await supervised(fake, paths)).toBe(0);

    expect(callsOf(fake, "clone")).toHaveLength(1);
    expect(versionOf(release)).toBe("0.3.0");
    expect(existsSync(join(release, "left-by-an-earlier-start"))).toBe(false);
    expect(updateOf(paths).state).toBe("checked");
  });

  it("fails the update at once when it is the previous release, at another commit", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const release = cloned(paths, "v0.2.0");
    symlinkSync(release, paths.previous);

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      step: "5-end",
      db: "untouched",
      reason: `step 1: releases/${TAG} is the previous release at another commit`,
    });
    expect(made(fake)).toEqual(["active"]);
    expect(fake.clock.monotonic()).toBeLessThan(30_000);
    expect(versionOf(release)).toBe("0.2.0");
    expect(links(paths)).toEqual({ current: FROM, previous: TAG });
  });

  it("is used as it is when it is the previous release and the install put it in", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const release = archived(paths, TAG);
    symlinkSync(release, paths.previous);

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({ state: "checked", reason: null });
    expect(made(fake)).not.toContain("clone");
    expect(links(paths)).toEqual({ current: TAG, previous: FROM });
  });

  it.each([
    ["is at another commit", "v0.2.0", () => {}],
    [
      "does not name its commit",
      TAG,
      (file: string) => writeFileSync(file, 'const ARCHIVED = "$Format:%h$";\n'),
    ],
    ["names an empty commit", TAG, (file: string) => writeFileSync(file, 'const ARCHIVED = "";\n')],
    ["has no file that names it", TAG, (file: string) => rmSync(file)],
  ])(
    "fails the update at once when the previous release the install put in %s",
    async (_, of, change) => {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      const release = archived(paths, of);
      change(join(release, "src/engine/release.ts"));
      symlinkSync(release, paths.previous);

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({
        state: "failed",
        db: "untouched",
        reason: `step 1: releases/${TAG} is the previous release at another commit`,
      });
      expect(made(fake)).toEqual(["active"]);
      expect(links(paths)).toEqual({ current: FROM, previous: TAG });
    },
  );

  it("fails the update at once when it is the current release, at another commit", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const release = cloned(paths, "v0.2.0");
    rmSync(paths.current);
    symlinkSync(release, paths.current);

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      step: "5-end",
      db: "untouched",
      // The link is left at the release it named: what the rollback has not undone is said.
      reason: `step 1: releases/${TAG} is the current release at another commit; rollback incomplete: current`,
    });
    expect(made(fake)).toEqual(["active"]);
    expect(fake.clock.monotonic()).toBeLessThan(30_000);
    expect(versionOf(release)).toBe("0.2.0");
    expect(links(paths)).toEqual({ current: TAG, previous: undefined });
  });
});

describe("an update that is made", () => {
  it("leaves only the release directories that current and previous name", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    mkdirSync(join(paths.releases, "v0.0.5/bin"), { recursive: true });
    mkdirSync(join(paths.releases, "v0.2.0.partial"));

    expect(await supervised(fake, paths)).toBe(0);

    expect(readdirSync(paths.releases).sort()).toEqual([FROM, TAG]);
  });

  it("is made all the same when an old release cannot be deleted", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    const stuck = join(paths.releases, "v0.0.5");
    mkdirSync(join(stuck, "bin"), { recursive: true });
    chmodSync(stuck, 0o500);
    try {
      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths).state).toBe("checked");
      expect(existsSync(join(stuck, "bin"))).toBe(true);
      expect(fake.logs.join("\n")).toContain(`${stuck} was not deleted`);
    } finally {
      chmodSync(stuck, 0o700);
    }
  });
});

describe("an update that skips the model's check", () => {
  const skipping = (change: Record<string, unknown>) => {
    const paths = installed({ ...freshTo(repo), skipModelCheck: true });
    const fake = fakeHost(paths, repo);
    fake.engine = () => writeSelfCheck(paths, change);
    return { paths, fake };
  };

  it("is made by a self-check whose door is open and whose probe was skipped", async () => {
    const { paths, fake } = skipping({ model: false, probe: "skipped" });

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("checked");
  });

  it("is not made by a self-check whose probe failed", async () => {
    const { paths, fake } = skipping({ model: false, probe: "fail", detail: "the model said no" });

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      reason: "step 4: the self-check failed: the model said no",
    });
  });

  it("is asked for: without it, a self-check with no model does not make the update", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.engine = () => writeSelfCheck(paths, { model: false, probe: "skipped" });

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("failed");
  });
});

describe("a supervisor started on an update that has its outcome", () => {
  it.each(["checked", "failed"] as const)(
    "starts the service a %s one left stopped, and changes nothing",
    async (state) => {
      const paths = installed({
        ...freshTo(repo),
        state,
        step: state === "checked" ? "4" : "5-end",
      });
      const fake = fakeHost(paths, repo);
      fake.serviceActive = false;
      const before = recorded(paths);

      expect(await supervised(fake, paths)).toBe(0);

      expect(made(fake)).toEqual(["active", "start"]);
      expect(fake.serviceActive).toBe(true);
      expect(recorded(paths)).toBe(before);
    },
  );

  it.each(["checked", "failed"] as const)(
    "leaves a %s one as it is, however often it is started",
    async (state) => {
      const paths = installed({
        ...freshTo(repo),
        state,
        step: state === "checked" ? "4" : "5-end",
      });
      const fake = fakeHost(paths, repo);
      const before = recorded(paths);

      for (let start = 0; start < 6; start++) expect(await supervised(fake, paths)).toBe(0);

      expect(made(fake)).toEqual(Array(6).fill("active"));
      expect(recorded(paths)).toBe(before);
      expect(links(paths)).toEqual({ current: FROM, previous: undefined });
    },
  );

  it("exits 0 even when the service does not start", async () => {
    const paths = installed({ ...freshTo(repo), state: "checked", step: "4" });
    const fake = fakeHost(paths, repo);
    fake.serviceActive = false;
    fake.faults.start = [new Error("systemd is away")];

    expect(await supervised(fake, paths)).toBe(0);

    expect(fake.logs.join("\n")).toContain("systemd is away");
  });
});

describe("an update that fails before the service is stopped", () => {
  it("ends with the service started, when it was not running", async () => {
    const paths = installed({ ...freshTo(repo), commit: repo.commits["v0.2.0"] });
    const fake = fakeHost(paths, repo);
    fake.serviceActive = false;

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("failed");
    expect(made(fake).slice(-2)).toEqual(["active", "start"]);
    expect(fake.serviceActive).toBe(true);
  });

  it("exits 0 with failed written, even when the service does not start", async () => {
    const paths = installed({ ...freshTo(repo), commit: repo.commits["v0.2.0"] });
    const fake = fakeHost(paths, repo);
    fake.serviceActive = false;
    fake.faults.start = [new Error("systemd is away")];

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths).state).toBe("failed");
    expect(fake.logs.join("\n")).toContain("systemd is away");
  });
});

describe("a supervisor that kept stopping", () => {
  it.each(["1", "2", "3-stop"] as const)(
    "fails step %s on its sixth start, with no try of it",
    async (step) => {
      const paths = installed({ ...freshTo(repo), step, runs: 5 });
      const fake = fakeHost(paths, repo);

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({
        state: "failed",
        step: "5-end",
        db: "untouched",
        reason: `step ${step}: the supervisor kept stopping`,
        runs: 6,
      });
      expect(made(fake)).toEqual(["active"]);
      expect(links(paths)).toEqual({ current: FROM, previous: undefined });
    },
  );

  it("still tries the step on its fifth start", async () => {
    const paths = installed({ ...freshTo(repo), runs: 4 });
    const fake = fakeHost(paths, repo);

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({ state: "checked", runs: 5 });
  });

  it("only ends an update that was at its end already", async () => {
    const reason = "step 2: npm ci exited 1";
    const paths = installed({ ...freshTo(repo), step: "5-end", reason, db: "untouched", runs: 8 });
    const fake = fakeHost(paths, repo);
    fake.serviceActive = false;

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({ state: "failed", step: "5-end", reason, runs: 9 });
    expect(made(fake)).toEqual(["active", "start"]);
  });
});

describe("a supervisor that is killed and started again", () => {
  const unbroken = async () => {
    const paths = installed(freshTo(repo));
    await supervised(fakeHost(paths, repo), paths);
    return left(paths);
  };

  it.each([
    "step 1, try 1",
    "step 1 is made",
    "step 2, try 1",
    "step 2 is made",
    "step 3-stop, try 1",
    "step 3-stop is made",
    "step 3-copy, try 1",
    "step 3-copy is made",
    "step 3-switch, try 1",
    "step 3-switch is made",
    "step 3-start, try 1",
    "step 3-start is made",
    "step 4, waiting for the self-check",
    "the self-check passed",
  ])("at '%s', ends as an unbroken run does", async (line) => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.killAt = (logged) => logged.startsWith(line);
    await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
    expect(updateOf(paths).state).toBe("running");
    fake.killAt = undefined;

    expect(await supervised(fake, paths)).toBe(0);

    expect(left(paths)).toEqual(await unbroken());
    expect(updateOf(paths).runs).toBe(2);
    expect(copied(paths)).toEqual([{ text: "before the update" }]);
    expect(fake.serviceActive).toBe(true);
  });

  it.each([
    ["3-stop", ["stop", "active", "copy", "active", "restart", "active"]],
    ["3-copy", ["active", "stop", "copy", "active", "restart", "active"]],
    ["3-switch", ["active", "stop", "restart", "active"]],
  ])(
    "stops a service that a restart of the host brought back at %s, and goes on from there",
    async (step, calls) => {
      const paths = installed(freshTo(repo));
      const fake = fakeHost(paths, repo);
      fake.killAt = (logged) => logged.startsWith(`step ${step}, try 1`);
      await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
      fake.killAt = undefined;
      fake.serviceActive = true;
      fake.calls = [];

      expect(await supervised(fake, paths)).toBe(0);

      expect(made(fake)).toEqual(calls);
      expect(left(paths)).toEqual(await unbroken());
    },
  );

  it("finishes a switch that was half made", async () => {
    const paths = installed({ ...freshTo(repo), step: "3-switch", previousBefore: "none" });
    const fake = fakeHost(paths, repo);
    cloned(paths, TAG);
    symlinkSync(join(paths.releases, FROM), paths.previous);
    symlinkSync(join(paths.releases, TAG), `${paths.current}.new`);

    expect(await supervised(fake, paths)).toBe(0);

    expect(links(paths)).toEqual({ current: TAG, previous: FROM });
    expect(existsSync(`${paths.current}.new`)).toBe(false);
    expect(updateOf(paths)).toMatchObject({ state: "checked", previousBefore: "none" });
  });

  it("starts a service that does not run while it waits for the self-check", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    fake.killAt = (logged) => logged.startsWith("step 4, waiting");
    await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
    fake.killAt = undefined;
    // The engine went down before it wrote its self-check.
    fake.serviceActive = false;
    rmSync(join(paths.state, `selfcheck-${TAG}.json`));
    const { attemptId } = updateOf(paths);
    fake.calls = [];

    expect(await supervised(fake, paths)).toBe(0);

    expect(made(fake)).toEqual(["active", "start"]);
    expect(updateOf(paths)).toMatchObject({ state: "checked", attemptId });
  });
});

describe("the release that was previous before the update", () => {
  it("is recorded when the switch is named, and stays so once previous is the old release", async () => {
    const paths = installed(freshTo(repo));
    const fake = fakeHost(paths, repo);
    mkdirSync(join(paths.releases, "v0.0.9"));
    symlinkSync(join(paths.releases, "v0.0.9"), paths.previous);
    fake.killAt = (logged) => logged.startsWith("step 3-switch is made");
    await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
    fake.killAt = undefined;
    expect(links(paths)).toEqual({ current: TAG, previous: FROM });

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({ state: "checked", previousBefore: "v0.0.9" });
  });
});
