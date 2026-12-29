import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Paths } from "../../src/cli/paths.ts";
import { readWindow } from "../../src/store/restored.ts";
import { STEPS, writeUpdate } from "../../src/updater/update.ts";
import { emptyDir } from "../support/home.ts";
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

let repo: ReleaseRepo;

const BEFORE = "before the update";
const NEWER = "by the new release";

/**
 * What `bumbo.db` holds: its cards and its restore marker, once it is seen to be whole. It is read
 * in a copy of its files, so that a look moves nothing out of the `-wal`.
 */
function database(paths: Paths): { cards: string[]; marker?: string } {
  const copy = join(emptyDir(), "bumbo.db");
  for (const suffix of ["", "-wal"]) {
    if (existsSync(databaseOf(paths) + suffix))
      copyFileSync(databaseOf(paths) + suffix, copy + suffix);
  }
  const opened = new DatabaseSync(copy);
  try {
    expect(opened.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    const cards = opened.prepare("SELECT text FROM cards").all();
    const marker = opened.prepare("SELECT value FROM meta WHERE key = 'restore_marker'").get();
    return {
      cards: cards.map((card) => String(card.text)),
      ...(marker ? { marker: String(marker.value) } : {}),
    };
  } finally {
    opened.close();
  }
}

/**
 * Writes a card as the new release does and leaves it as a killed engine would: in the `-wal`
 * alone, the database's one file knowing nothing of it.
 */
function writeNewer(paths: Paths): void {
  const file = databaseOf(paths);
  const opened = new DatabaseSync(file);
  opened.exec("PRAGMA wal_autocheckpoint = 0");
  opened.prepare("INSERT INTO cards VALUES (?)").run(NEWER);
  const [main, wal] = [readFileSync(file), readFileSync(`${file}-wal`)];
  // The close moves the card into the one file, so both files are put back as they were.
  opened.close();
  writeFileSync(file, main);
  writeFileSync(`${file}-wal`, wal);
}

/** A host whose new release writes a card, and then the self-check `check`, or none. */
function hostOf(paths: Paths, check?: Record<string, unknown>): FakeHost {
  const fake = fakeHost(paths, repo);
  fake.engine = () => {
    if (links(paths).current !== TAG) return;
    writeNewer(paths);
    if (check) writeSelfCheck(paths, check);
  };
  return fake;
}

const down = () => new Error("the network is down");
const everyTry = () => [down(), down(), down()];

/** The directories a test has sealed, which are opened again once it ends. */
let sealed: string[] = [];

/** Seals a directory: nothing can be made, renamed or removed in it. */
function seal(dir: string): void {
  chmodSync(dir, 0o500);
  sealed.push(dir);
}

/** Has `work` done once, when the supervisor logs a line that starts with `line`. */
function at(fake: FakeHost, line: string, work: () => void): void {
  let done = false;
  fake.heard = (logged) => {
    if (done || !logged.startsWith(line)) return;
    done = true;
    work();
  };
}

/** Starts the supervisor, which is killed when it logs a line that starts with `line`. */
async function killedAt(fake: FakeHost, paths: Paths, line: string): Promise<void> {
  fake.killAt = (logged) => logged.startsWith(line);
  await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
  fake.killAt = undefined;
}

/** Makes the next start of the supervisor a late one. */
function makeLate(paths: Paths): void {
  writeUpdate(paths.state, { ...updateOf(paths), runs: 5 });
}

const bytes = (paths: Paths) => readFileSync(databaseOf(paths));
const store = (paths: Paths) => dirname(databaseOf(paths));

/** How each step is made to fail its every try, from its first try on. */
const FAILING: Record<string, (fake: FakeHost, paths: Paths) => void> = {
  "1": (fake) => {
    fake.faults.clone = everyTry();
  },
  "3-stop": (fake) => {
    fake.faults.stop = everyTry();
  },
  "3-copy": (fake) => {
    fake.faults.copy = everyTry();
  },
  "3-start": (fake) => {
    fake.faults.restart = everyTry();
  },
  "5-stop": (fake) => {
    fake.outlives = ["stop", "kill"];
  },
  "5-copy": (fake) => {
    fake.faults.copy = everyTry();
  },
  "5-checkpoint": (fake) => {
    fake.busy = [1, 1, 1];
  },
  "5-clear": (_fake, paths) => {
    writeFileSync(`${databaseOf(paths)}-wal`, "");
    seal(store(paths));
  },
  "5-swap": (_fake, paths) => seal(store(paths)),
  "5-link": (_fake, paths) => seal(dirname(paths.current)),
};

/** A host on which `step` fails its every try. */
function failingAt(paths: Paths, step: string, check?: Record<string, unknown>): FakeHost {
  const fake = hostOf(paths, check);
  at(fake, `step ${step}, try 1`, () => FAILING[step]?.(fake, paths));
  return fake;
}

/** What an update leaves, but what differs from one start of the supervisor to the next. */
function outcome(paths: Paths) {
  const { runs: _runs, attemptId, at: _at, ...update } = updateOf(paths);
  const { cards, marker } = database(paths);
  return { update, links: links(paths), cards, marked: marker === attemptId };
}

/** What the update leaves when nothing kills its supervisor. */
async function unbroken(step?: string): Promise<ReturnType<typeof outcome>> {
  const paths = installed(freshTo(repo));
  await supervised(step ? failingAt(paths, step) : hostOf(paths), paths);
  return outcome(paths);
}

/** The rollback's sub-steps before `5-end`. */
const SUB_STEPS = ["5-stop", "5-copy", "5-checkpoint", "5-clear", "5-swap", "5-link"];

beforeEach(() => {
  repo = releaseRepo();
  sealed = [];
});

afterEach(() => {
  for (const dir of sealed) chmodSync(dir, 0o700);
});

describe("an update whose self-check does not pass", () => {
  it.each([
    ["is not written within the wait", undefined, "step 4: no self-check was written"],
    [
      "finds no model",
      { model: false, probe: "skipped", detail: "no model answers" },
      "step 4: the self-check failed: no model answers",
    ],
    [
      "has a probe that failed",
      { probe: "fail", detail: "the probe got no reply" },
      "step 4: the self-check failed: the probe got no reply",
    ],
  ])("is rolled back when it %s", async (_name, check, reason) => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths, check);
    let atTheStart: unknown;
    fake.when.start = () => {
      atTheStart = updateOf(paths);
    };

    expect(await supervised(fake, paths)).toBe(0);

    const update = updateOf(paths);
    expect(update).toMatchObject({ state: "failed", reason, db: "restored", stop: null });
    expect(atTheStart).toEqual(update);
    expect(database(paths)).toEqual({ cards: [BEFORE], marker: update.attemptId });
    expect(links(paths).current).toBe(FROM);
    expect(fake.serviceActive).toBe(true);
  });
});

describe("an update whose step from 3-stop to 3-start fails every time", () => {
  it.each([
    ["3-stop", "stop"],
    ["3-copy", "copy"],
  ])("leaves the database untouched and the old release running, at %s", async (step, port) => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    const before = bytes(paths);
    fake.faults[port] = everyTry();

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      reason: `step ${step}: the network is down`,
      db: "untouched",
    });
    expect(bytes(paths)).toEqual(before);
    expect(database(paths)).toEqual({ cards: [BEFORE] });
    expect(links(paths).current).toBe(FROM);
    expect(fake.serviceActive).toBe(true);
  });

  it("leaves the database untouched and the old release running, at 3-switch", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    const before = bytes(paths);
    at(fake, "step 3-switch, try 1", () => seal(dirname(paths.current)));

    expect(await supervised(fake, paths)).toBe(0);

    const update = updateOf(paths);
    expect(update).toMatchObject({ state: "failed", db: "untouched" });
    expect(update.reason).toMatch(/^step 3-switch: EACCES[^;]*$/);
    expect(bytes(paths)).toEqual(before);
    expect(links(paths)).toEqual({ current: FROM });
    expect(fake.serviceActive).toBe(true);
  });

  it("puts the saved database back and runs the old release, at 3-start", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    fake.faults.restart = everyTry();

    expect(await supervised(fake, paths)).toBe(0);

    const update = updateOf(paths);
    expect(update).toMatchObject({
      state: "failed",
      reason: "step 3-start: the network is down",
      db: "restored",
    });
    expect(database(paths)).toEqual({ cards: [BEFORE], marker: update.attemptId });
    expect(links(paths).current).toBe(FROM);
    expect(fake.serviceActive).toBe(true);
  });
});

describe("a late start", () => {
  it("stops the new release that a restart of the host brought up, before the links go back", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    const before = bytes(paths);
    await killedAt(fake, paths, "step 3-switch is made");
    makeLate(paths);
    fake.serviceActive = true;
    fake.calls = [];
    let atTheStop: unknown;
    fake.when.stop = () => {
      atTheStop = links(paths).current;
    };

    expect(await supervised(fake, paths)).toBe(0);

    expect(atTheStop).toBe(TAG);
    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      reason: "step 3-switch: the supervisor kept stopping",
      db: "untouched",
    });
    expect(made(fake)).not.toContain("restart");
    expect(bytes(paths)).toEqual(before);
    expect(links(paths).current).toBe(FROM);
    expect(fake.serviceActive).toBe(true);
  });

  it.each([
    ["1", "step 1, try 1", ["clone"]],
    ["2", "step 2, try 1", ["install", "opencode"]],
    ["3-stop", "step 3-stop, try 1", ["stop"]],
    ["3-copy", "step 3-copy, try 1", ["copy"]],
    ["3-switch", "step 3-switch, try 1", ["restart"]],
    ["3-start", "step 3-start, try 1", ["restart"]],
    ["4", "step 4, waiting", ["restart"]],
  ])("at step %s ends the update with no try of it", async (step, line, ports) => {
    const fresh = freshTo(repo);
    const paths = installed(fresh);
    const fake = hostOf(paths);
    await killedAt(fake, paths, line);
    makeLate(paths);
    fake.calls = [];
    fake.logs = [];
    const started = fake.clock.monotonic();

    expect(await supervised(fake, paths)).toBe(0);

    const update = updateOf(paths);
    expect(update).toMatchObject({
      state: "failed",
      reason: `step ${step}: the supervisor kept stopping`,
    });
    expect(fake.logs.filter((logged) => logged.startsWith(`step ${step}`))).toEqual([]);
    for (const port of ports) expect(made(fake)).not.toContain(port);
    expect(fake.clock.monotonic() - started).toBeLessThan(60_000);
    expect(database(paths).cards).toEqual([BEFORE]);
    if (update.db === "restored") expect(database(paths).marker).toBe(update.attemptId);
    // A rollback that no `3-start` came before has the marker the update began with, never none.
    if (step === "3-start") expect(update.attemptId).toBe(fresh.attemptId);
    expect(update.db).toBe(step === "3-start" || step === "4" ? "restored" : "untouched");
    expect(links(paths).current).toBe(FROM);
    expect(fake.serviceActive).toBe(true);
  });
});

describe("a rollback whose sub-step fails every time", () => {
  it.each(["5-copy", "5-checkpoint", "5-clear", "5-swap"])(
    "keeps the newer database and runs the old release, at %s",
    async (step) => {
      const paths = installed(freshTo(repo));
      const fake = failingAt(paths, step);

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({
        state: "failed",
        reason: "step 4: no self-check was written; rollback incomplete: database",
        db: "kept",
        stop: null,
      });
      expect(database(paths)).toEqual({ cards: [BEFORE, NEWER] });
      expect(links(paths).current).toBe(FROM);
      expect(fake.serviceActive).toBe(true);
      expect(made(fake).at(-1)).toBe("start");
    },
  );

  it("makes nothing of 5-clear after a 5-checkpoint that was busy", async () => {
    const paths = installed(freshTo(repo));
    const fake = failingAt(paths, "5-checkpoint");

    await supervised(fake, paths);

    const steps = fake.logs.filter((logged) => logged.startsWith("step 5-"));
    expect(steps.filter((logged) => /^step 5-(clear|swap)/.test(logged))).toEqual([]);
    expect(steps.filter((logged) => logged.startsWith("step 5-checkpoint, try"))).toHaveLength(3);
  });

  it("says that current is not put back, at 5-link", async () => {
    const paths = installed(freshTo(repo));
    const fake = failingAt(paths, "5-link");
    let atTheStart: unknown;
    fake.when.start = () => {
      atTheStart = database(paths);
    };

    expect(await supervised(fake, paths)).toBe(0);

    const update = updateOf(paths);
    expect(update).toMatchObject({
      state: "failed",
      reason: "step 4: no self-check was written; rollback incomplete: current",
      db: "restored",
    });
    expect(atTheStart).toEqual({ cards: [BEFORE], marker: update.attemptId });
    expect(links(paths).current).toBe(TAG);
    expect(fake.serviceActive).toBe(true);
  });

  it("touches neither the database nor current when the service outlives 5-stop", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    let before: unknown;
    at(fake, "step 5-stop, try 1", () => {
      fake.outlives = ["stop", "kill"];
      before = [bytes(paths), readFileSync(`${databaseOf(paths)}-wal`)];
    });

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      reason: "step 4: no self-check was written; rollback incomplete: stop, database, current",
      stop: "failed",
      db: "kept",
    });
    expect([bytes(paths), readFileSync(`${databaseOf(paths)}-wal`)]).toEqual(before);
    expect(links(paths).current).toBe(TAG);
    expect(made(fake).filter((name) => name === "kill")).toHaveLength(3);
    expect(made(fake)).not.toContain("start");
    expect(fake.serviceActive).toBe(true);
  });
});

describe("a copy of the database on a full disk", () => {
  /** What a write gets when no room is left. */
  const full = () =>
    Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

  it.each([
    [
      "3-copy",
      `bumbo-before-${TAG}.db.partial`,
      "step 3-copy: ENOSPC: no space left on device, write",
    ],
    [
      "5-copy",
      "bumbo.db.restore.partial",
      "step 4: no self-check was written; rollback incomplete: database",
    ],
  ])(
    "leaves nothing of a try once it failed, and records each one, at %s",
    async (step, name, reason) => {
      const paths = installed(freshTo(repo));
      const fake = hostOf(paths);
      const half = join(paths.state, name);
      const left: string[] = [];
      const recorded: number[] = [];
      fake.heard = (line) => {
        if (line === `step ${step}, try 1`) {
          fake.faults.copy = [full(), full(), full()];
          // Each try fails once half of its copy is written.
          fake.when.copy = () => {
            for (const suffix of ["", "-wal", "-shm"]) writeFileSync(half + suffix, "half a copy");
          };
        }
        if (["", "-wal", "-shm"].some((suffix) => existsSync(half + suffix))) left.push(line);
        if (line.startsWith(`step ${step} failed, and is tried again`)) {
          recorded.push(updateOf(paths).attempts);
        }
      };

      expect(await supervised(fake, paths)).toBe(0);

      expect(left).toEqual([]);
      expect(readdirSync(paths.state).filter((file) => file.includes(".partial"))).toEqual([]);
      expect(recorded).toEqual([1, 2]);
      expect(updateOf(paths)).toMatchObject({ state: "failed", reason });
      expect(links(paths).current).toBe(FROM);
      expect(database(paths).cards).toContain(BEFORE);
      expect(fake.serviceActive).toBe(true);
    },
  );
});

describe("the copy that 5-copy makes", () => {
  it("is whole in its one file, which carries the marker that bumbo.db then holds", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    const restore = join(paths.state, "bumbo.db.restore");
    let seen = 0;
    let alone: string | undefined;
    fake.heard = (logged) => {
      if (!existsSync(restore)) return;
      seen++;
      expect([existsSync(`${restore}-wal`), existsSync(`${restore}-shm`)]).toEqual([false, false]);
      if (!logged.startsWith("step 5-copy is made")) return;
      const copy = join(emptyDir(), "alone.db");
      copyFileSync(restore, copy);
      const opened = new DatabaseSync(copy);
      alone = String(
        opened.prepare("SELECT value FROM meta WHERE key = 'restore_marker'").get()?.value,
      );
      opened.close();
    };

    await supervised(fake, paths);

    expect(seen).toBeGreaterThan(0);
    expect(alone).toBe(updateOf(paths).attemptId);
    expect(database(paths).marker).toBe(alone);
    expect(existsSync(restore)).toBe(false);
  });
});

describe("what 5-copy writes of the time that bumbo.db then knows nothing of", () => {
  it("is from the copy that 3-copy made to the one put back, for this attempt alone", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    const from = new Date(fake.clock.now().getTime() - 60_000);
    let to: Date | undefined;
    fake.heard = (logged) => {
      if (logged.startsWith("step 3-copy is made")) {
        utimesSync(join(paths.state, `bumbo-before-${TAG}.db`), from, from);
      }
      if (logged.startsWith("step 5-copy is made")) to = fake.clock.now();
    };

    await supervised(fake, paths);

    const opened = new DatabaseSync(databaseOf(paths), { readOnly: true });
    const found = opened.prepare("SELECT value FROM meta WHERE key = 'restored_window'").get();
    opened.close();
    const text = String(found?.value);
    expect(readWindow(text, updateOf(paths).attemptId)).toEqual({ from, to });
    expect(readWindow(text, "another-attempt")).toBeUndefined();
  });
});

describe("a supervisor that is killed in the rollback", () => {
  const AFTER = SUB_STEPS.flatMap((step, index, steps) => [
    [`step ${step} is made`, index < 4],
    ...(steps[index + 1] ? [[`step ${steps[index + 1]}, try 1`, index < 4]] : []),
  ]) as [string, boolean][];

  it.each(AFTER)("ends as an unbroken one would, killed at '%s'", async (line, newer) => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    await killedAt(fake, paths, line);
    // The newer release's card was in the `-wal` alone, and is lost at no kill.
    expect(database(paths).cards).toEqual(newer ? [BEFORE, NEWER] : [BEFORE]);

    expect(await supervised(fake, paths)).toBe(0);

    expect(outcome(paths)).toEqual(await unbroken());
    expect(outcome(paths)).toMatchObject({ cards: [BEFORE], marked: true });
  });

  it("ends as an unbroken one would, killed while 5-copy copies", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    at(fake, "step 5-copy, try 1", () => {
      fake.faults.copy = ["die"];
    });
    await expect(supervised(fake, paths)).rejects.toBeInstanceOf(Killed);
    expect(updateOf(paths)).toMatchObject({ step: "5-copy", attempts: 0 });
    expect(existsSync(join(paths.state, "bumbo.db.restore.partial"))).toBe(true);
    expect(database(paths).cards).toEqual([BEFORE, NEWER]);

    expect(await supervised(fake, paths)).toBe(0);

    expect(outcome(paths)).toEqual(await unbroken());
    expect(existsSync(join(paths.state, "bumbo.db.restore.partial"))).toBe(false);
  });

  it.each([
    "1",
    "3-stop",
    "3-copy",
    "3-start",
    "5-stop",
    "5-copy",
    "5-checkpoint",
    "5-clear",
    "5-swap",
    "5-link",
  ])("starts the service when it was killed before that, at the end from %s", async (step) => {
    const paths = installed(freshTo(repo));
    const fake = failingAt(paths, step);
    await killedAt(fake, paths, "the update to");
    const written = updateOf(paths);
    expect(written.state).toBe("failed");
    const wasActive = fake.serviceActive;
    fake.calls = [];

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toEqual(written);
    expect(made(fake)).toEqual(wasActive ? ["active"] : ["active", "start"]);
    expect(fake.serviceActive).toBe(true);
  });

  it("keeps the reason, and that only the model was missing", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths, { model: false, detail: "no model answers" });
    await killedAt(fake, paths, "step 5-copy, try 1");
    expect(updateOf(paths)).toMatchObject({
      modelOnly: true,
      reason: "step 4: the self-check failed: no model answers",
    });
    makeLate(paths);

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      modelOnly: true,
      reason:
        "step 4: the self-check failed: no model answers; the supervisor kept stopping; rollback incomplete: database",
    });
  });
});

describe("a rollback after a restart of the host", () => {
  it.each(SUB_STEPS)(
    "stops the service that came up at %s, and ends as an unbroken one would",
    async (step) => {
      const paths = installed(freshTo(repo));
      const fake = hostOf(paths);
      await killedAt(fake, paths, `step ${step}, try 1`);
      fake.serviceActive = true;
      fake.calls = [];
      let activeOnceMade: boolean | undefined;
      at(fake, `step ${step} is made`, () => {
        activeOnceMade = fake.serviceActive;
      });

      expect(await supervised(fake, paths)).toBe(0);

      expect(made(fake)).toContain("stop");
      expect(activeOnceMade).toBe(false);
      expect(outcome(paths)).toEqual(await unbroken());
    },
  );

  it("keeps the newer database when 5-copy had failed, and the host restarted at 5-link", async () => {
    const paths = installed(freshTo(repo));
    const fake = failingAt(paths, "5-copy");
    await killedAt(fake, paths, "step 5-link, try 1");
    fake.serviceActive = true;
    fake.calls = [];

    expect(await supervised(fake, paths)).toBe(0);

    expect(made(fake)).toContain("stop");
    expect(outcome(paths)).toEqual(await unbroken("5-copy"));
    expect(outcome(paths)).toMatchObject({ cards: [BEFORE, NEWER], update: { db: "kept" } });
  });

  it("reads from bumbo.db that 5-swap was made, when the service that came up after its rename is not stopped", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    await killedAt(fake, paths, "step 5-swap is made");
    expect(updateOf(paths)).toMatchObject({ step: "5-swap", db: null });
    fake.serviceActive = true;
    fake.faults.stop = everyTry();

    expect(await supervised(fake, paths)).toBe(0);

    expect(outcome(paths)).toEqual(await unbroken());
    expect(outcome(paths)).toMatchObject({
      cards: [BEFORE],
      marked: true,
      update: { db: "restored" },
    });
  });
});

describe("a late start in the rollback", () => {
  it.each([
    ["5-stop", "stop, database, current", TAG, [BEFORE, NEWER]],
    ["5-copy", "database", FROM, [BEFORE, NEWER]],
    ["5-checkpoint", "database", FROM, [BEFORE, NEWER]],
    ["5-clear", "database", FROM, [BEFORE, NEWER]],
    ["5-swap", "database", FROM, [BEFORE, NEWER]],
    ["5-link", "current", TAG, [BEFORE]],
  ])(
    "counts %s failed with no try of it, and ends the update",
    async (step, undone, current, cards) => {
      const paths = installed(freshTo(repo));
      const fake = hostOf(paths);
      await killedAt(fake, paths, `step ${step}, try 1`);
      makeLate(paths);
      fake.logs = [];
      let atTheEnd: unknown;
      at(fake, "the update to", () => {
        atTheEnd = database(paths).cards;
      });

      expect(await supervised(fake, paths)).toBe(0);

      expect(updateOf(paths)).toMatchObject({
        state: "failed",
        reason: `step 4: no self-check was written; the supervisor kept stopping; rollback incomplete: ${undone}`,
      });
      expect(fake.logs.filter((logged) => logged.startsWith(`step ${step}`))).toEqual([]);
      expect(atTheEnd).toEqual(cards);
      expect(links(paths).current).toBe(current);
      expect(fake.serviceActive).toBe(true);
    },
  );

  it.each(STEPS.filter((step) => step !== "5-end"))(
    "from %s ends the update in no more starts than sub-steps are left, each killed in the next",
    async (step) => {
      const paths = installed(freshTo(repo));
      const fake = hostOf(paths);
      await killedAt(fake, paths, step === "4" ? "step 4, waiting" : `step ${step}, try 1`);
      makeLate(paths);
      fake.killAt = (logged) => logged.endsWith(", try 1");
      let starts = 0;
      for (let ended = false; !ended; starts++) {
        expect(starts).toBeLessThan(STEPS.length);
        ended = await supervised(fake, paths).then(
          () => true,
          (error) => {
            if (!(error instanceof Killed)) throw error;
            return false;
          },
        );
      }

      expect(starts).toBeLessThanOrEqual(STEPS.length - STEPS.indexOf(step));
      expect(updateOf(paths).state).toBe("failed");
      expect(updateOf(paths).reason?.match(/the supervisor kept stopping/g)).toHaveLength(1);
      expect(fake.serviceActive).toBe(true);
    },
  );

  it("at 5-end runs it, and counts nothing failed", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    await killedAt(fake, paths, "step 5-link is made");
    writeUpdate(paths.state, { ...updateOf(paths), step: "5-end", runs: 5 });

    expect(await supervised(fake, paths)).toBe(0);

    expect(updateOf(paths)).toMatchObject({
      state: "failed",
      reason: "step 4: no self-check was written",
    });
    expect(fake.serviceActive).toBe(true);
  });

  it("finds the database restored when every start before it was killed after 5-swap's rename", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    for (let start = 1; start <= 5; start++) await killedAt(fake, paths, "step 5-swap is made");
    expect(updateOf(paths)).toMatchObject({ step: "5-swap", db: null, runs: 5 });
    fake.logs = [];

    expect(await supervised(fake, paths)).toBe(0);

    const update = updateOf(paths);
    expect(update).toMatchObject({
      state: "failed",
      reason: "step 4: no self-check was written; the supervisor kept stopping",
      db: "restored",
    });
    expect(fake.logs.filter((logged) => logged.startsWith("step 5-swap"))).toEqual([]);
    expect(database(paths)).toEqual({ cards: [BEFORE], marker: update.attemptId });
    expect(links(paths).current).toBe(FROM);
  });
});

describe("the links after a rollback from step 4", () => {
  /** A root whose `previous` names a release older than the one that runs. */
  function withPrevious(): Paths {
    const paths = installed(freshTo(repo));
    mkdirSync(join(paths.releases, "v0.0.9"));
    symlinkSync(join(paths.releases, "v0.0.9"), paths.previous);
    return paths;
  }

  it("are as they were before the update", async () => {
    const paths = withPrevious();

    await supervised(hostOf(paths), paths);

    expect(updateOf(paths)).toMatchObject({ state: "failed", previousBefore: "v0.0.9" });
    expect(links(paths)).toEqual({ current: FROM, previous: "v0.0.9" });
  });

  it("are as they were before the update, also when the supervisor was killed after 3-switch", async () => {
    const paths = withPrevious();
    const fake = hostOf(paths);
    await killedAt(fake, paths, "step 3-switch is made");
    expect(links(paths)).toEqual({ current: TAG, previous: FROM });

    await supervised(fake, paths);

    expect(updateOf(paths).state).toBe("failed");
    expect(links(paths)).toEqual({ current: FROM, previous: "v0.0.9" });
  });

  it("hold no previous when there was none before the update", async () => {
    const paths = installed(freshTo(repo));
    const fake = hostOf(paths);
    await killedAt(fake, paths, "step 3-switch is made");
    expect(links(paths)).toEqual({ current: TAG, previous: FROM });

    await supervised(fake, paths);

    expect(updateOf(paths)).toMatchObject({ state: "failed", previousBefore: "none" });
    expect(links(paths)).toEqual({ current: FROM });
  });
});
